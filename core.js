'use strict';
/* OmarDM core — pure, testable helpers shared by main / engines. */
const path = require('path');

const CATEGORIES = {
  Video: ['mp4','mkv','avi','mov','webm','wmv','flv','m4v','mpg','mpeg','ts','3gp','ogv'],
  Audio: ['mp3','wav','flac','aac','ogg','m4a','wma','opus','aiff','mid','midi'],
  Documents: ['pdf','doc','docx','xls','xlsx','ppt','pptx','txt','epub','csv','odt','rtf','md','mobi'],
  Compressed: ['zip','rar','7z','tar','gz','bz2','xz','zst','tgz','cab'],
  Programs: ['exe','msi','apk','dmg','deb','rpm','appimage','bat','cmd','ps1','iso','img','bin'],
  Images: ['jpg','jpeg','png','gif','webp','bmp','svg','tiff','tif','ico','heic','avif'],
};
const CATEGORY_NAMES = [...Object.keys(CATEGORIES), 'Other'];

function categoryOf(name = '', rules) {
  const clean = String(name).split('?')[0].split('#')[0];
  const lower = clean.toLowerCase();
  // Compound archive extensions first (.tar.gz, .tar.xz …)
  if (/\.(tar\.(gz|bz2|xz|zst)|tgz)$/.test(lower)) return 'Compressed';
  const ext = path.extname(lower).slice(1);
  if (rules && typeof rules === 'object') {
    const r = rules[ext];
    if (r && CATEGORY_NAMES.includes(r)) return r;
  }
  for (const [cat, exts] of Object.entries(CATEGORIES)) if (exts.includes(ext)) return cat;
  return 'Other';
}

const WIN_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
function sanitizeFilename(name) {
  let raw = String(name || 'download');
  try { raw = decodeURIComponent(raw); } catch { /* malformed % escapes: keep raw */ }
  let n = raw.split(/[\\/]/).pop()
    .replace(/[<>:"|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/[. ]+$/, '')           // Windows forbids trailing dots/spaces
    .trim();
  if (!n || n === '.' || n === '..') n = 'download';
  if (WIN_RESERVED.test(n)) n = '_' + n;
  if (n.length > 180) { const e = path.extname(n); n = n.slice(0, 180 - e.length).replace(/[. ]+$/, '') + e; }
  return n;
}

function filenameFromHeaders(headers, urlStr) {
  const cd = (headers && headers['content-disposition']) || '';
  let m = cd.match(/filename\*\s*=\s*UTF-8''([^;]+)/i) || cd.match(/filename\s*=\s*"?([^";]+)"?/i);
  if (m) return sanitizeFilename(m[1]);
  try {
    const u = new URL(urlStr);
    const last = u.pathname.split('/').filter(Boolean).pop();
    if (last) return sanitizeFilename(last);
  } catch {}
  return 'download';
}

function formatBytes(b) {
  if (b == null || !isFinite(b)) return '—';
  if (b < 1024) return Math.round(b) + ' B';
  const u = ['KB', 'MB', 'GB', 'TB', 'PB', 'EB', 'ZB', 'YB']; let v = b / 1024, i = 0;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return v.toFixed(v >= 100 ? 0 : v >= 10 ? 1 : 2) + ' ' + u[i];
}

// Speed display: bytes/sec in, scaled bit-rate out, no ceiling —
// bps -> Kbps -> Mbps -> Gbps -> Tbps -> Pbps -> Ebps -> Zbps -> Ybps.
function formatSpeed(bytesPerSec) {
  if (bytesPerSec == null || !isFinite(bytesPerSec) || bytesPerSec < 0) return '—';
  const u = ['bps', 'Kbps', 'Mbps', 'Gbps', 'Tbps', 'Pbps', 'Ebps', 'Zbps', 'Ybps'];
  let v = bytesPerSec * 8, i = 0;
  while (v >= 1000 && i < u.length - 1) { v /= 1000; i++; }
  const num = i === 0 ? String(Math.round(v))
    : v.toFixed(v >= 100 ? 0 : v >= 10 ? 1 : 2);
  return num + ' ' + u[i];
}

/* ---------- scheduler window (daily HH:MM – HH:MM, may wrap midnight) ---------- */
function parseHHMM(s) {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(String(s || '').trim());
  return m ? (+m[1]) * 60 + (+m[2]) : null;
}
function isWithinWindow(now, startHHMM, stopHHMM) {
  const start = parseHHMM(startHHMM), stop = parseHHMM(stopHHMM);
  if (start == null || stop == null || start === stop) return true; // unset = always
  const mins = now.getHours() * 60 + now.getMinutes();
  return start < stop ? (mins >= start && mins < stop) : (mins >= start || mins < stop);
}
function nextWindowStart(now, startHHMM) {
  const start = parseHHMM(startHHMM);
  if (start == null) return null;
  const d = new Date(now); d.setHours(Math.floor(start / 60), start % 60, 0, 0);
  if (d <= now) d.setDate(d.getDate() + 1);
  return d.getTime();
}

/* ---------- versions / yt-dlp update sums ---------- */
function compareVersions(a, b) {
  const pa = String(a || '').replace(/^v/i, '').split(/[.-]/).map(x => parseInt(x, 10) || 0);
  const pb = String(b || '').replace(/^v/i, '').split(/[.-]/).map(x => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}
function parseShaSums(text, filename) {
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^([a-f0-9]{64})\s+\*?(.+)$/i.exec(line.trim());
    if (m && m[2].trim() === filename) return m[1].toLowerCase();
  }
  return '';
}

/* ---------- bridge origin policy ----------
   The localhost bridge must not be callable by arbitrary websites
   (drive-by downloads). Browsers cannot forge Origin, so allow only:
   the extension itself, YouTube pages (content script), and no-Origin
   local clients (curl / local apps — already trusted local processes). */
function isAllowedBridgeOrigin(origin) {
  // Only browser-extension origins may call the bridge. Websites
  // (incl. youtube.com) must relay via the extension background
  // worker; empty Origin is rejected (no anonymous local callers).
  return /^(chrome-extension|moz-extension|safari-web-extension):\/\/[a-z0-9-]+$/i.test(String(origin||''));
}
function bridgeExtensionId(origin){
  const m=/^(?:chrome-extension|moz-extension|safari-web-extension):\/\/([a-z0-9-]+)$/i.exec(String(origin||''));
  return m?m[1]:'';
}
function isAllowedBridgeHost(host){
  return /^(127\.0\.0\.1|localhost|\[::1\])(:47821)?$/i.test(String(host||''));
}
/* SSRF guard: block loopback/link-local/private/reserved targets
   unless the user explicitly enables allowPrivateNetwork. */
function isPrivateIp(ip){
  const s=String(ip||'').toLowerCase().replace(/^\[|\]$/g,'');
  if(s==='::1'||s==='::'||s.startsWith('fe80:')||s.startsWith('fc')||s.startsWith('fd'))return true;
  const m=/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(s); if(!m)return false;
  const [a,b]=[+m[1],+m[2]];
  return a===0||a===10||a===127||(a===172&&b>=16&&b<=31)||(a===192&&b===168)||
    (a===169&&b===254)||(a===100&&b>=64&&b<=127)||a>=224;
}
function isBlockedDownloadUrl(urlStr){
  let u; try{u=new URL(urlStr);}catch{return true;}
  if(!/^https?:$/.test(u.protocol))return true;
  const h=u.hostname.toLowerCase();
  if(h==='localhost'||h.endsWith('.localhost')||h.endsWith('.local')||h.endsWith('.internal'))return true;
  return isPrivateIp(h);
}
function parseProtocolUrl(raw){
  const s=String(raw||'').trim();
  const inner=s.replace(/^omardm:\/\//i,'');
  return /^https?:\/\/\S+$/i.test(inner)?inner:'';
}

/* ---------- settings validation (whitelist + clamp) ---------- */
const DEFAULT_SETTINGS = {
  connections: 64, settingsVersion: 5, maxConcurrent: 3, speedLimitKBs: 0,
  globalSpeedLimitKBs: 0, defaultDir: '', clipboardWatch: true,
  categoryFolders: true, closeToTray: true, notifications: true,
  startWithWindows: false, theme: 'dark', autoChecksum: true,
  checksumAlgo: 'sha256', duplicatePolicy: 'ask', // ask|allow|skip (UI asks; engine flags)
  schedulerEnabled: false, schedulerStart: '02:00', schedulerStop: '08:00',
  schedulerPauseOutside: false, onQueueFinish: 'nothing', // nothing|openFolder|quit
  categoryRules: {}, userAgent: '', maxRetries: 5, confirmDeleteFile: true,
  cookiesBrowser: '', // ''|chrome|edge|firefox|brave|opera (logged-in sites)
  allowPrivateNetwork: false, // explicit opt-in for LAN/localhost downloads
  blackBarCrop: true, // v2.8.5 default ON: auto-crop letterbox/pillarbox (implies re-encode; no bars = untouched)
};
function validateSettings(input, base = DEFAULT_SETTINGS) {
  const s = { ...base };
  if (!input || typeof input !== 'object') return s;
  const num = (k, lo, hi) => { if (input[k] !== undefined && isFinite(+input[k])) s[k] = Math.max(lo, Math.min(hi, Math.round(+input[k]))); };
  const bool = k => { if (typeof input[k] === 'boolean') s[k] = input[k]; };
  const str = (k, max = 500) => { if (typeof input[k] === 'string') s[k] = input[k].slice(0, max); };
  num('connections', 1, 64); num('maxConcurrent', 1, 10);
  s.speedLimitKBs = 0; s.globalSpeedLimitKBs = 0; // speed is unlimited, always
  num('maxRetries', 0, 20); num('settingsVersion', 0, 99);
  ['clipboardWatch', 'categoryFolders', 'closeToTray', 'notifications',
   'startWithWindows', 'autoChecksum', 'schedulerEnabled',
   'schedulerPauseOutside', 'confirmDeleteFile', 'allowPrivateNetwork', 'blackBarCrop'].forEach(bool);
  str('defaultDir', 1000); str('userAgent', 300);
  if (['dark', 'light'].includes(input.theme)) s.theme = input.theme;
  if (['sha256', 'sha1', 'md5'].includes(input.checksumAlgo)) s.checksumAlgo = input.checksumAlgo;
  if (['ask', 'allow', 'skip'].includes(input.duplicatePolicy)) s.duplicatePolicy = input.duplicatePolicy;
  if (['nothing', 'openFolder', 'quit'].includes(input.onQueueFinish)) s.onQueueFinish = input.onQueueFinish;
  if (['', 'chrome', 'edge', 'firefox', 'brave', 'opera'].includes(input.cookiesBrowser)) s.cookiesBrowser = input.cookiesBrowser;
  if (parseHHMM(input.schedulerStart) != null) s.schedulerStart = input.schedulerStart;
  if (parseHHMM(input.schedulerStop) != null) s.schedulerStop = input.schedulerStop;
  if (input.categoryRules && typeof input.categoryRules === 'object' && !Array.isArray(input.categoryRules)) {
    const rules = {};
    for (const [ext, cat] of Object.entries(input.categoryRules).slice(0, 100)) {
      const e = String(ext).toLowerCase().replace(/^\./, '').slice(0, 16);
      if (/^[a-z0-9]+$/.test(e) && CATEGORY_NAMES.includes(cat)) rules[e] = cat;
    }
    s.categoryRules = rules;
  }
  return s;
}

function migrateSettings(input) {
  const s = { ...input };
  const v = +s.settingsVersion || 0;
  if (v < 4) { s.connections = 64; s.speedLimitKBs = 0; s.globalSpeedLimitKBs = 0; }
  // v2.8.5: black-bar crop shipped default-off in 2.8.4 and users
  // never saw it run. Turn it on once for pre-v5 settings (the
  // toggle was never meaningfully chosen); turning it off after
  // this migration sticks because settingsVersion is then 5.
  if (v < 5) s.blackBarCrop = true;
  s.settingsVersion = 5;
  return s;
}

/* ---------- queue ordering / batch / export ---------- */
const PRIORITY_RANK = { high: 0, normal: 1, low: 2 };
function priorityRank(p) { return PRIORITY_RANK[p] ?? 1; }
function queueOrder(a, b) {
  return priorityRank(a.priority) - priorityRank(b.priority) ||
    (a.addedAt || 0) - (b.addedAt || 0);
}
function parseBatchUrls(text) {
  const seen = new Set(), out = [];
  for (const line of String(text || '').split(/[\r\n]+/)) {
    const u = line.trim();
    if (/^https?:\/\/\S+$/i.test(u) && !seen.has(u)) { seen.add(u); out.push(u); }
  }
  return out.slice(0, 500);
}
function csvCell(v) {
  let s = String(v == null ? '' : v);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s; // CSV formula injection guard
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function historyCsv(items) {
  const head = ['filename', 'url', 'category', 'status', 'size_bytes', 'added_at', 'completed_at', 'filepath', 'checksum_algo', 'checksum', 'checksum_status'];
  const rows = items.map(i => [
    i.filename || '', i.url || '', i.category || '', i.status || '',
    i.total || 0,
    i.addedAt ? new Date(i.addedAt).toISOString() : '',
    i.completedAt ? new Date(i.completedAt).toISOString() : '',
    i.filepath || '',
    (i.checksum && i.checksum.algo) || '', (i.checksum && i.checksum.actual) || '',
    (i.checksum && i.checksum.status) || '',
  ].map(csvCell).join(','));
  return head.join(',') + '\r\n' + rows.join('\r\n') + (rows.length ? '\r\n' : '');
}
function isValidChecksum(v, algo) {
  const lens = { md5: 32, sha1: 40, sha256: 64 };
  return new RegExp(`^[a-f0-9]{${lens[algo] || 64}}$`, 'i').test(String(v || '').trim());
}

module.exports = {
  CATEGORIES, CATEGORY_NAMES, categoryOf, sanitizeFilename, filenameFromHeaders,
  formatBytes, formatSpeed, parseHHMM, isWithinWindow, nextWindowStart, compareVersions,
  parseShaSums, isAllowedBridgeOrigin, bridgeExtensionId, isAllowedBridgeHost,
  isPrivateIp, isBlockedDownloadUrl, parseProtocolUrl, DEFAULT_SETTINGS, validateSettings, migrateSettings,
  priorityRank, queueOrder, parseBatchUrls, historyCsv, csvCell, isValidChecksum,
};
