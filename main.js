'use strict';
/* OmarDM v2.0.0 — Electron main process.
   Industry-level additions over v1.3.0: validated settings, atomic
   persistence with backup recovery, rotating logs, daily scheduler
   window, priority/scheduled downloads, checksum verification,
   duplicate policy, bridge origin protection, honest update checks
   (yt-dlp updates for real from official GitHub releases with
   SHA-256 verification; OmarDM itself has no update server, and
   the UI says so instead of pretending). */
const { app, BrowserWindow, WebContentsView, session, Tray, Menu, ipcMain, shell, clipboard, Notification, dialog, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { DownloadManager, categoryOf } = require('./download-engine');
const { YoutubeManager, isYouTubeUrl, isMediaPageUrl } = require('./youtube');
const { resolveItemFile, resolveItemDir } = require('./paths');
const {
  DEFAULT_SETTINGS, validateSettings, isAllowedBridgeOrigin, bridgeExtensionId,
  isAllowedBridgeHost, isBlockedDownloadUrl, parseProtocolUrl, isWithinWindow,
  nextWindowStart, compareVersions, parseShaSums, historyCsv, parseBatchUrls,
} = require('./core');
const { Logger } = require('./logger');
const updater = require('./updater');
const omarweb = require('./omarweb');
const { execFileSync, execFile } = require('child_process');

const VERSION = '2.8.4';
const PUBLISHER = 'MD Omar Faruque';
let win = null, tray = null, quitting = false;
const userData = () => app.getPath('userData');
const settingsPath = () => path.join(userData(), 'settings.json');
const downloadsPath = () => path.join(userData(), 'downloads.json');
const logger = new Logger(path.join(userData(), 'logs'));
const log = (level, msg) => logger.log(level, msg);

/* ---------- settings (validated, migrated) ---------- */
let settings = { ...DEFAULT_SETTINGS };
try { settings = validateSettings(JSON.parse(fs.readFileSync(settingsPath(), 'utf8')), settings); } catch {}
// v2.3.0 migration (once): maximum-speed profile, unlimited, no cap —
// 64 connections per download and no speed limit of any kind.
if (!settings.settingsVersion || settings.settingsVersion < 4) {
  settings.connections = 64;
  settings.speedLimitKBs = 0;
  settings.globalSpeedLimitKBs = 0;
}
settings.settingsVersion = 4;
settings.connections = Math.max(1, Math.min(64, +settings.connections || 64));
if (!settings.defaultDir) settings.defaultDir = path.join(app.getPath('downloads'), 'OmarDM');

function atomicWriteJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 1));
  try { if (fs.existsSync(file)) fs.copyFileSync(file, file + '.bak'); } catch {}
  fs.renameSync(tmp, file);
}
function saveSettingsFile() { try { atomicWriteJson(settingsPath(), settings); } catch (e) { log('ERROR', 'settings save: ' + e.message); } }
saveSettingsFile();

/* ---------- engines ---------- */
const dm = new DownloadManager({ ...settings, onLog: log });
function findYtdlp() {
  // userData copy first: that is where the in-app yt-dlp updater
  // installs, so an update actually takes effect over the bundle.
  const cands = [
    path.join(userData(), 'bin', 'yt-dlp.exe'),
    app.isPackaged ? path.join(process.resourcesPath, 'bin', 'yt-dlp.exe') : path.join(__dirname, 'bin', 'yt-dlp.exe'),
  ];
  return cands.find(p => fs.existsSync(p)) || 'yt-dlp';
}
function findFfmpeg() {
  const cands = [
    app.isPackaged ? path.join(process.resourcesPath, 'bin', 'ffmpeg.exe') : path.join(__dirname, 'bin', 'ffmpeg.exe'),
  ];
  const hit = cands.find(p => fs.existsSync(p));
  if (hit) return hit;
  try { execFileSync(process.platform === 'win32' ? 'where' : 'which', ['ffmpeg'], { stdio: 'ignore' }); return 'ffmpeg'; }
  catch { return ''; }
}
const yt = new YoutubeManager({
  ytdlpPath: findYtdlp(), ffmpegPath: findFfmpeg(),
  defaultDir: settings.categoryFolders ? path.join(settings.defaultDir, 'Video') : settings.defaultDir,
  maxConcurrent: Math.min(5, settings.maxConcurrent),
  speedLimitKBs: settings.speedLimitKBs,
  autoChecksum: settings.autoChecksum, checksumAlgo: settings.checksumAlgo,
  cookiesBrowser: settings.cookiesBrowser,
  blackBarCrop: settings.blackBarCrop,
  onLog: log,
});
function restoreDownloads() {
  for (const file of [downloadsPath(), downloadsPath() + '.bak']) {
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(saved)) dm.restore(saved);
      else { dm.restore(saved.dm || []); yt.restore(saved.yt || []); }
      if (file.endsWith('.bak')) log('WARN', 'downloads.json was corrupt; restored from backup');
      return;
    } catch {}
  }
}
restoreDownloads();

let saveTimer = null;
function persistNow() {
  clearTimeout(saveTimer); saveTimer = null;
  try { atomicWriteJson(downloadsPath(), { dm: dm.serialize(), yt: yt.serialize() }); }
  catch (e) { log('ERROR', 'persist: ' + e.message); }
}
function persist() {
  if (saveTimer) return;
  saveTimer = setTimeout(persistNow, 2000);
  if (saveTimer.unref) saveTimer.unref();
}
function allDownloads() { return [...dm.list(), ...yt.list()]; }
function stats() {
  const all = allDownloads();
  return {
    total: all.length,
    active: all.filter(i => ['downloading', 'probing', 'verifying', 'reencoding'].includes(i.status)).length,
    queued: all.filter(i => i.status === 'queued').length,
    scheduled: all.filter(i => i.status === 'scheduled').length,
    completed: all.filter(i => i.status === 'completed').length,
    failed: all.filter(i => i.status === 'error').length,
    downloadedBytes: all.reduce((a, i) => a + (i.downloaded || 0), 0),
    totalSpeed: all.reduce((a, i) => a + (i.speed || 0), 0),
  };
}
function state() { return { version: VERSION, settings, downloads: allDownloads(), stats: stats(), browser: browserState() }; }
function ensureDir(d){try{fs.mkdirSync(d,{recursive:true});return d}catch{return d}}
async function openPathChecked(p){
  if(!p)return{ok:false,error:'No folder set'};
  ensureDir(path.extname(p)?path.dirname(p):p);
  const err=await shell.openPath(p);
  return err?{ok:false,error:err,path:p}:{ok:true,path:p};
}
async function openItemFile(id){
  const i=findItem(id); if(!i)return{ok:false,error:'Download not found'};
  const file=resolveItemFile(i,settings.defaultDir);
  if(!file){ // folder still opens so user sees where it should be
    const r=await openPathChecked(resolveItemDir(i,settings.defaultDir));
    return{ok:false,error:'File not found on disk (moved or deleted). Opened its folder.',path:r.path};
  }
  i.filepath=file; i.filename=path.basename(file); push();
  const err=await shell.openPath(file);
  if(!err)return{ok:true,path:file};
  shell.showItemInFolder(file); // no app for this type: reveal instead
  return{ok:false,error:'No app could open this file ('+err+'). Shown in folder instead.',path:file};
}
async function openItemFolder(id){
  const i=findItem(id);
  if(!i)return openPathChecked(settings.defaultDir);
  const file=resolveItemFile(i,settings.defaultDir);
  if(file){i.filepath=file;i.filename=path.basename(file);push();shell.showItemInFolder(file);return{ok:true,path:file};}
  return openPathChecked(resolveItemDir(i,settings.defaultDir));
}

let lastPush = 0, pushTimer = null;
function push() {
  persist();
  const now = Date.now();
  if (now - lastPush >= 200) {
    lastPush = now;
    if (win && !win.isDestroyed()) win.webContents.send('state:update', state());
    updateTray();
    return;
  }
  if (!pushTimer) {
    pushTimer = setTimeout(() => { pushTimer = null; lastPush = 0; push(); }, 200 - (now - lastPush));
    if (pushTimer.unref) pushTimer.unref();
  }
}
function notify(title, body) {
  if (settings.notifications && Notification.isSupported()) new Notification({ title, body }).show();
}
let queueWasActive = false;
function onEngineUpdate() {
  push();
  const active = stats().active + stats().queued;
  if (queueWasActive && active === 0 && settings.onQueueFinish !== 'nothing') {
    if (settings.onQueueFinish === 'openFolder') openPathChecked(settings.defaultDir);
    if (settings.onQueueFinish === 'quit') { quitting = true; app.quit(); }
  }
  queueWasActive = active > 0;
}
dm.on('update', onEngineUpdate);
yt.on('update', onEngineUpdate);
dm.on('completed', item => notify('OmarDM — Download complete', item.filename));
dm.on('failed', item => notify('OmarDM — Download failed', item.filename + ': ' + item.error));
yt.on('completed', item => notify('OmarDM — Media download complete', item.filename));
yt.on('failed', item => notify('OmarDM — Media download failed', item.filename + ': ' + item.error));
yt.on('unsupported', async ({ url }) => {
  log('INFO', 'No media on page, falling back to direct download: ' + url);
  try { await addDownload(url, { forceDirect: true }); }
  catch (e) { log('ERROR', 'Direct fallback failed: ' + e.message); notify('OmarDM — Download failed', e.message); }
});

/* ---------- daily scheduler window ---------- */
const schedulerPaused = new Set();
function schedulerTick() {
  if (!settings.schedulerEnabled) return;
  const inside = isWithinWindow(new Date(), settings.schedulerStart, settings.schedulerStop);
  if (inside) {
    for (const id of [...schedulerPaused]) {
      schedulerPaused.delete(id);
      (yt.list().some(i => i.id === id) ? yt : dm).resume(id);
    }
  } else if (settings.schedulerPauseOutside) {
    for (const i of allDownloads()) {
      if (['downloading', 'queued'].includes(i.status)) {
        schedulerPaused.add(i.id);
        (i.source === 'youtube' || i.source === 'media' ? yt : dm).pause(i.id);
      }
    }
  }
  push();
}
setInterval(schedulerTick, 30000).unref?.();

/* ---------- window / tray ---------- */
function iconPath() {
  const p = app.isPackaged ? path.join(process.resourcesPath, 'icon.png') : path.join(__dirname, 'build', 'icon.png');
  return fs.existsSync(p) ? p : path.join(__dirname, 'build', 'icon.png');
}
function createWindow() {
  win = new BrowserWindow({
    width: 1240, height: 800, minWidth: 900, minHeight: 580,
    title: 'OmarDM — Download Manager', icon: iconPath(), backgroundColor: '#0d1220', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.loadFile(path.join(__dirname, 'index.html'));
  win.on('close', e => { if (!quitting && settings.closeToTray) { e.preventDefault(); win.hide(); } });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.on('resize', layoutBrowser);
  win.on('closed', () => { win=null; });
}
function showWindow() { if (!win) createWindow(); if (win.isMinimized()) win.restore(); win.show(); win.focus(); }
let lastTrayActive = -1;
function updateTray() {
  if (!tray) return;
  const active = stats().active;
  if (active === lastTrayActive) return;
  lastTrayActive = active;
  tray.setToolTip(active ? `OmarDM — ${active} downloading` : 'OmarDM — Download Manager');
}
function createTray() {
  const img = nativeImage.createFromPath(iconPath());
  tray = new Tray(img.isEmpty() ? nativeImage.createEmpty() : img.resize({ width: 16, height: 16 }));
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Open OmarDM', click: showWindow },
    { label: 'Open OmarWeb', click: () => { showWindow(); setBrowserVisible(true); if(win) win.webContents.send('ui:browser'); } },
    { label: 'Add download from clipboard', click: () => addFromClipboard(true) },
    { label: 'Browser extension folder…', click: () => openPathChecked(extensionDir()) },
    { label: 'Open download folder', click: () => openPathChecked(settings.defaultDir) },
    { type: 'separator' },
    { label: 'Pause all', click: () => { dm.pauseAll(); yt.pauseAll(); } },
    { label: 'Resume all', click: () => { dm.resumeAll(); yt.resumeAll(); } },
    { type: 'separator' },
    { label: 'Quit OmarDM', click: () => { quitting = true; app.quit(); } },
  ]));
  tray.on('double-click', () => (win && win.isVisible() ? win.hide() : showWindow()));
  tray.on('click', showWindow);
  updateTray();
}

/* ---------- clipboard watcher ---------- */
let lastClip = '';
function addFromClipboard(force) {
  const text = (clipboard.readText() || '').trim();
  if (/^https?:\/\/\S+$/i.test(text) && (force || text !== lastClip)) {
    lastClip = text; showWindow();
    if (win) win.webContents.send('ui:addUrl', text);
  } else if (force) { showWindow(); if (win) win.webContents.send('ui:addUrl', ''); }
}
setInterval(() => {
  if (!settings.clipboardWatch) return;
  const t = (clipboard.readText() || '').trim();
  if (t !== lastClip && /^https?:\/\/\S+\.(zip|rar|7z|tar|gz|exe|msi|apk|deb|mp4|mkv|webm|mov|avi|flv|ts|m3u8|mpd|mp3|m4a|flac|wav|ogg|opus|pdf|epub|iso|dmg|jpg|jpeg|png|gif|webp|srt)(\?\S*)?$/i.test(t)) addFromClipboard(false);
  else lastClip = t;
}, 2500).unref?.();

/* ---------- adding downloads ---------- */
async function addDownload(url, opts = {}) {
  url = String(url || '').trim();
  if (!/^https?:\/\//i.test(url)) throw new Error('Only http/https links are supported');
  if (!settings.allowPrivateNetwork && isBlockedDownloadUrl(url))
    throw new Error('Blocked: private/local network address (enable "Allow private network downloads" in Settings to override)');
  const media = !opts.forceDirect && isMediaPageUrl(url);
  const dup = media ? yt.findDuplicate(url) : dm.findDuplicate(url);
  if (dup && settings.duplicatePolicy === 'skip' && !opts.force) {
    log('INFO', `Duplicate skipped: ${url}`);
    return { ...dup, duplicate: true, skipped: true };
  }
  if (media) {
    yt.setDefaultDir(settings.categoryFolders
      ? path.join(settings.defaultDir, opts.quality === 'audio' ? 'Audio' : 'Video')
      : settings.defaultDir);
    const item = yt.add(url, opts);
    return dup && !opts.force ? { ...item, duplicate: true } : item;
  }
  const dir = opts.dir || (settings.categoryFolders && opts.filename
    ? path.join(settings.defaultDir, opts.category || categoryOf(opts.filename, settings.categoryRules))
    : settings.defaultDir);
  const item = await dm.add(url, { ...opts, dir });
  return dup && !opts.force ? { ...item, duplicate: true } : item;
}

/* ---------- localhost bridge (paired-extension + token) ----------
   Threat model: any website / other extension / DNS-rebinding page
   must not drive downloads. Defences, all required for POSTs:
   1. Host header must be 127.0.0.1/localhost (rebinding guard).
   2. Origin must be a browser-extension origin (websites, incl.
      youtube.com, relay through the extension background worker).
   3. First use: extension POSTs /pair; Omar confirms in an app
      dialog; app stores that extension ID + a random per-install
      token. Later calls need the paired ID origin AND the token
      header (extension keeps it in chrome.storage.local).
   /ping stays unauthenticated (reveals only app name/version) so
   the extension can tell whether OmarDM is running before pairing. */
const bridgeFile = () => path.join(userData(), 'bridge.json');
let bridgeAuth = { token: '', extensionId: '' };
try { bridgeAuth = { ...bridgeAuth, ...JSON.parse(fs.readFileSync(bridgeFile(), 'utf8')) }; } catch {}
if (!bridgeAuth.token) {
  bridgeAuth.token = crypto.randomBytes(32).toString('hex');
  try { atomicWriteJson(bridgeFile(), bridgeAuth); } catch {}
}
function tokenOk(given) {
  const a = Buffer.from(String(given || '')), b = Buffer.from(bridgeAuth.token);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function startBridge() {
  const srv = http.createServer(async (req, res) => {
    const origin = req.headers.origin || '';
    const json = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (!isAllowedBridgeHost(req.headers.host)) return json(403, { ok: false, error: 'Host not allowed' });
    if (isAllowedBridgeOrigin(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-OmarDM-Token');
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
      res.setHeader('Vary', 'Origin');
    }
    if (req.method === 'OPTIONS') {
      if (!isAllowedBridgeOrigin(origin)) return json(403, { ok: false, error: 'Origin not allowed' });
      res.writeHead(204); return res.end();
    }
    if (req.method === 'GET' && req.url === '/ping') {
      return json(200, { ok: true, app: 'OmarDM', version: VERSION, ffmpeg: !!yt.ffmpegPath, paired: !!bridgeAuth.extensionId });
    }
    if (!isAllowedBridgeOrigin(origin)) { log('WARN', `Bridge rejected origin ${origin}`); return json(403, { ok: false, error: 'Origin not allowed' }); }
    const extId = bridgeExtensionId(origin);
    if (req.method === 'POST' && req.url === '/pair') {
      if (bridgeAuth.extensionId === extId) return json(200, { ok: true, token: bridgeAuth.token });
      const r = await dialog.showMessageBox(win, {
        type: 'question', buttons: ['Allow', 'Deny'], defaultId: 1, cancelId: 1,
        title: 'OmarDM Connector pairing',
        message: 'Allow this browser extension to send downloads to OmarDM?',
        detail: 'Extension ID: ' + extId + '\nOnly allow if you just installed/reloaded the OmarDM Connector.',
      }).catch(() => ({ response: 1 }));
      if (r.response !== 0) return json(403, { ok: false, error: 'Pairing denied in OmarDM' });
      bridgeAuth.extensionId = extId;
      bridgeAuth.token = crypto.randomBytes(32).toString('hex');
      try { atomicWriteJson(bridgeFile(), bridgeAuth); } catch {}
      log('INFO', 'Bridge paired with extension ' + extId);
      return json(200, { ok: true, token: bridgeAuth.token });
    }
    if (bridgeAuth.extensionId !== extId || !tokenOk(req.headers['x-omardm-token']))
      return json(401, { ok: false, error: 'Pairing required', pair: true });
    if (req.method === 'POST' && ['/add', '/youtube/info', '/youtube/download', '/media/info', '/media/download'].includes(req.url)) {
      let body = '', size = 0;
      req.on('data', c => { size += c.length; if (size > 65536) req.destroy(); else body += c; });
      req.on('end', async () => {
        try {
          const data = JSON.parse(body || '{}');
          if (!settings.allowPrivateNetwork && isBlockedDownloadUrl(data.url)) throw new Error('Blocked: private/local network address');
          if (req.url.endsWith('/info')) return json(200, await yt.info(data.url));
          if (req.url.endsWith('/download')) {
            const item = await addDownload(data.url, { quality: data.quality, label: data.label, title: data.title, size: data.size });
            return json(200, { ok: true, id: item.id });
          }
          const item = await addDownload(data.url, { filename: data.filename, forceDirect: !!data.direct });
          return json(200, { ok: true, id: item && item.id });
        } catch (e) { return json(400, { ok: false, error: String(e.message || e) }); }
      });
    } else { res.writeHead(404); res.end(); }
  });
  srv.on('error', e => log('WARN', 'Bridge listen failed: ' + e.message));
  srv.listen(47821, '127.0.0.1');
}

/* ---------- updates: yt-dlp for real, OmarDM honestly ---------- */
function httpsGet(url, redirects = 0, extraHeaders) {
  return new Promise((resolve, reject) => {
    // Explicit User-Agent on every request: GitHub answers HTTP 403
    // to requests without one.
    const headers = { 'User-Agent': updater.userAgent(VERSION), ...(extraHeaders || {}) };
    const req = https.get(url, { headers }, res => {
      if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location && redirects < 8) {
        res.resume();
        return resolve(httpsGet(new URL(res.headers.location, url).toString(), redirects + 1, extraHeaders));
      }
      if (res.statusCode !== 200) {
        // Keep GitHub's own explanation (e.g. API rate limit) instead
        // of a bare "HTTP 403".
        const chunks = [];
        res.on('data', c => { if (Buffer.concat(chunks).length < 4096) chunks.push(c); });
        res.on('end', () => {
          let detail = '';
          try { detail = JSON.parse(Buffer.concat(chunks).toString('utf8')).message || ''; } catch {}
          const reset = res.headers['x-ratelimit-reset'];
          if (res.statusCode === 403 && reset && +reset * 1000 > Date.now())
            detail = (detail ? detail + ' ' : '') + 'Try again after ' + new Date(+reset * 1000).toLocaleTimeString() + '.';
          reject(new Error('HTTP ' + res.statusCode + ' from ' + url + (detail ? ' — ' + detail : '')));
        });
        res.on('error', reject);
        return;
      }
      resolve(res);
    });
    req.setTimeout(30000, () => req.destroy(new Error('Request timed out: ' + url)));
    req.on('error', reject);
  });
}
async function httpsGetText(url, extraHeaders) {
  const res = await httpsGet(url, 0, extraHeaders);
  const chunks = [];
  for await (const c of res) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}
/* Latest OmarDM release, without depending on the rate-limited
   GitHub API: /releases/latest redirects to /releases/tag/vX.Y.Z and
   asset names are fixed, so the tag is all we need. The API (with
   proper User-Agent/Accept headers) is only a fallback. */
let updateCache = { at: 0, info: null };
async function latestReleaseInfo(force) {
  if (!force && updateCache.info && Date.now() - updateCache.at < 10 * 60 * 1000) return updateCache.info;
  let info = null, firstError = null;
  try {
    const tag = await new Promise((resolve, reject) => {
      const rq = https.get(updater.LATEST_PAGE, { headers: { 'User-Agent': updater.userAgent(VERSION) } }, res => {
        res.resume();
        resolve(updater.tagFromLocation(res.headers.location || ''));
      });
      rq.setTimeout(15000, () => rq.destroy(new Error('Update check timed out')));
      rq.on('error', reject);
    });
    if (tag) info = updater.summarizeTag(tag, VERSION);
  } catch (e) { firstError = e; }
  if (!info) {
    try {
      const rel = JSON.parse(await httpsGetText(updater.API_LATEST, updater.githubHeaders(VERSION)));
      info = updater.summarize(rel, VERSION);
    } catch (e) { throw firstError || e; }
  }
  updateCache = { at: Date.now(), info };
  return info;
}
function ytdlpVersion() {
  return new Promise(resolve => {
    execFile(findYtdlp(), ['--version'], { windowsHide: true, timeout: 15000 },
      (err, stdout) => resolve(err ? '' : String(stdout).trim()));
  });
}
const YTDLP_RELEASE = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/';
async function checkUpdates() {
  const current = await ytdlpVersion();
  let latest = '', error = '';
  try {
    // The release tag is in the redirect target of /releases/latest.
    latest = await new Promise((resolve, reject) => {
      const rq = https.get('https://github.com/yt-dlp/yt-dlp/releases/latest',
        { headers: { 'User-Agent': updater.userAgent(VERSION) } }, res => {
          res.resume();
          const loc = res.headers.location || '';
          const m = /\/tag\/([\w.-]+)/.exec(loc);
          resolve(m ? m[1] : '');
        });
      rq.setTimeout(15000, () => rq.destroy(new Error('yt-dlp check timed out')));
      rq.on('error', reject);
    });
  } catch (e) { error = e.message; }
  let appInfo;
  try {
    appInfo = await latestReleaseInfo();
    appInfo.message = appInfo.available
      ? `OmarDM v${appInfo.latest} available (you have v${VERSION}). Click Update OmarDM.`
      : `OmarDM is up to date (v${VERSION}).`;
  } catch (e) {
    appInfo = { available:false, current:VERSION, latest:'', error:e.message,
      page: updater.RELEASES_PAGE,
      message:'Could not check OmarDM updates: '+e.message };
  }
  return {
    app: appInfo,
    ytdlp: { current, latest, updateAvailable: !!(current && latest && compareVersions(latest, current) > 0), error },
  };
}
async function updateYtdlp() {
  const sums = await httpsGetText(YTDLP_RELEASE + 'SHA2-256SUMS');
  const expected = parseShaSums(sums, 'yt-dlp.exe');
  if (!expected) throw new Error('Could not find yt-dlp.exe checksum in official SHA2-256SUMS');
  const res = await httpsGet(YTDLP_RELEASE + 'yt-dlp.exe');
  const dir = path.join(userData(), 'bin');
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, 'yt-dlp.exe.download');
  const hash = crypto.createHash('sha256');
  const ws = fs.createWriteStream(tmp);
  for await (const chunk of res) { hash.update(chunk); ws.write(chunk); }
  await new Promise((resolve, reject) => ws.end(err => err ? reject(err) : resolve()));
  const actual = hash.digest('hex');
  if (actual !== expected) {
    try { fs.unlinkSync(tmp); } catch {}
    throw new Error('yt-dlp checksum mismatch — download discarded');
  }
  const dest = path.join(dir, 'yt-dlp.exe');
  try { if (fs.existsSync(dest)) fs.copyFileSync(dest, dest + '.bak'); } catch {}
  fs.renameSync(tmp, dest);
  yt.ytdlpPath = dest;
  const version = await ytdlpVersion();
  log('INFO', `yt-dlp updated to ${version} (SHA-256 verified)`);
  return { ok: true, version };
}


async function installAppUpdate() {
  const info = await latestReleaseInfo(true);
  if (!info.available) return { ok:false, message:'Already up to date (v'+VERSION+')' };
  if (!info.setup) throw new Error('Release v'+info.latest+' has no OmarDM Setup .exe asset');
  if (!info.sums) throw new Error('Release v'+info.latest+' has no SHA256SUMS.txt — refusing to install an unverified update');
  const safeName = updater.safeSetupName(info.setup.name);
  if (!safeName) throw new Error('Unsafe update filename: '+info.setup.name);
  const dir = path.join(userData(), 'updates'); fs.mkdirSync(dir,{recursive:true});
  const dest = path.join(dir, safeName);
  if (!dest.startsWith(dir + path.sep)) throw new Error('Update path escapes updates folder');
  const res = await httpsGet(info.setup.url);
  const hash = crypto.createHash('sha256'); const ws = fs.createWriteStream(dest+'.part');
  for await (const c of res) { hash.update(c); ws.write(c); }
  await new Promise((res2,rej)=>ws.end(e=>e?rej(e):res2()));
  const expected = updater.parseSums(await httpsGetText(info.sums.url), safeName);
  if (!expected) { try{fs.unlinkSync(dest+'.part');}catch{} throw new Error('Update checksum not found in SHA256SUMS.txt — discarded'); }
  if (hash.digest('hex') !== expected) { try{fs.unlinkSync(dest+'.part');}catch{} throw new Error('Update checksum mismatch — discarded'); }
  fs.renameSync(dest+'.part', dest);
  log('INFO','OmarDM update v'+info.latest+' downloaded, launching installer');
  const err = await shell.openPath(dest);
  if (err) throw new Error('Could not launch installer: '+err);
  setTimeout(()=>{ quitting=true; app.quit(); }, 1500);
  return { ok:true, version:info.latest, file:dest };
}


/* ---------- OmarWeb browser ---------- */
let browserVisible=false, browserBounds=null, activeTabId=null, tabSeq=0;
const tabs=new Map(); let bookmarks=[], history=[];
const browserFile=()=>path.join(userData(),'omarweb.json');
try{const d=JSON.parse(fs.readFileSync(browserFile(),'utf8'));bookmarks=Array.isArray(d.bookmarks)?d.bookmarks:[];history=Array.isArray(d.history)?d.history:[];}catch{}
function saveBrowser(){try{atomicWriteJson(browserFile(),{bookmarks,history:history.slice(0,500)});}catch(e){log('ERROR','OmarWeb save: '+e.message)}}
function tabInfo(t){const wc=t.view.webContents;return{id:t.id,title:omarweb.cleanTitle(wc.getTitle(),wc.getURL()),url:wc.getURL(),loading:wc.isLoading(),canBack:wc.canGoBack(),canForward:wc.canGoForward(),favicon:t.favicon||'',zoom:wc.getZoomFactor()};}
function browserState(){return{visible:browserVisible,activeTabId,tabs:[...tabs.values()].map(tabInfo),bookmarks,history:history.slice(0,100)};}
function pushBrowser(){if(win&&!win.isDestroyed())win.webContents.send('browser:update',browserState());}
function layoutBrowser(){if(!win||win.isDestroyed())return;const b=browserBounds||{x:0,y:180,width:win.getContentBounds().width,height:win.getContentBounds().height-180};for(const t of tabs.values())t.view.setBounds(browserVisible&&t.id===activeTabId?b:{x:0,y:0,width:0,height:0});}
function setBrowserVisible(v){browserVisible=!!v;if(browserVisible&&!tabs.size)newTab(omarweb.HOME);layoutBrowser();pushBrowser();}
function recordHistory(wc){const url=wc.getURL();if(!omarweb.isSafeUrl(url))return;history=history.filter(h=>h.url!==url);history.unshift({url,title:omarweb.cleanTitle(wc.getTitle(),url),at:Date.now()});history=history.slice(0,500);saveBrowser();}
function newTab(rawUrl){
 if(!win||win.isDestroyed())return null;
 const id=++tabSeq;
 const view=new WebContentsView({webPreferences:{partition:'persist:omarweb',contextIsolation:true,nodeIntegration:false,sandbox:true}});
 const t={id,view,favicon:''};tabs.set(id,t);win.contentView.addChildView(view);activeTabId=id;
 const wc=view.webContents;
 wc.setWindowOpenHandler(({url})=>{if(omarweb.isSafeUrl(url))newTab(url);return{action:'deny'};});
 wc.on('will-navigate',(e,url)=>{if(!omarweb.isSafeUrl(url))e.preventDefault();});
 wc.on('did-navigate',()=>{recordHistory(wc);pushBrowser();});
 wc.on('did-navigate-in-page',()=>pushBrowser());
 wc.on('page-title-updated',()=>{recordHistory(wc);pushBrowser();});
 wc.on('page-favicon-updated',(_e,icons)=>{t.favicon=(icons&&icons[0])||'';pushBrowser();});
 wc.on('did-start-loading',pushBrowser);wc.on('did-stop-loading',pushBrowser);
 wc.on('context-menu',(_e,params)=>{
   const items=[];
   if(params.linkURL&&omarweb.isSafeUrl(params.linkURL)){
     items.push({label:'Open link in new tab',click:()=>newTab(params.linkURL)});
     items.push({label:'Download link with OmarDM',click:()=>addDownload(params.linkURL,{}).then(()=>notify('OmarDM','Download added')).catch(e=>notify('OmarDM',e.message))});
     items.push({label:'Copy link address',click:()=>clipboard.writeText(params.linkURL)});
   }
   if(params.mediaType==='image'&&params.srcURL)items.push({label:'Download image with OmarDM',click:()=>addDownload(params.srcURL,{forceDirect:true}).catch(e=>notify('OmarDM',e.message))});
   if(params.selectionText)items.push({label:'Search Google for selection',click:()=>newTab(omarweb.normalizeInput(params.selectionText))});
   items.push({type:'separator'},{label:'Download this page media with OmarDM',click:()=>downloadCurrentMedia()},
     {label:'Back',enabled:wc.canGoBack(),click:()=>wc.goBack()},{label:'Forward',enabled:wc.canGoForward(),click:()=>wc.goForward()},
     {label:'Reload',click:()=>wc.reload()});
   Menu.buildFromTemplate(items).popup({window:win});
 });
 wc.on('before-input-event',(e,input)=>{
   if(input.type!=='keyDown')return;const k=input.key.toLowerCase();
   if(input.control&&k==='t'){e.preventDefault();newTab();}
   else if(input.control&&k==='w'){e.preventDefault();closeTab(id);}
   else if(input.control&&k==='l'){e.preventDefault();if(win)win.webContents.send('ui:browser-focus');}
   else if(input.control&&k==='r'){e.preventDefault();wc.reload();}
   else if(input.alt&&k==='arrowleft'&&wc.canGoBack()){e.preventDefault();wc.goBack();}
   else if(input.alt&&k==='arrowright'&&wc.canGoForward()){e.preventDefault();wc.goForward();}
 });
 wc.loadURL(omarweb.normalizeInput(rawUrl||omarweb.HOME));
 layoutBrowser();pushBrowser();return id;
}
function closeTab(id){const t=tabs.get(id);if(!t)return;tabs.delete(id);try{win.contentView.removeChildView(t.view);}catch{}try{t.view.webContents.close();}catch{}
 if(activeTabId===id)activeTabId=tabs.size?[...tabs.keys()].at(-1):null;
 if(browserVisible&&!tabs.size)newTab(omarweb.HOME);layoutBrowser();pushBrowser();}
function activeWc(){const t=tabs.get(activeTabId);return t?t.view.webContents:null;}
async function downloadCurrentMedia(){const wc=activeWc();if(!wc)return{ok:false,error:'No tab'};const url=wc.getURL();try{const item=await addDownload(url,{title:wc.getTitle()});notify('OmarDM','Media download added');return{ok:true,id:item.id};}catch(e){notify('OmarDM',e.message);return{ok:false,error:e.message};}}
function setupBrowserSession(){
 const ses=session.fromPartition('persist:omarweb');
 ses.setPermissionRequestHandler((_wc,_perm,cb)=>cb(false));
 ses.on('will-download',async(e,item)=>{
   e.preventDefault();const url=item.getURL();
   try{await addDownload(url,{filename:item.getFilename(),forceDirect:true});notify('OmarDM — Download added',item.getFilename());}
   catch(err){log('ERROR','OmarWeb download: '+err.message);notify('OmarDM',err.message);}
 });
}

/* ---------- IPC ---------- */
const isYt = id => yt.list().some(i => i.id === id);
const mgrFor = id => isYt(id) ? yt : dm;
const findItem = id => allDownloads().find(x => x.id === id);

ipcMain.handle('state:get', () => state());
ipcMain.handle('dl:add', (_e, url, opts) => addDownload(url, opts || {}));
ipcMain.handle('dl:addBatch', async (_e, text, opts) => {
  const urls = parseBatchUrls(text);
  const results = [];
  for (const u of urls) {
    try { results.push({ url: u, ok: true, id: (await addDownload(u, opts || {})).id }); }
    catch (e) { results.push({ url: u, ok: false, error: e.message }); }
  }
  return results;
});
ipcMain.handle('dl:pause', (_e, id) => mgrFor(id).pause(id));
ipcMain.handle('dl:resume', (_e, id) => mgrFor(id).resume(id));
ipcMain.handle('dl:remove', (_e, id, del) => mgrFor(id).remove(id, !!del));
ipcMain.handle('dl:pauseAll', () => { dm.pauseAll(); yt.pauseAll(); });
ipcMain.handle('dl:resumeAll', () => { dm.resumeAll(); yt.resumeAll(); });
ipcMain.handle('dl:clearCompleted', () => { dm.clearCompleted(); yt.clearCompleted(); });
ipcMain.handle('dl:clearFailed', () => { dm.clearByStatus('error'); yt.clearByStatus('error'); });
ipcMain.handle('dl:setPriority', (_e, id, p) => mgrFor(id).setPriority(id, p));
ipcMain.handle('dl:schedule', (_e, id, ts) => mgrFor(id).schedule(id, ts));
ipcMain.handle('dl:verifyChecksum', (_e, id, algo, expected) => mgrFor(id).verifyChecksum(id, algo, expected));
ipcMain.handle('dl:bulk', (_e, ids, action) => {
  for (const id of Array.isArray(ids) ? ids.slice(0, 1000) : []) {
    const m = mgrFor(id);
    if (action === 'pause') m.pause(id);
    else if (action === 'resume') m.resume(id);
    else if (action === 'remove') m.remove(id, false);
  }
  push();
});
ipcMain.handle('dl:openFile', (_e, id) => openItemFile(id));
ipcMain.handle('dl:openFolder', (_e, id) => openItemFolder(id));
ipcMain.handle('dl:copyLink', (_e, id) => { const i = findItem(id); if (i) clipboard.writeText(i.url); });
ipcMain.handle('dl:exportHistory', async () => {
  const r = await dialog.showSaveDialog(win, {
    defaultPath: path.join(app.getPath('documents'), 'omardm-history.csv'),
    filters: [{ name: 'CSV', extensions: ['csv'] }],
  });
  if (r.canceled || !r.filePath) return null;
  fs.writeFileSync(r.filePath, historyCsv(allDownloads()));
  log('INFO', 'History exported to ' + r.filePath);
  return r.filePath;
});
ipcMain.handle('settings:save', (_e, s) => {
  settings = validateSettings(s, settings);
  if (!settings.defaultDir) settings.defaultDir = path.join(app.getPath('downloads'), 'OmarDM');
  dm.setSettings(settings);
  yt.setSettings({ ...settings, maxConcurrent: Math.min(5, settings.maxConcurrent) });
  try { app.setLoginItemSettings({ openAtLogin: !!settings.startWithWindows }); } catch {}
  saveSettingsFile();
  log('INFO', 'Settings saved');
  schedulerTick();
  push(); return state();
});
ipcMain.handle('settings:pickFolder', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: settings.defaultDir });
  return r.canceled ? null : r.filePaths[0];
});
function extensionDir() {
  return app.isPackaged ? path.join(process.resourcesPath, 'extension') : path.join(__dirname, 'extension');
}
ipcMain.handle('ext:openFolder', () => openPathChecked(extensionDir()));
ipcMain.handle('ext:info', () => ({ dir: extensionDir(), version: VERSION }));
ipcMain.handle('win:tray', () => win && win.hide());
ipcMain.handle('logs:get', () => logger.tail(300));
ipcMain.handle('logs:openFolder', () => openPathChecked(path.join(userData(), 'logs')));
ipcMain.handle('update:check', () => checkUpdates());
ipcMain.handle('update:ytdlp', () => updateYtdlp());
ipcMain.handle('update:app', () => installAppUpdate());
ipcMain.handle('update:page', () => shell.openExternal(updater.RELEASES_PAGE));
ipcMain.handle('app:about', async () => ({
  version: VERSION, electron: process.versions.electron, node: process.versions.node,
  ytdlp: await ytdlpVersion(), ffmpeg: !!yt.ffmpegPath,
  downloadDir: settings.defaultDir, userData: userData(),
  schedulerNext: settings.schedulerEnabled && !isWithinWindow(new Date(), settings.schedulerStart, settings.schedulerStop)
    ? nextWindowStart(new Date(), settings.schedulerStart) : null,
}));


ipcMain.handle('browser:state',()=>browserState());
ipcMain.handle('browser:show',(_e,v)=>{setBrowserVisible(v);return browserState();});
ipcMain.handle('browser:bounds',(_e,b)=>{browserBounds={x:Math.max(0,+b.x||0),y:Math.max(0,+b.y||0),width:Math.max(0,+b.width||0),height:Math.max(0,+b.height||0)};layoutBrowser();});
ipcMain.handle('browser:newTab',(_e,url)=>{newTab(url);return browserState();});
ipcMain.handle('browser:closeTab',(_e,id)=>{closeTab(id);return browserState();});
ipcMain.handle('browser:activate',(_e,id)=>{if(tabs.has(id))activeTabId=id;layoutBrowser();pushBrowser();return browserState();});
ipcMain.handle('browser:navigate',(_e,url)=>{const wc=activeWc();if(wc)wc.loadURL(omarweb.normalizeInput(url));return browserState();});
ipcMain.handle('browser:back',()=>{const wc=activeWc();if(wc&&wc.canGoBack())wc.goBack();});
ipcMain.handle('browser:forward',()=>{const wc=activeWc();if(wc&&wc.canGoForward())wc.goForward();});
ipcMain.handle('browser:reload',()=>{const wc=activeWc();if(wc)wc.isLoading()?wc.stop():wc.reload();});
ipcMain.handle('browser:home',()=>{const wc=activeWc();if(wc)wc.loadURL(omarweb.HOME);});
ipcMain.handle('browser:downloadMedia',()=>downloadCurrentMedia());
ipcMain.handle('browser:bookmark',()=>{const wc=activeWc();if(!wc)return browserState();const url=wc.getURL();const i=bookmarks.findIndex(b=>b.url===url);if(i>=0)bookmarks.splice(i,1);else bookmarks.unshift({url,title:omarweb.cleanTitle(wc.getTitle(),url),at:Date.now()});saveBrowser();pushBrowser();return browserState();});
ipcMain.handle('browser:clearHistory',()=>{history=[];saveBrowser();pushBrowser();return browserState();});
ipcMain.handle('browser:find',(_e,text)=>{const wc=activeWc();if(wc&&text)wc.findInPage(String(text));else if(wc)wc.stopFindInPage('clearSelection');});
ipcMain.handle('browser:zoom',(_e,delta)=>{const wc=activeWc();if(wc)wc.setZoomFactor(Math.max(.25,Math.min(3,wc.getZoomFactor()+(+delta||0))));pushBrowser();return browserState();});
ipcMain.handle('browser:copyUrl',()=>{const wc=activeWc();if(wc)clipboard.writeText(wc.getURL());});

/* ---------- lifecycle ---------- */
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else {
  app.on('second-instance', (_e, argv) => {
    showWindow();
    const raw = argv.find(a => /^https?:\/\//i.test(a) || a.startsWith('omardm://'));
    const url = raw ? parseProtocolUrl(raw) : '';
    if (url && win) win.webContents.send('ui:addUrl', url);
  });
  app.whenReady().then(() => {
    try { app.setAsDefaultProtocolClient('omardm'); } catch {}
    try { app.setLoginItemSettings({ openAtLogin: !!settings.startWithWindows }); } catch {}
    log('INFO', `OmarDM v${VERSION} started`);
    setupBrowserSession(); createWindow(); createTray(); startBridge(); schedulerTick(); push();
    ytdlpVersion().then(v => { if (v) log('INFO', 'yt-dlp ' + v); });
    setTimeout(async () => { try {
      const info = await latestReleaseInfo();
      if (info.available) {
        log('INFO', 'OmarDM update available v'+info.latest);
        if (win && !win.isDestroyed()) win.webContents.send('app:update-available', info);
        try { new Notification({ title:'OmarDM update available', body:'v'+info.latest+' is ready. Open Settings → Check for updates → Update OmarDM.' }).show(); } catch {}
      }
    } catch (e) { log('WARN','Update check: '+e.message); } }, 8000);
    const url = process.argv.find(a => /^https?:\/\//i.test(a));
    if (url) setTimeout(() => win && win.webContents.send('ui:addUrl', url), 800);
  });
  app.on('window-all-closed', () => { /* tray app: keep running */ });
  app.on('before-quit', () => { quitting = true; dm.pauseAll(); yt.pauseAll(); persistNow(); log('INFO', 'OmarDM quit'); });
}
