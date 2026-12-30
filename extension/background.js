'use strict';
/* OmarDM Connector background: context menus, bridge relay, and
   IDM-style download interception.
   - Content scripts message here; this worker (chrome-extension
     origin) fetches the localhost bridge.
   - chrome.downloads.onCreated: when OmarDM app is running and
     interception is on, a browser download is cancelled and sent
     to OmarDM instead — exactly like IDM catching a link click.
     App not running / interception off -> browser downloads
     normally, nothing is swallowed. */
const BRIDGE = 'http://127.0.0.1:47821';
const DIRECT = /\.(zip|rar|7z|tar|gz|bz2|xz|zst|iso|img|dmg|exe|msi|apk|deb|rpm|pdf|epub|mobi|docx?|xlsx?|pptx?|mp4|mkv|webm|mov|avi|flv|wmv|m4v|3gp|mpg|mpeg|ts|m2ts|mp3|m4a|flac|wav|ogg|opus|aac|srt|vtt|ass)(\?|#|$)/i;
async function bridgeToken() {
  try { return (await chrome.storage.local.get({ bridgeToken: '' })).bridgeToken || ''; }
  catch { return ''; }
}
async function rawBridge(path, body, token) {
  const r = await fetch(BRIDGE + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(token ? { 'X-OmarDM-Token': token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  return { r, data };
}
async function bridge(path, body) {
  let { r, data } = await rawBridge(path, body, await bridgeToken());
  if (r.status === 401 && data.pair) {
    // First use / new extension ID: Omar confirms pairing in the
    // OmarDM app dialog, then we store the per-install token.
    const p = await rawBridge('/pair', {}, '');
    if (!p.r.ok || !p.data.token) throw new Error(p.data.error || 'Pairing failed');
    try { await chrome.storage.local.set({ bridgeToken: p.data.token }); } catch {}
    ({ r, data } = await rawBridge(path, body, p.data.token));
  }
  if (!r.ok) throw new Error(data.error || ('OmarDM replied ' + r.status));
  return data;
}
let pingAt = 0, pingOk = false;
async function appRunning() {
  if (Date.now() - pingAt < 5000) return pingOk;
  try { await bridge('/ping'); pingOk = true; } catch { pingOk = false; }
  pingAt = Date.now();
  return pingOk;
}
async function interceptOn() {
  try {
    const v = await chrome.storage.local.get({ intercept: true });
    return v.intercept !== false;
  } catch { return true; }
}
async function sendToOmarDM(url, filename) {
  if (DIRECT.test(url)) await bridge('/add', { url, direct: true, filename: filename || undefined });
  else await bridge('/media/download', { url, quality: 'best', label: 'Best quality' });
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({ id: 'omardm-media', title: 'Download video/media with OmarDM',
    contexts: ['page', 'video', 'audio', 'frame'] });
  chrome.contextMenus.create({ id: 'omardm-link', title: 'Download with OmarDM',
    contexts: ['link', 'image'] });
});
chrome.contextMenus.onClicked.addListener(async info => {
  try {
    if (info.menuItemId === 'omardm-media') {
      await bridge('/media/download', { url: info.frameUrl || info.pageUrl, quality: 'best', label: 'Best quality' });
    } else {
      const url = info.linkUrl || info.srcUrl || info.pageUrl;
      if (url) await sendToOmarDM(url);
    }
  } catch (e) { /* OmarDM app not running */ }
});

/* IDM-style interception of browser downloads. */
if (chrome.downloads && chrome.downloads.onCreated) {
  chrome.downloads.onCreated.addListener(async item => {
    try {
      const url = item.finalUrl || item.url || '';
      if (!/^https?:\/\//i.test(url)) return; // blob:/data:/chrome: stay in browser
      if (item.byExtensionId && item.byExtensionId === chrome.runtime.id) return;
      if (!(await interceptOn())) return;
      if (!(await appRunning())) return; // app closed: browser keeps the download
      const filename = (item.filename || '').split(/[\\/]/).pop() || '';
      await chrome.downloads.cancel(item.id).catch(() => {});
      await chrome.downloads.erase({ id: item.id }).catch(() => {});
      await sendToOmarDM(url, filename);
    } catch (e) { /* never break the browser download path silently beyond this */ }
  });
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || msg.type !== 'omardm-bridge') return;
  bridge(msg.path, msg.body)
    .then(data => sendResponse({ ok: true, data }))
    .catch(e => sendResponse({ ok: false, error: String(e.message || e) }));
  return true; // async response
});
