'use strict';
/* OmarDM mini toolbar on YouTube videos (IDM-style).
   Injects a small pill over the player; click it for quality choices,
   which are fetched from the OmarDM app (bundled yt-dlp) over the
   localhost bridge. OmarDM must be running. */
(function () {
  const BRIDGE = 'http://127.0.0.1:47821';
  let host = null, root = null, currentKey = '', menuOpen = false, busy = false, dismissedKey = '';
  const LOGO = (() => { try { return chrome.runtime.getURL('icons/icon48.png'); } catch { return ''; } })();
  // Instant info (v1.3.0): prefetch the format list as soon as a
  // video loads (and on pill hover), cache it in memory +
  // sessionStorage, so clicking the pill shows qualities at once
  // instead of waiting for yt-dlp every time.
  const infoCache = new Map(); // videoKey -> {at, info}
  const infoFlying = new Map(); // videoKey -> Promise
  function cacheGet(key) {
    const hit = infoCache.get(key);
    if (hit) return hit;
    try {
      const raw = sessionStorage.getItem('omardm-info-' + key);
      if (raw) { const v = JSON.parse(raw); infoCache.set(key, v); return v; }
    } catch {}
    return null;
  }
  function cacheSet(key, info) {
    const v = { at: Date.now(), info };
    infoCache.set(key, v);
    try { sessionStorage.setItem('omardm-info-' + key, JSON.stringify(v)); } catch {}
    return v;
  }
  function fetchInfo(key, url) {
    if (infoFlying.has(key)) return infoFlying.get(key);
    const p = bridge('/youtube/info', { url }, 60000)
      .then(info => { cacheSet(key, info); return info; });
    infoFlying.set(key, p);
    const done = () => { if (infoFlying.get(key) === p) infoFlying.delete(key); };
    p.then(done, done);
    return p;
  }
  let prefetchTimer = null;
  function prefetch() {
    const key = videoKey();
    if (!key) return;
    const hit = cacheGet(key);
    if (hit && Date.now() - hit.at < 5 * 60 * 1000) return; // fresh
    clearTimeout(prefetchTimer);
    prefetchTimer = setTimeout(() => {
      if (videoKey() === key) fetchInfo(key, location.href).catch(() => {});
    }, 400);
  }

  function videoKey() {
    const u = new URL(location.href);
    if (u.pathname === '/watch') return u.searchParams.get('v') || '';
    const m = /^\/(shorts|live)\/([\w-]+)/.exec(u.pathname);
    return m ? m[2] : '';
  }
  function player() {
    return document.querySelector('#movie_player') ||
           document.querySelector('ytd-player') ||
           document.querySelector('.html5-video-player');
  }
  function fmtSize(b) {
    if (!b) return '';
    const u = ['B', 'KB', 'MB', 'GB']; let v = b, i = 0;
    while (v >= 1024 && i < 3) { v /= 1024; i++; }
    return ' · ' + v.toFixed(v >= 100 ? 0 : 1) + ' ' + u[i];
  }
  function bridge(path, body, timeoutMs) {
    // Relay through the background worker (extension origin) so
    // youtube.com itself never calls the localhost bridge.
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('OmarDM timed out')), timeoutMs || 15000);
      try {
        chrome.runtime.sendMessage({ type: 'omardm-bridge', path, body }, res => {
          clearTimeout(timer);
          if (chrome.runtime.lastError) return reject(new Error('OmarDM extension error'));
          if (!res || !res.ok) return reject(new Error((res && res.error) || 'OmarDM not running'));
          resolve(res.data);
        });
      } catch (e) { clearTimeout(timer); reject(e); }
    });
  }


  const CSS = `
    :host{all:initial}
    .wrap{position:absolute;top:14px;right:14px;z-index:2147483000;
      font-family:Tahoma,'Segoe UI',Arial,sans-serif;user-select:none}
    .wrap.shorts{right:auto;left:14px;top:64px}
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
      padding:2px;color:#1a1a1a;max-height:min(64vh,560px);overflow-y:auto;overscroll-behavior:contain}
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
    .msg b{color:#000}
    .spin{display:inline-block;width:12px;height:12px;border-radius:50%;
      border:2px solid #bbb;border-top-color:#316ac5;
      animation:sp .7s linear infinite;vertical-align:-2px;margin-right:7px}
    @keyframes sp{to{transform:rotate(360deg)}}
    .toast{margin-top:2px;padding:7px 10px;background:#ffffe1;border:1px solid #7f7f7f;border-radius:3px;
      font-size:12px;color:#1a1a1a;box-shadow:3px 3px 10px rgba(0,0,0,.4);max-width:300px;line-height:1.5}
    .toast.err{background:#ffe1e1}
  `;

  function build() {
    host = document.createElement('div');
    host.id = 'omardm-yt-host';
    root = host.attachShadow({ mode: 'open' });
    const shorts = location.pathname.startsWith('/shorts/');
    root.innerHTML = `<style>${CSS}</style>
      <div class="wrap${shorts ? ' shorts' : ''}">
        <div class="bar" id="bar" title="OmarDM">
          ${LOGO ? `<img class="logo" src="${LOGO}" alt="">` : ''}
          <span class="play">▶</span><span class="label">Download this video</span>
          <span class="dot" id="dot"></span>
          <button class="ibtn" id="help" title="Help">?</button>
          <button class="ibtn" id="close" title="Hide">✕</button>
        </div>
        <div id="slot"></div>
      </div>`;
    const bar = root.querySelector('#bar');
    bar.addEventListener('mouseenter', prefetch);
    bar.addEventListener('click', e => {
      e.stopPropagation();
      if (e.target.closest('#help') || e.target.closest('#close')) return;
      menuOpen ? closeMenu() : openMenu();
    });
    root.querySelector('#close').addEventListener('click', e => {
      e.stopPropagation();
      dismissedKey = videoKey();
      closeMenu();
      if (host) host.style.display = 'none';
    });
    root.querySelector('#help').addEventListener('click', e => {
      e.stopPropagation();
      menuOpen = true;
      slot().innerHTML = '<div class="menu"><div class="msg"><b>OmarDM</b> — bar-এ click করলে format list আসবে, ' +
        'format-এ click করলেই download শুরু। বাইরে কোথাও click করলে list লুকিয়ে যাবে। ' +
        'OmarDM app চালু থাকতে হবে।</div></div>';
    });
    // Don't let YouTube's player shortcuts fire while using the toolbar.
    ['click', 'dblclick', 'mousedown', 'keydown'].forEach(ev =>
      host.addEventListener(ev, e => e.stopPropagation()));
    bridge('/ping', null, 2500)
      .then(() => { const d = root.querySelector('#dot'); if (d) d.classList.add('on'); })
      .catch(() => {});
    return host;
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
  function toast(text, isErr) {
    const s = slot(); if (!s) return;
    const t = document.createElement('div');
    t.className = 'toast' + (isErr ? ' err' : '');
    t.textContent = text;
    s.innerHTML = ''; s.appendChild(t);
    setTimeout(() => { if (t.parentElement === s) s.innerHTML = ''; }, 4200);
  }
  function renderMenu(info) {
    const s = slot(); if (!s) return;
    const menu = document.createElement('div');
    menu.className = 'menu';
    const title = document.createElement('div');
    title.className = 'title'; title.textContent = info.title;
    menu.appendChild(title);
    for (const q of info.qualities) {
      const b = document.createElement('button');
      b.className = 'q';
      if (q.note) b.title = q.note; // PC-playable explanation (v2.5.0)
      const left = document.createElement('span');
      left.textContent = (q.id === 'audio' ? '🎵 ' : '⬇ ') + q.label;
      const right = document.createElement('small');
      right.textContent = (q.width && q.height ? q.width + '×' + q.height : '') + fmtSize(q.size);
      b.append(left, right);
      b.addEventListener('click', () => download(q, info.title));
      menu.appendChild(b);
    }
    s.innerHTML = ''; s.appendChild(menu);
  }
  async function openMenu() {
    if (busy) return;
    menuOpen = true;
    const s = slot();
    const key = videoKey(), url = location.href;
    const hit = cacheGet(key);
    if (hit && Date.now() - hit.at < 30 * 60 * 1000) {
      renderMenu(hit.info); // instant: no waiting at all
      if (Date.now() - hit.at > 5 * 60 * 1000) {
        // Refresh quietly behind the already-open menu.
        fetchInfo(key, url).then(info => { if (menuOpen && videoKey() === key) renderMenu(info); }).catch(() => {});
      }
      return;
    }
    // No cache yet: show the menu instantly with the page title and
    // Best/Audio buttons that work right away, list fills in when
    // yt-dlp answers (prefetch usually means this rarely happens).
    const pageTitle = document.title.replace(/ - YouTube$/, '');
    renderMenu({
      title: pageTitle || 'YouTube video',
      qualities: [
        { id: 'best', label: 'Best quality', size: 0 },
        { id: 'audio', label: 'Audio only (M4A)', size: 0 },
      ],
    });
    const loading = document.createElement('div');
    loading.className = 'msg';
    loading.innerHTML = '<span class="spin"></span>সব resolution আনছি…';
    const menuEl = s.querySelector('.menu');
    if (menuEl) menuEl.appendChild(loading);
    try {
      const info = await fetchInfo(key, url);
      if (!menuOpen || videoKey() !== key) return;
      renderMenu(info);
    } catch (e) {
      if (!menuOpen || videoKey() !== key) return;
      loading.innerHTML = '⚠ <b>OmarDM app চালু আছে তো?</b><br>App-টা খুলে আবার চেষ্টা করো।<br><small></small>';
      loading.querySelector('small').textContent = String(e.message || e);
    }
  }
  async function download(q, title) {
    if (busy) return;
    busy = true;
    const s = slot();
    s.innerHTML = `<div class="menu"><div class="msg"><span class="spin"></span>${q.label} পাঠাচ্ছি OmarDM-এ…</div></div>`;
    try {
      await bridge('/youtube/download',
        { url: location.href, quality: q.id, label: q.label, title, size: q.size || 0 }, 20000);
      menuOpen = false;
      toast('✅ OmarDM-এ download শুরু হয়েছে (' + q.label + ')');
    } catch (e) {
      menuOpen = false;
      toast('⚠ হয়নি: ' + (e.message || e) + ' — OmarDM app চালু আছে কিনা দেখো', true);
    } finally { busy = false; }
  }

  function ensure() {
    const key = videoKey();
    const p = player();
    if (!key || !p) {
      if (host && host.isConnected) host.remove();
      host = null; currentKey = '';
      return;
    }
    if (key !== currentKey) { closeMenu(); currentKey = key; prefetch(); }
    if (key === dismissedKey) { if (host) host.style.display = 'none'; return; }
    if (host) host.style.display = '';
    if (!host || !host.isConnected || host.parentElement !== p) {
      if (host) host.remove();
      host = build();
      if (getComputedStyle(p).position === 'static') p.style.position = 'relative';
      p.appendChild(host);
    }
    // Dim while an ad is playing so it never blocks Skip Ad.
    const ad = p.classList && p.classList.contains('ad-showing');
    host.style.opacity = ad ? '0.25' : '';
    host.style.pointerEvents = ad ? 'none' : '';
  }
  setInterval(ensure, 800);
  document.addEventListener('yt-navigate-finish', () => setTimeout(ensure, 300));
  ensure();
})();
