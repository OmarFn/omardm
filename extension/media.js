'use strict';
/* OmarDM mini toolbar — exact IDM style, on ANY website.
   Grey bar over the video: [logo] [▶] Download this video [?] [×]
   Click the bar -> format list drops down (IDM menu style).
   Click anywhere else (or Esc) -> format list hides.
   × hides the bar for this video. ? shows a one-line help.
   Also: IDM-style link interception — clicking a downloadable
   file link sends it to OmarDM instead of the browser, when the
   app is running and interception is on (popup toggle). */
(function () {
  const isYouTube = /(^|\.)youtube\.com$/.test(location.hostname);
  let host = null, root = null, target = null, menuOpen = false, hideTimer = null;
  let dismissedFor = null; // video element the user closed with ×
  const infoCache = new Map();
  const LOGO = (() => { try { return chrome.runtime.getURL('icons/icon48.png'); } catch { return ''; } })();

  function bridge(path, body) {
    return new Promise((resolve, reject) => {
      try {
        chrome.runtime.sendMessage({ type: 'omardm-bridge', path, body }, res => {
          if (chrome.runtime.lastError) return reject(new Error('OmarDM extension error'));
          if (!res || !res.ok) return reject(new Error((res && res.error) || 'OmarDM not running'));
          resolve(res.data);
        });
      } catch (e) { reject(e); }
    });
  }

  /* ---------- IDM-style link interception ---------- */
  const DIRECT = /\.(zip|rar|7z|tar|gz|bz2|xz|zst|iso|img|dmg|exe|msi|apk|deb|rpm|pdf|epub|mobi|docx?|xlsx?|pptx?|mp4|mkv|webm|mov|avi|flv|wmv|m4v|3gp|mpg|mpeg|ts|m2ts|mp3|m4a|flac|wav|ogg|opus|aac|srt|vtt|ass)(\?|#|$)/i;
  let appRunning = false, interceptOn = true;
  function refreshState() {
    bridge('/ping').then(() => { appRunning = true; setDot(); })
      .catch(() => { appRunning = false; setDot(); });
    try {
      chrome.storage.local.get({ intercept: true }, v => { interceptOn = v.intercept !== false; });
    } catch {}
  }
  try {
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area === 'local' && ch.intercept) interceptOn = ch.intercept.newValue !== false;
    });
  } catch {}
  refreshState();
  setInterval(refreshState, 10000);

  document.addEventListener('click', e => {
    if (!interceptOn || !appRunning) return;
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    const a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    let url;
    try { url = new URL(a.href, location.href); } catch { return; }
    if (!/^https?:$/.test(url.protocol)) return;
    if (!DIRECT.test(url.pathname + url.search) && !a.hasAttribute('download')) return;
    e.preventDefault();
    e.stopPropagation();
    const filename = a.getAttribute('download') || '';
    bridge('/add', { url: url.href, direct: true, filename: filename || undefined })
      .then(() => toast('⬇ OmarDM-এ download শুরু হয়েছে'))
      .catch(() => { location.href = url.href; }); // app died: browser takes over
  }, true);

  /* ---------- IDM bar ---------- */
  const CSS = `
    :host{all:initial}
    .wrap{position:fixed;z-index:2147483000;font-family:Tahoma,'Segoe UI',Arial,sans-serif;user-select:none}
    .bar{display:flex;align-items:center;gap:6px;cursor:pointer;
      border:1px solid #7f7f7f;border-radius:3px;padding:3px 5px 3px 6px;
      color:#1a1a1a;font-size:12px;background:linear-gradient(180deg,#fefefe 0%,#e8e8e8 45%,#cfcfcf 100%);
      box-shadow:0 2px 8px rgba(0,0,0,.45),inset 0 1px 0 #fff}
    .bar:hover{background:linear-gradient(180deg,#ffffff 0%,#f2f2f2 45%,#dcdcdc 100%)}
    .bar:active{background:linear-gradient(180deg,#d6d6d6,#c4c4c4)}
    .logo{width:17px;height:17px;border-radius:3px;flex:none}
    .play{display:flex;align-items:center;justify-content:center;width:17px;height:17px;flex:none;
      border:1px solid #9a9a9a;border-radius:2px;background:linear-gradient(180deg,#fff,#dcdcdc);
      color:#2f9e2e;font-size:10px;line-height:1}
    .label{white-space:nowrap;padding-right:2px}
    .dot{width:7px;height:7px;border-radius:50%;background:#d64545;flex:none}
    .dot.on{background:#2f9e2e;box-shadow:0 0 5px #2f9e2e}
    .ibtn{display:flex;align-items:center;justify-content:center;width:17px;height:17px;flex:none;
      border:1px solid #9a9a9a;border-radius:2px;cursor:pointer;padding:0;
      background:linear-gradient(180deg,#fff,#d4d4d4);color:#333;font-size:11px;font-weight:700;
      font-family:Tahoma,Arial,sans-serif}
    .ibtn:hover{background:linear-gradient(180deg,#fff,#e8e8e8);color:#000}
    .menu{margin-top:2px;min-width:250px;max-width:330px;background:#f5f5f5;
      border:1px solid #7f7f7f;border-radius:3px;box-shadow:3px 3px 10px rgba(0,0,0,.45);
      padding:2px;color:#1a1a1a;max-height:min(62vh,520px);overflow-y:auto}
    .title{font-size:11.5px;font-weight:700;padding:6px 9px 5px;line-height:1.4;
      border-bottom:1px solid #d0d0d0;margin-bottom:2px;
      display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
    .q{display:flex;justify-content:space-between;gap:14px;width:100%;cursor:pointer;border:0;
      background:transparent;color:#1a1a1a;text-align:left;padding:6px 9px;font-size:12.5px;
      font-family:Tahoma,'Segoe UI',Arial,sans-serif}
    .q:hover{background:#316ac5;color:#fff}
    .q:hover small{color:#dbe7ff}
    .q small{color:#666;font-size:11px;white-space:nowrap}
    .msg{padding:8px 9px;font-size:12px;line-height:1.55;color:#222}
    .toast{margin-top:2px;padding:7px 10px;background:#ffffe1;border:1px solid #7f7f7f;border-radius:3px;
      font-size:12px;color:#1a1a1a;box-shadow:3px 3px 10px rgba(0,0,0,.4);max-width:300px;line-height:1.5}`;
  function setDot() {
    if (!root) return;
    const d = root.querySelector('.dot');
    if (d) d.classList.toggle('on', appRunning);
  }
  function ensureHost() {
    if (host && document.documentElement.contains(host)) return;
    host = document.createElement('div');
    host.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483000';
    root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<style>' + CSS + '</style>' +
      '<div class="wrap" style="display:none;pointer-events:auto">' +
      '<div class="bar" title="OmarDM">' +
      (LOGO ? '<img class="logo" src="' + LOGO + '" alt="">' : '') +
      '<span class="play">▶</span><span class="label">Download this video</span>' +
      '<span class="dot"></span>' +
      '<button class="ibtn" id="help" title="Help">?</button>' +
      '<button class="ibtn" id="close" title="Hide">✕</button></div>' +
      '<div id="slot"></div></div>';
    document.documentElement.appendChild(host);
    root.querySelector('.bar').addEventListener('click', e => {
      if (e.target.closest('#help') || e.target.closest('#close')) return;
      menuOpen ? closeMenu() : openMenu();
    });
    root.querySelector('#close').addEventListener('click', e => {
      e.stopPropagation();
      dismissedFor = target;
      closeMenu();
      root.querySelector('.wrap').style.display = 'none';
    });
    root.querySelector('#help').addEventListener('click', e => {
      e.stopPropagation();
      menuOpen = true;
      slot().innerHTML = '<div class="menu"><div class="msg"><b>OmarDM</b> — bar-এ click করলে format list আসবে, ' +
        'format-এ click করলেই download শুরু। বাইরে কোথাও click করলে list লুকিয়ে যাবে। ' +
        'OmarDM app চালু থাকতে হবে।</div></div>';
    });
    setDot();
  }
  function slot() { return root && root.querySelector('#slot'); }
  function closeMenu() {
    menuOpen = false;
    const s = slot(); if (s) s.innerHTML = '';
  }
  // IDM behaviour: click anywhere else -> format list hides.
  document.addEventListener('mousedown', e => {
    if (!menuOpen || !host) return;
    const path = e.composedPath ? e.composedPath() : [];
    if (!path.includes(host)) closeMenu();
  }, true);
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeMenu(); }, true);

  function toast(text) {
    if (isYouTube) return;
    ensureHost();
    const wrap = root.querySelector('.wrap');
    if (wrap.style.display === 'none') {
      wrap.style.display = '';
      wrap.style.top = '14px';
      wrap.style.left = Math.max(8, innerWidth - 300) + 'px';
      setTimeout(() => { if (!target) wrap.style.display = 'none'; }, 3200);
    }
    const t = document.createElement('div');
    t.className = 'toast'; t.textContent = text;
    slot().innerHTML = ''; slot().appendChild(t);
    setTimeout(() => { if (t.parentElement === slot() && !menuOpen) slot().innerHTML = ''; }, 3200);
  }
  function fmtSize(b) {
    if (!b) return '';
    const u = ['B', 'KB', 'MB', 'GB']; let v = b, i = 0;
    while (v >= 1024 && i < 3) { v /= 1024; i++; }
    return v.toFixed(v >= 100 ? 0 : 1) + ' ' + u[i];
  }
  function pageUrl() { return location.href; }
  async function openMenu() {
    menuOpen = true;
    slot().innerHTML = '<div class="menu"><div class="msg">Format list আনছি…</div></div>';
    try {
      let info = infoCache.get(pageUrl());
      if (!info) { info = await bridge('/media/info', { url: pageUrl() }); infoCache.set(pageUrl(), info); }
      if (!menuOpen) return;
      const menu = document.createElement('div');
      menu.className = 'menu';
      const t = document.createElement('div');
      t.className = 'title'; t.textContent = info.title || 'Media';
      menu.appendChild(t);
      for (const q of info.qualities || [{ id: 'best', label: 'Best quality' }]) {
        const b = document.createElement('button');
        b.className = 'q';
      if (q.note) b.title = q.note; // PC-playable explanation (v2.5.0)
        const left = document.createElement('span');
        left.textContent = (q.id === 'audio' ? '🎵 ' : '⬇ ') + q.label +
          (q.width && q.height ? '  ' + q.width + '×' + q.height : '');
        const right = document.createElement('small');
        right.textContent = fmtSize(q.size);
        b.append(left, right);
        b.onclick = async () => {
          slot().innerHTML = '<div class="menu"><div class="msg">OmarDM-এ পাঠাচ্ছি…</div></div>';
          try {
            await bridge('/media/download', { url: pageUrl(), quality: q.id, label: q.label, title: info.title, size: q.size });
            menuOpen = false;
            toast('✅ OmarDM-এ download শুরু হয়েছে (' + q.label + ')');
          } catch (e) {
            menuOpen = false;
            toast('⚠ ' + e.message + ' — OmarDM app চালু আছে কিনা দেখো');
          }
        };
        menu.appendChild(b);
      }
      slot().innerHTML = ''; slot().appendChild(menu);
    } catch (e) {
      if (!menuOpen) return;
      const menu = document.createElement('div'); menu.className = 'menu';
      const msg = document.createElement('div'); msg.className = 'msg';
      msg.textContent = '⚠ ' + e.message +
        ' OmarDM app চালু করে আবার চেষ্টা করো। Login লাগলে OmarDM Settings-এ “Browser cookies” বেছে দাও।';
      menu.appendChild(msg); slot().innerHTML = ''; slot().appendChild(menu);
    }
  }
  function place() {
    if (isYouTube) return;
    if (!target || !document.contains(target) || target === dismissedFor) return hide(true);
    const r = target.getBoundingClientRect();
    if (r.width < 200 || r.height < 110 || r.bottom < 0 || r.top > innerHeight) return hide();
    ensureHost();
    const wrap = root.querySelector('.wrap');
    wrap.style.display = '';
    wrap.style.top = Math.max(6, r.top + 8) + 'px';
    wrap.style.left = Math.max(6, Math.min(innerWidth - 270, r.right - 262)) + 'px';
  }
  function hide(force) {
    if (menuOpen && !force) return;
    if (root) root.querySelector('.wrap').style.display = 'none';
    if (force) { closeMenu(); }
    target = null;
  }
  function arm(video) {
    if (video.dataset.omardm) return;
    video.dataset.omardm = '1';
    const show = () => {
      if (video === dismissedFor) return;
      clearTimeout(hideTimer); target = video; place();
    };
    video.addEventListener('mouseenter', show);
    video.addEventListener('play', show);
    video.addEventListener('mouseleave', () => { hideTimer = setTimeout(() => hide(), 2500); });
  }
  if (!isYouTube) {
    const scan = () => document.querySelectorAll('video').forEach(arm);
    scan();
    new MutationObserver(() => { clearTimeout(scan._t); scan._t = setTimeout(scan, 600); })
      .observe(document.documentElement, { childList: true, subtree: true });
    addEventListener('scroll', () => { if (target) place(); }, { passive: true });
    addEventListener('resize', () => { if (target) place(); });
    setInterval(() => { if (target && !target.paused) place(); }, 1500);
  }
})();
