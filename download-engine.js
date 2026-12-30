'use strict';
/* OmarDM download engine v2 — segmented HTTP(S) downloads.
   Default 64 connections (max 64), every download high priority, unlimited speed with no cap of any kind, pause/resume per segment,
   priority queue, per-download scheduling, ETag/total validation
   on resume, sidecar resume metadata, checksum verification,
   duplicate detection, disk-space preflight, bounded retries. */
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const zlib = require('zlib');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { URL } = require('url');
const {
  CATEGORIES, categoryOf, sanitizeFilename, filenameFromHeaders,
  formatBytes, queueOrder, isValidChecksum, isBlockedDownloadUrl,
} = require('./core');
const { verifyFile } = require('./checksum');

function uniquePath(dir, filename) {
  let p = path.join(dir, filename); if (!fs.existsSync(p)) return p;
  const ext = path.extname(filename), base = filename.slice(0, filename.length - ext.length);
  for (let i = 1; ; i++) { p = path.join(dir, `${base} (${i})${ext}`); if (!fs.existsSync(p)) return p; }
}

// One HTTP(S) GET following redirects, preserving Range + custom headers.
let allowPrivateNetwork = false;
function requestFollow(urlStr, headers, redirects = 0) {
  if (!allowPrivateNetwork && isBlockedDownloadUrl(urlStr))
    return Promise.reject(new Error('Blocked: private/local network address'));
  return new Promise((resolve, reject) => {
    let u; try { u = new URL(urlStr); } catch (e) { return reject(e); }
    if (!/^https?:$/.test(u.protocol)) return reject(new Error('Only http/https links are supported'));
    const lib = u.protocol === 'https:' ? https : http;
    const req = lib.get(u, {
      agent: AGENTS[u.protocol],
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) OmarDM/2.3',
        'Accept-Encoding': 'identity', ...headers,
      },
    }, res => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location && redirects < 10) {
        res.resume();
        const next = new URL(res.headers.location, u).toString();
        // Never forward Referer to a different host on redirect.
        const h = { ...headers };
        try { if (new URL(next).host !== u.host) delete h.Referer; } catch {}
        resolve(requestFollow(next, h, redirects + 1).then(r => ({ ...r, finalUrl: r.finalUrl || next })));
        return;
      }
      resolve({ res, req, finalUrl: urlStr });
    });
    req.on('socket', s => { try { s.setNoDelay(true); } catch {} });
    req.on('error', reject);
    req.setTimeout(30000, () => req.destroy(new Error('Connection timeout')));
  });
}

const ACTIVE = ['downloading', 'probing', 'verifying'];
// Keep-alive agents with a wide socket pool: 64 segment connections
// per download must never queue behind Node's default agent limits.
const AGENTS = {
  'http:': new http.Agent({ keepAlive: true, maxSockets: 256, maxFreeSockets: 64, scheduling: 'fifo' }),
  'https:': new https.Agent({ keepAlive: true, maxSockets: 256, maxFreeSockets: 64, scheduling: 'fifo' }),
};

class DownloadManager extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.items = new Map();
    this.maxConcurrent = Math.max(1, Math.min(10, opts.maxConcurrent || 3));
    this.connections = Math.max(1, Math.min(64, opts.connections || 64));
    this.speedLimitKBs = 0;       // unlimited, always
    this.globalSpeedLimitKBs = 0; // unlimited, always
    this.defaultDir = opts.defaultDir || process.cwd();
    this.categoryRules = opts.categoryRules || {};
    this.autoChecksum = opts.autoChecksum !== false;
    this.checksumAlgo = opts.checksumAlgo || 'sha256';
    this.maxRetries = opts.maxRetries == null ? 5 : Math.max(0, Math.min(20, opts.maxRetries));
    this.userAgent = opts.userAgent || '';
    this.onLog = typeof opts.onLog === 'function' ? opts.onLog : () => {};
    this._tick = setInterval(() => this._speedTick(), 500);
    if (this._tick.unref) this._tick.unref();
    this._schedTick = setInterval(() => this._promoteScheduled(), 10000);
    if (this._schedTick.unref) this._schedTick.unref();
  }
  setSettings(s = {}) {
    if (s.maxConcurrent) this.maxConcurrent = Math.max(1, Math.min(10, s.maxConcurrent));
    if (s.connections) this.connections = Math.max(1, Math.min(64, s.connections));
    this.speedLimitKBs = 0; this.globalSpeedLimitKBs = 0; // unlimited, always
    if (s.defaultDir) this.defaultDir = s.defaultDir;
    if (s.categoryRules) this.categoryRules = s.categoryRules;
    if (s.autoChecksum !== undefined) this.autoChecksum = !!s.autoChecksum;
    if (s.checksumAlgo) this.checksumAlgo = s.checksumAlgo;
    if (s.maxRetries !== undefined) this.maxRetries = Math.max(0, Math.min(20, s.maxRetries));
    if (s.userAgent !== undefined) this.userAgent = s.userAgent || '';
    allowPrivateNetwork = !!s.allowPrivateNetwork;
    this._pump();
  }
  list() { return [...this.items.values()].map(i => this._public(i)); }
  _public(i) {
    const { reqs, handle, lastBytes, lastTick, pausedFlag, _running, _removed,
      _resumeWhenDone, _encoding, _deleteFileOnRemove, ...rest } = i;
    return { ...rest, segments: (i.segments || []).map(s => ({ ...s })),
      checksum: i.checksum ? { ...i.checksum } : null };
  }
  serialize() { return this.list().map(i => ({ ...i, speed: 0, eta: null })); }
  restore(arr = []) {
    for (const raw of arr || []) {
      if (!raw || !raw.id || !raw.url) continue;
      const item = { ...raw, reqs: new Set(), handle: null,
        lastBytes: raw.downloaded || 0, lastTick: Date.now(), speed: 0, eta: null,
        pausedFlag: true, _running: false, _removed: false,
        priority: 'high', scheduledAt: raw.scheduledAt || null,
        checksum: raw.checksum || null, segments: Array.isArray(raw.segments) ? raw.segments : [] };
      // Clamp corrupt segment progress instead of trusting it blindly.
      for (const s of item.segments) {
        const len = Math.max(0, (s.end - s.start + 1) || 0);
        s.downloaded = Math.max(0, Math.min(len, +s.downloaded || 0));
      }
      if (item.segments.length) item.downloaded = item.segments.reduce((a, s) => a + s.downloaded, 0);
      if (ACTIVE.includes(item.status) || item.status === 'queued') item.status = 'paused';
      if (item.status === 'scheduled' && (!item.scheduledAt || item.scheduledAt <= Date.now())) item.status = 'paused';
      this.items.set(item.id, item);
    }
    this._emit();
  }
  _emit() { this.emit('update', this.list()); }
  _log(level, msg) { try { this.onLog(level, msg); } catch {} }
  _speedTick() {
    const now = Date.now(); let changed = false;
    for (const i of this.items.values()) {
      if (i.status === 'downloading') {
        const dt = (now - i.lastTick) / 1000;
        if (dt > 0) { const inst = Math.max(0, (i.downloaded - i.lastBytes) / dt); i.speed = i.speed ? i.speed * 0.6 + inst * 0.4 : inst; }
        i.eta = (i.total && i.speed > 0) ? Math.max(0, (i.total - i.downloaded) / i.speed) : null;
        changed = true;
      } else if (i.speed) { i.speed = 0; i.eta = null; changed = true; }
      i.lastBytes = i.downloaded; i.lastTick = now;
    }
    if (changed) this._emit();
  }
  findDuplicate(url) {
    const u = String(url || '').trim();
    return this.list().find(i => i.url === u && i.status !== 'error') || null;
  }
  async add(url, opts = {}) {
    url = String(url || '').trim();
    if (!/^https?:\/\//i.test(url)) throw new Error('Only http/https links are supported');
    const scheduledAt = opts.scheduledAt && +opts.scheduledAt > Date.now() ? +opts.scheduledAt : null;
    const algo = ['sha256', 'sha1', 'md5'].includes(opts.checksumAlgo) ? opts.checksumAlgo : this.checksumAlgo;
    const expected = String(opts.checksumExpected || '').trim().toLowerCase();
    if (expected && !isValidChecksum(expected, algo)) throw new Error(`Expected checksum is not a valid ${algo} hex digest`);
    const item = {
      id: crypto.randomUUID(), source: 'http', url,
      filename: opts.filename ? sanitizeFilename(opts.filename) : '',
      dir: opts.dir || this.defaultDir, filepath: '', partPath: '', total: 0, downloaded: 0,
      status: scheduledAt ? 'scheduled' : 'queued', segments: [],
      connections: Math.max(1, Math.min(64, opts.connections || this.connections || 64)),
      category: opts.category || 'Other', categoryLocked: !!opts.category,
      priority: 'high', // every download is high priority, no exceptions
      scheduledAt, addedAt: Date.now(), completedAt: null, error: '', speed: 0, eta: null,
      supportsRange: false, etag: '', lastModified: '', retries: 0,
      referer: /^https?:\/\//i.test(opts.referer || '') ? opts.referer : '',
      checksum: expected ? { algo, expected, actual: '', status: 'pending', checkedAt: null } : null,
      reqs: new Set(), handle: null, lastBytes: 0, lastTick: Date.now(),
      pausedFlag: false, _running: false, _removed: false,
    };
    if (item.filename && !item.categoryLocked) item.category = categoryOf(item.filename, this.categoryRules);
    this.items.set(item.id, item);
    this._log('INFO', `Added download ${url}${scheduledAt ? ' (scheduled ' + new Date(scheduledAt).toISOString() + ')' : ''}`);
    this._emit(); this._pump();
    return this._public(item);
  }
  _activeCount() { return [...this.items.values()].filter(i => ACTIVE.includes(i.status)).length; }
  _promoteScheduled() {
    let changed = false;
    for (const i of this.items.values()) {
      if (i.status === 'scheduled' && i.scheduledAt && i.scheduledAt <= Date.now()) {
        i.status = 'queued'; i.scheduledAt = null; changed = true;
        this._log('INFO', `Scheduled download started: ${i.filename || i.url}`);
      }
    }
    if (changed) { this._emit(); this._pump(); }
  }
  _pump() {
    this._promoteScheduledSilent();
    const queued = [...this.items.values()].filter(i => i.status === 'queued' && !i._running).sort(queueOrder);
    for (const i of queued) {
      if (this._activeCount() >= this.maxConcurrent) break;
      i.pausedFlag = false;
      this._run(i).catch(() => {});
    }
  }
  _promoteScheduledSilent() {
    for (const i of this.items.values()) {
      if (i.status === 'scheduled' && i.scheduledAt && i.scheduledAt <= Date.now()) {
        i.status = 'queued'; i.scheduledAt = null;
      }
    }
  }
  _headers(item, extra = {}) {
    const h = { ...extra };
    if (item.referer) h.Referer = item.referer;
    if (this.userAgent) h['User-Agent'] = this.userAgent;
    return h;
  }
  async _probe(item) {
    let lastErr;
    for (let attempt = 0; attempt < 3; attempt++) {
      if (item.pausedFlag) return;
      try {
        const { res, finalUrl } = await requestFollow(item.url, this._headers(item, { Range: 'bytes=0-0' }));
        item.finalUrl = finalUrl;
        const prevTotal = item.total, prevEtag = item.etag;
        if (res.statusCode === 206) {
          item.supportsRange = true;
          const m = String(res.headers['content-range'] || '').match(/\/(\d+)\s*$/);
          if (m) item.total = parseInt(m[1], 10);
        } else if (res.statusCode === 200) {
          item.supportsRange = false;
          const enc = String(res.headers['content-encoding'] || '').toLowerCase();
          item._encoding = ['gzip', 'deflate', 'br'].includes(enc) ? enc : '';
          item.total = (!item._encoding && res.headers['content-length'])
            ? parseInt(res.headers['content-length'], 10) : 0;
        } else {
          res.resume();
          const e = new Error('Server replied HTTP ' + res.statusCode);
          e.fatal = res.statusCode >= 400 && res.statusCode < 500 && ![408, 429].includes(res.statusCode);
          throw e;
        }
        item.etag = res.headers.etag || '';
        item.lastModified = res.headers['last-modified'] || '';
        if (!item.filename) item.filename = filenameFromHeaders(res.headers, finalUrl);
        res.destroy();
        // Resume safety: if the remote file changed (size or ETag),
        // old segment offsets are meaningless — restart cleanly
        // instead of stitching two different files together.
        const hadProgress = item.segments.some(s => s.downloaded > 0);
        if (hadProgress && ((prevTotal && item.total && prevTotal !== item.total) ||
            (prevEtag && item.etag && prevEtag !== item.etag))) {
          this._log('WARN', `Remote file changed for ${item.filename}; restarting from scratch`);
          item.segments = []; item.downloaded = 0; item._restartPart = true;
        }
        return;
      } catch (e) {
        lastErr = e;
        if (e.fatal || item.pausedFlag) throw e;
        await new Promise(r => setTimeout(r, 500 * (attempt + 1)));
      }
    }
    throw lastErr;
  }
  _planSegments(item) {
    if (item.segments.length && item.total &&
        item.segments.reduce((a, s) => a + (s.end - s.start + 1), 0) === item.total) return;
    item.segments = []; item.downloaded = 0;
    if (!item.total || !item.supportsRange || item.total < 1024 * 1024) {
      item.segments = [{ start: 0, end: item.total ? item.total - 1 : 0, downloaded: 0 }]; return;
    }
    const n = Math.max(1, Math.min(item.connections, 64, Math.ceil(item.total / (256 * 1024))));
    const size = Math.ceil(item.total / n);
    for (let s = 0; s < item.total; s += size) {
      item.segments.push({ start: s, end: Math.min(item.total - 1, s + size - 1), downloaded: 0 });
    }
  }
  _sidecarPath(item) { return item.partPath ? item.partPath + '.json' : ''; }
  _writeSidecar(item) {
    if (!item.partPath) return;
    try {
      fs.writeFileSync(this._sidecarPath(item), JSON.stringify({
        url: item.url, filename: item.filename, total: item.total,
        etag: item.etag, lastModified: item.lastModified,
        segments: item.segments, savedAt: Date.now(),
      }));
    } catch {}
  }
  _checkDisk(item) {
    if (!item.total) return;
    try {
      if (typeof fs.statfsSync !== 'function') return;
      const st = fs.statfsSync(item.dir);
      const free = st.bavail * st.bsize;
      const need = Math.max(0, item.total - item.downloaded);
      if (free < need) throw new Error(`Not enough disk space: need ${formatBytes(need)}, only ${formatBytes(free)} free`);
    } catch (e) { if (/Not enough disk space/.test(e.message)) throw e; }
  }
  async _run(item) {
    if (item._running) return;
    item._running = true;
    try {
      item.status = 'probing'; item.error = ''; this._emit();
      const resumed = item.segments.length > 0 && !!item.filename;
      await this._probe(item);
      if (item.pausedFlag || item._removed) { item.status = 'paused'; return; }
      if (!item.categoryLocked) item.category = categoryOf(item.filename, this.categoryRules);
      fs.mkdirSync(item.dir, { recursive: true });
      if (!item.filepath) item.filepath = uniquePath(item.dir, item.filename);
      item.partPath = item.filepath + '.omardm.part';
      if (!resumed || !fs.existsSync(item.partPath) || item._restartPart) {
        item.segments = []; item.downloaded = 0;
        if (item._restartPart) { try { fs.unlinkSync(item.partPath); } catch {} item._restartPart = false; }
      } else {
        // Cross-check the sidecar: a part file from a different URL/size
        // must never be resumed into this download.
        try {
          const meta = JSON.parse(fs.readFileSync(this._sidecarPath(item), 'utf8'));
          if (meta.url !== item.url || (meta.total && item.total && meta.total !== item.total)) {
            item.segments = []; item.downloaded = 0;
            try { fs.unlinkSync(item.partPath); } catch {}
          }
        } catch { /* no sidecar (older version): segment state in downloads.json is used */ }
      }
      this._planSegments(item);
      item.downloaded = item.segments.reduce((a, s) => a + s.downloaded, 0);
      this._checkDisk(item);
      item.handle = await fs.promises.open(item.partPath, fs.existsSync(item.partPath) ? 'r+' : 'w+');
      if (item.total) await item.handle.truncate(item.total);
      this._writeSidecar(item);
      item.status = 'downloading'; item.lastBytes = item.downloaded; item.lastTick = Date.now(); this._emit();
      await Promise.all(item.segments.map(seg => this._segment(item, seg)));
      if (item._removed) return;
      if (item.pausedFlag) { item.status = 'paused'; this._writeSidecar(item); return; }
      const done = item.segments.every(s => !item.total || s.downloaded >= (s.end - s.start + 1));
      if (!done) throw new Error('Download ended before all segments finished');
      await item.handle.close(); item.handle = null;
      if (item.total) {
        const st = fs.statSync(item.partPath);
        if (st.size !== item.total) throw new Error(`Size mismatch: ${st.size} of ${item.total}`);
      }
      if (fs.existsSync(item.filepath)) item.filepath = uniquePath(item.dir, item.filename);
      fs.renameSync(item.partPath, item.filepath);
      try { fs.unlinkSync(this._sidecarPath(item)); } catch {}
      item.downloaded = item.total || item.downloaded;
      item.completedAt = Date.now();
      const wantChecksum = (item.checksum && item.checksum.expected) || this.autoChecksum;
      if (wantChecksum) {
        item.status = 'verifying'; this._emit();
        const algo = (item.checksum && item.checksum.algo) || this.checksumAlgo;
        const expected = (item.checksum && item.checksum.expected) || '';
        item.checksum = await verifyFile(item.filepath, algo, expected);
        if (item.checksum.status === 'mismatch') {
          item.status = 'error';
          item.error = `Checksum mismatch (${algo}): expected ${expected}, got ${item.checksum.actual}`;
          this._log('ERROR', `${item.filename}: ${item.error}`);
          this.emit('failed', this._public(item));
          return;
        }
      }
      item.status = 'completed';
      this._log('INFO', `Completed ${item.filename} (${formatBytes(item.downloaded)})`);
      this.emit('completed', this._public(item));
    } catch (err) {
      if (item._removed) return;
      if (item.pausedFlag) { item.status = 'paused'; this._writeSidecar(item); }
      else {
        item.status = 'error'; item.error = String((err && err.message) || err);
        this._writeSidecar(item);
        this._log('ERROR', `${item.filename || item.url}: ${item.error}`);
        this.emit('failed', this._public(item));
      }
    } finally {
      if (item.handle) { try { await item.handle.close(); } catch {} item.handle = null; }
      item._running = false;
      item.speed = 0; item.eta = null;
      if (item._removed) {
        if (item._deleteFileOnRemove) {
          for (const p of [item.filepath, item.partPath, this._sidecarPath(item)]) {
            if (p) try { fs.unlinkSync(p); } catch {}
          }
        }
      } else if (item._resumeWhenDone && item.status === 'paused') {
        item._resumeWhenDone = false;
        item.status = item.scheduledAt && item.scheduledAt > Date.now() ? 'scheduled' : 'queued';
      }
      this._emit(); this._pump();
    }
  }
  _effectiveLimitKBs(item) {
    let limit = this.speedLimitKBs > 0 ? this.speedLimitKBs : Infinity;
    if (this.globalSpeedLimitKBs > 0) {
      const active = Math.max(1, [...this.items.values()].filter(i => i.status === 'downloading').length);
      limit = Math.min(limit, this.globalSpeedLimitKBs / active);
    }
    return limit;
  }
  async _segment(item, seg) {
    let attempt = 0;
    while (!item.pausedFlag && !item._removed) {
      const segLen = item.total ? (seg.end - seg.start + 1) : Infinity;
      if (seg.downloaded >= segLen) return;
      try {
        const start = seg.start + seg.downloaded;
        const headers = {};
        if (item.supportsRange && item.total) headers.Range = `bytes=${start}-${seg.end}`;
        else if (seg.downloaded > 0) headers.Range = `bytes=${start}-`;
        const { res, req } = await requestFollow(item.finalUrl || item.url, this._headers(item, headers));
        item.reqs.add(req);
        try {
          if (![200, 206].includes(res.statusCode)) {
            res.resume();
            const e = new Error('HTTP ' + res.statusCode);
            e.fatal = res.statusCode >= 400 && res.statusCode < 500 && ![408, 429].includes(res.statusCode);
            if (res.statusCode === 429) e.retryAfter = Math.min(60, parseInt(res.headers['retry-after'], 10) || 5);
            throw e;
          }
          let pos = start;
          if (headers.Range && res.statusCode === 200 && seg.downloaded > 0) {
            if (item.supportsRange && item.total) { res.resume(); throw new Error('Server ignored resume request'); }
            // No-range server: restart this file from byte 0 with the
            // body already arriving, instead of failing forever.
            item.downloaded -= seg.downloaded; seg.downloaded = 0; pos = seg.start;
            if (item.handle) await item.handle.truncate(0);
          }
          let stream = res;
          if (item._encoding && res.statusCode === 200) {
            stream = res.pipe(item._encoding === 'br' ? zlib.createBrotliDecompress()
              : item._encoding === 'deflate' ? zlib.createInflate() : zlib.createGunzip());
          }
          for await (const chunk of stream) {
            if (item.pausedFlag || item._removed) { req.destroy(); break; }
            let buf = chunk;
            if (item.total) {
              const remain = seg.end - pos + 1;
              if (remain <= 0) break;
              if (buf.length > remain) buf = buf.subarray(0, remain);
            }
            await item.handle.write(buf, 0, buf.length, pos);
            pos += buf.length; seg.downloaded += buf.length; item.downloaded += buf.length;
            const limit = this._effectiveLimitKBs(item);
            if (isFinite(limit) && limit > 0) {
              const perConn = (limit * 1024) / Math.max(1, item.segments.length);
              await new Promise(r => setTimeout(r, Math.min(1000, (buf.length / perConn) * 1000)));
            }
          }
        } finally { item.reqs.delete(req); }
        if (item.pausedFlag || item._removed) return;
        if (!item.total) { item.total = item.downloaded; seg.end = item.total - 1; return; }
        if (seg.downloaded >= segLen) return;
        throw new Error('Connection closed early');
      } catch (err) {
        if (item.pausedFlag || item._removed) return;
        attempt++; item.retries = attempt;
        if (err.fatal || attempt > this.maxRetries) throw err;
        const wait = err.retryAfter ? err.retryAfter * 1000 : Math.min(10000, 600 * attempt);
        await new Promise(r => setTimeout(r, wait));
      }
    }
  }
  pause(id) {
    const i = this.items.get(id); if (!i) return;
    i.pausedFlag = true; i._resumeWhenDone = false;
    for (const r of i.reqs) try { r.destroy(); } catch {}
    if (['downloading','probing','queued','scheduled'].includes(i.status)) i.status = 'paused'; // verifying is short; let it finish
    this._emit(); this._pump();
  }
  resume(id) {
    const i = this.items.get(id); if (!i || i.status === 'completed' || i.status === 'verifying') return;
    i.error = '';
    if (i._running) { i._resumeWhenDone = true; this._emit(); return; } // never run twice on one file
    i.status = i.scheduledAt && i.scheduledAt > Date.now() ? 'scheduled' : 'queued';
    this._emit(); this._pump();
  }
  setPriority(id, priority) {
    const i = this.items.get(id);
    if (!i) return;
    i.priority = 'high'; // locked: every download stays high priority
    this._emit(); this._pump();
  }
  schedule(id, ts) {
    const i = this.items.get(id); if (!i || i.status === 'completed') return;
    if (ts && +ts > Date.now()) {
      if (ACTIVE.includes(i.status)) this.pause(id);
      i.scheduledAt = +ts; i.status = 'scheduled';
    } else {
      i.scheduledAt = null;
      if (i.status === 'scheduled') i.status = 'queued';
    }
    this._emit(); this._pump();
  }
  async verifyChecksum(id, algo, expected) {
    const i = this.items.get(id);
    if (!i || !i.filepath || !fs.existsSync(i.filepath)) throw new Error('Downloaded file not found on disk');
    const useAlgo = ['sha256', 'sha1', 'md5'].includes(algo) ? algo
      : (i.checksum && i.checksum.algo) || this.checksumAlgo;
    const exp = expected != null ? String(expected).trim().toLowerCase()
      : (i.checksum && i.checksum.expected) || '';
    if (exp && !isValidChecksum(exp, useAlgo)) throw new Error(`Not a valid ${useAlgo} hex digest`);
    const prev = i.status;
    i.status = 'verifying'; this._emit();
    try {
      i.checksum = await verifyFile(i.filepath, useAlgo, exp);
      i.status = i.checksum.status === 'mismatch' ? 'error' : 'completed';
      i.error = i.checksum.status === 'mismatch' ? `Checksum mismatch (${useAlgo})` : '';
    } catch (e) { i.status = prev; throw e; }
    this._emit();
    return this._public(i);
  }
  pauseAll() { for (const i of this.items.values()) if (['downloading','probing','queued'].includes(i.status)) this.pause(i.id); }
  resumeAll() { for (const i of this.items.values()) if (['paused', 'error'].includes(i.status)) this.resume(i.id); }
  remove(id, deleteFile = false) {
    const i = this.items.get(id); if (!i) return;
    i._removed = true; i._deleteFileOnRemove = !!deleteFile;
    this.items.delete(id);
    if (i._running) {
      // Let _run unwind (close handle) before unlinking — deleting a
      // file mid-write / renaming after delete was a v1 race.
      i.pausedFlag = true;
      for (const r of i.reqs) try { r.destroy(); } catch {}
    } else if (deleteFile) {
      for (const p of [i.filepath, i.partPath, this._sidecarPath(i)]) if (p) try { fs.unlinkSync(p); } catch {}
    }
    this._emit(); this._pump();
  }
  clearCompleted() { for (const i of [...this.items.values()]) if (i.status === 'completed') this.items.delete(i.id); this._emit(); }
  clearByStatus(status) { for (const i of [...this.items.values()]) if (i.status === status) this.remove(i.id, false); this._emit(); }
}
module.exports = { DownloadManager, categoryOf, sanitizeFilename, filenameFromHeaders, formatBytes, uniquePath, CATEGORIES };
