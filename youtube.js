'use strict';
// OmarDM YouTube engine — wraps the bundled yt-dlp.exe.
// NOTE: YouTube's Terms of Service do not allow downloading videos except
// where YouTube provides a download feature, or for your own / licensed /
// Creative-Commons content. OmarDM is a general tool; use it only for
// content you have the right to download.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnTool } = require('./spawn-tool');
const { EventEmitter } = require('events');
const { sanitizeFilename } = require('./core');
const { queueOrder, isValidChecksum } = require('./core');
const { verifyFile } = require('./checksum');
const reencode = require('./reencode');

// Direct-file extensions handled by the multi-thread engine.
// Everything else (watch pages, embeds, streaming manifests,
// extension-less URLs) goes to yt-dlp's 1000+ extractors incl.
// the generic extractor, so any website's video/audio works.
const DIRECT_EXTS = new Set(('zip rar 7z tar gz bz2 xz zst iso img dmg exe msi apk deb rpm '+
 'pdf epub mobi doc docx xls xlsx ppt pptx txt csv json xml '+
 'jpg jpeg png gif webp bmp svg ico avif tiff '+
 'mp4 mkv webm mov avi flv wmv m4v 3gp mpg mpeg ts m2ts vob '+
 'mp3 m4a flac wav ogg opus aac wma aiff srt vtt ass').split(' '));
const STREAM_EXTS = new Set(['m3u8','mpd','f4m','ism','isml']);
function extOf(url){try{const p=new URL(String(url||'').trim()).pathname;
 const m=/\.([a-z0-9]{2,5})$/i.exec(p);return m?m[1].toLowerCase():''}catch{return ''}}
function isDirectFileUrl(url){return DIRECT_EXTS.has(extOf(url))}
function isStreamUrl(url){return STREAM_EXTS.has(extOf(url))}
// True when yt-dlp should handle it: YouTube, HLS/DASH manifests,
// and any page URL that is not a direct file (generic extractor
// finds the embedded media on arbitrary sites).
function isMediaPageUrl(url){
  if(!/^https?:\/\//i.test(String(url||'').trim()))return false;
  if(isYouTubeUrl(url)||isStreamUrl(url))return true;
  return !isDirectFileUrl(url);
}
function isYouTubeUrl(url) {
  try {
    const u = new URL(String(url || '').trim());
    const h = u.hostname.replace(/^www\.|^m\.|^music\./, '');
    if (h === 'youtu.be') return u.pathname.length > 1;
    if (h === 'youtube.com' || h === 'youtube-nocookie.com') {
      return u.pathname === '/watch' || /^\/(shorts|live|embed|v)\//.test(u.pathname);
    }
    return false;
  } catch { return false; }
}

// Resolution label: 4320p = 8K, 6480p = 12K, 8640p = 16K, etc.
// Whatever resolution the video actually has must appear in the list.
function kLabel(p) {
  if (p >= 8640) return '16K';
  if (p >= 6480) return '12K';
  if (p >= 4320) return '8K';
  if (p >= 2880) return '5K';
  if (p >= 2160) return '4K';
  if (p >= 1440) return '2K';
  return '';
}
// Some formats carry no width/height fields, only a resolution string
// ("7680x4320") or a format_note ("4320p"). Read those too, otherwise
// the biggest resolutions silently vanish from the menu.
function dimsOf(f) {
  let w = +f.width || 0, h = +f.height || 0;
  if (!w || !h) {
    const m = /(\d{3,5})\s*x\s*(\d{3,5})/.exec(String(f.resolution || ''));
    if (m) { w = w || +m[1]; h = h || +m[2]; }
  }
  if (!h) {
    const m = /(\d{3,5})p/.exec(String(f.format_note || ''));
    if (m) h = +m[1];
  }
  return { w, h };
}

// ---- Omar's PC profile (v2.5.0): Ryzen 5 PRO 4650G + RX 5500 8GB ----
// Neither GPU hardware-decodes 8K (both top out at 4K H.264/H.265/VP9,
// and neither has AV1 hardware decode), so an 8K file always plays by
// CPU software decode on this PC. The lightest 8K file is therefore:
// 8K resolution kept, fps <= 30, H.264 first then H.265 (cheapest to
// decode), then VP9, then AV1; inside that tier the highest bitrate,
// so per-frame quality stays as close to the source as possible.
// v2.6.0: if a site offers only 8K60 AV1/VP9 (YouTube), OmarDM
// downloads that 8K source and RE-ENCODES it with bundled ffmpeg
// to same-8K <=30fps H.264 (H.265 Main10 for 10-bit/HDR), CRF
// quality near source, then replaces the source after verifying
// the output. See reencode.js.
const PC_PROFILE = {
  name: 'Ryzen 5 PRO 4650G + RX 5500',
  hwDecodeMaxShortSide: 2160, // 4K hardware decode ceiling, no 8K
  targetShortSide: 4320,      // 8K
  maxPlayableFps: 30,
};
function codecOf(vcodec) {
  const v = String(vcodec || '').toLowerCase();
  if (/^(avc1|avc|h264|h\.264|x264)/.test(v)) return { key: 'h264', label: 'H.264', rank: 0 };
  if (/^(hev1|hvc1|hevc|h265|h\.265|x265)/.test(v)) return { key: 'h265', label: 'H.265', rank: 1 };
  if (/^(vp09|vp9)/.test(v)) return { key: 'vp9', label: 'VP9', rank: 2 };
  if (/^(av01|av1)/.test(v)) return { key: 'av1', label: 'AV1', rank: 3 };
  return { key: v && v !== 'none' ? v : 'unknown', label: v && v !== 'none' ? v.toUpperCase() : '', rank: 4 };
}
function shortSideOf(r) {
  return r.width && r.height ? Math.min(r.width, r.height) : (r.height || r.width || 0);
}
// fps preference: highest fps that is still <=30 (30 > 25 > 24, motion
// closest to the source), then unknown fps, then lowest fps above 30
// (48 beats 60). Lower score = preferred.
function fpsScore(fps) {
  const f = +fps || 0;
  if (f > 0 && f <= PC_PROFILE.maxPlayableFps) return 100 - f;
  if (!f) return 200;
  return 300 + f;
}
function fpsTier(fps) {
  const f = +fps || 0;
  if (f > 0 && f <= PC_PROFILE.maxPlayableFps) return 0;
  if (!f) return 1;
  return 2;
}
function isPcPlayable(r) {
  return !!r && shortSideOf(r) >= PC_PROFILE.targetShortSide &&
    (+r.fps || 0) > 0 && (+r.fps || 0) <= PC_PROFILE.maxPlayableFps &&
    (r.codecKey === 'h264' || r.codecKey === 'h265');
}
// Pick the most PC-playable 8K-class stream from all video candidates.
// 8K bucket beats 12K/16K (that is the resolution Omar asked to keep),
// then fps, then codec, then highest bitrate/size (quality near).
function pickPc8k(candidates) {
  const pool = (candidates || []).filter(r => shortSideOf(r) >= PC_PROFILE.targetShortSide);
  if (!pool.length) return null;
  // 4320-6479 = 8K class, 6480-8639 = 12K, 8640+ = 16K
  const bucket = r => Math.floor((shortSideOf(r) - PC_PROFILE.targetShortSide) / 2160);
  // No playable tier: this file will be re-encoded (v2.6.0), so
  // pick the highest-bitrate 8K source for quality, not the
  // lightest codec. 8K bucket still beats 12K/16K.
  if (!pool.some(isPcPlayable)) {
    return [...pool].sort((a, b) =>
      bucket(a) - bucket(b) ||
      (b.tbr || 0) - (a.tbr || 0) ||
      (b.size || 0) - (a.size || 0) ||
      fpsScore(a.fps) - fpsScore(b.fps))[0];
  }
  // Tier before exact fps: 8K24 H.264 is lighter on this CPU than
  // 8K30 AV1, so codec outranks 24-vs-30 inside the <=30 tier.
  return [...pool].sort((a, b) =>
    bucket(a) - bucket(b) ||
    fpsTier(a.fps) - fpsTier(b.fps) ||
    (a.codecRank ?? 4) - (b.codecRank ?? 4) ||
    fpsScore(a.fps) - fpsScore(b.fps) ||
    (b.tbr || 0) - (a.tbr || 0) ||
    (b.size || 0) - (a.size || 0) ||
    (b.width * b.height) - (a.width * a.height))[0];
}
// Highest-bitrate 8K-class stream = the true original.
function pickOriginal8k(candidates) {
  const pool = (candidates || []).filter(r => shortSideOf(r) >= PC_PROFILE.targetShortSide &&
    shortSideOf(r) < PC_PROFILE.targetShortSide + 2160);
  if (!pool.length) return null;
  return [...pool].sort((a,b)=>(b.tbr||0)-(a.tbr||0)||(b.size||0)-(a.size||0))[0];
}
function pcNoteFor(r) {
  if (!r) return '';
  const base = `RX 5500 / 4650G has no 8K hardware decode; 8K plays by CPU decode. `;
  if (isPcPlayable(r))
    return base + `${Math.round(r.fps)}fps ${r.codecLabel} is the lightest 8K option for this PC (same 8K resolution, highest bitrate in that tier).`;
  const tf = reencode.targetFps(r.fps);
  return base + `OmarDM downloads this 8K source, then re-encodes it to 8K ${Math.round(tf)}fps H.265 (CPU libx265; RX 5500 GPU HEVC max 4K) targeting size at or below the original, and replaces the source after verifying the result. Or pick 8K Original to keep the source untouched. Re-encoding 8K on CPU takes time; progress shows in OmarDM.`;
}
// yt-dlp selector chain for "8K, PC-playable first" when no exact
// format_id is known (and as the fallback if an exact id goes stale).
// Bounds keep it in the 8K class: both sides >=4320 and <=7680 covers
// 7680x4320 and portrait 4320x7680, excludes 12K/16K. fps<=?30 also
// admits formats whose fps yt-dlp does not report.
function pc8kSelector() {
  const bounds = '[width>=4320][height>=4320][width<=7680][height<=7680]';
  const codecs = ['[vcodec^=avc1]', '[vcodec=h264]', '[vcodec^=hev1]', '[vcodec^=hvc1]',
    '[vcodec=hevc]', '[vcodec=h265]', '[vcodec^=vp09]', '[vcodec^=vp9]', '[vcodec^=av01]'];
  const tiers = [];
  for (const fps of ['[fps<=?30]', ''])
    for (const c of codecs) tiers.push(`bv*${bounds}${fps}${c}+ba`);
  tiers.push(`bv*${bounds}[fps<=?30]+ba`, `bv*${bounds}+ba`);
  return tiers.join('/');
}

// Turn yt-dlp -J output into the quality menu for the toolbar.
// v1.3.0: EVERY distinct resolution yt-dlp reports is listed —
// 144p up to 8K / 12K / 16K, whatever exists — grouped by exact
// width x height (portrait Shorts included), keeping the best
// stream (size, then fps, then bitrate) per resolution. Each entry
// carries its exact yt-dlp format_id so picking 4320p downloads
// that exact stream, not a height<= guess.
function parseFormats(info) {
  const formats = (info && info.formats) || [];
  const byRes = new Map();
  const allVideo = []; // every stream, for the PC 8K pick (v2.5.0)
  let bestAudio = null;
  for (const f of formats) {
    const size = f.filesize || f.filesize_approx || 0;
    const hasVideo = f.vcodec ? f.vcodec !== 'none' : !!(f.height || f.width || /^(mp4|webm|mkv|mov|ts)$/i.test(f.ext||''));
    const hasAudio = f.acodec ? f.acodec !== 'none' : /^(m4a|mp3|opus|ogg|aac|flac|wav)$/i.test(f.ext||'');
    if (hasVideo) {
      const { w, h } = dimsOf(f);
      if (!h && !w) continue;
      // Storyboards / thumbnails are not video.
      if (f.ext === 'mhtml' || /storyboard/i.test(String(f.format_note || ''))) continue;
      const key = w + 'x' + h;
      const codec = codecOf(f.vcodec);
      const cand = {
        width: w, height: h, size, fps: +f.fps || 0, tbr: +f.tbr || f.vbr || 0,
        formatId: String(f.format_id || ''), hasAudio: !!hasAudio,
        vcodec: String(f.vcodec || ''), codecKey: codec.key, dynamicRange: String(f.dynamic_range || ''),
        codecLabel: codec.label, codecRank: codec.rank, ext: String(f.ext || ''),
      };
      allVideo.push(cand);
      const cur = byRes.get(key);
      if (!cur || cand.size > cur.size ||
          (cand.size === cur.size && (cand.fps > cur.fps ||
           (cand.fps === cur.fps && cand.tbr > cur.tbr)))) byRes.set(key, cand);
    } else if (hasAudio) {
      if (!bestAudio || (f.abr || 0) > (bestAudio.abr || 0)) bestAudio = { size, abr: f.abr || 0 };
    }
  }
  const audioSize = bestAudio ? bestAudio.size : 0;
  // Sort by pixel count (falls back to height), biggest first.
  const res = [...byRes.values()].sort((a, b) =>
    ((b.width * b.height) || b.height) - ((a.width * a.height) || a.height) ||
    b.height - a.height || b.fps - a.fps);
  const entry = r => {
    // "p" is the short side for portrait, height for landscape.
    const p = r.width && r.height ? Math.min(r.width, r.height) : (r.height || r.width);
    const k = kLabel(p);
    // From 4K up, fps + codec decide whether Omar's PC can play it,
    // so the label always shows them there; below 4K keep it short.
    const detail = p >= 2160
      ? (r.fps ? ' ' + Math.round(r.fps) + 'fps' : '') + (r.codecLabel ? ' ' + r.codecLabel : '')
      : (r.fps > 30 ? ' ' + Math.round(r.fps) + 'fps' : '');
    return {
      // f<format_id> = exact stream; trailing p = progressive
      // (already has audio, no merge needed). No format_id -> h<height>.
      id: r.formatId ? 'f' + r.formatId + (r.hasAudio ? 'p' : '') : 'h' + r.height,
      height: r.height, width: r.width, fps: r.fps,
      codec: r.codecKey, codecLabel: r.codecLabel,
      label: p + 'p' + (k ? ' (' + k + ')' : '') + detail,
      // Video-only streams merge with best audio: show combined size.
      size: r.size ? r.size + (r.hasAudio ? 0 : audioSize) : 0,
    };
  };
  // v2.5.0: 8K present -> PC-playable 8K pick goes first, and
  // "Best quality" follows it (see formatSelector), so the default
  // download is the 8K file this PC can actually play. The plain
  // per-resolution entries below still offer 12K/16K/8K60 untouched.
  const pc = pickPc8k(allVideo);
  const qualities = [];
  let pcEntry = null;
  if (pc) {
    const p = shortSideOf(pc);
    const playable = isPcPlayable(pc);
    const tf = reencode.targetFps(pc.fps);
    const outCodec = /hdr/i.test(pc.dynamicRange || '') ? 'H.265' : 'H.264';
    pcEntry = {
      ...entry(pc),
      id: 'pc8k' + (pc.formatId ? '-f' + pc.formatId + (pc.hasAudio ? 'p' : '') : ''),
      label: p + 'p (' + kLabel(p) + ') ' + (playable ? 'PC Playable' : 'Re-encode (PC playable) H.265') +
        (pc.fps ? ' · ' + Math.round(pc.fps) + 'fps' : '') +
        (pc.codecLabel ? ' ' + pc.codecLabel : '') +
        (playable ? '' : ' → ' + Math.round(tf) + 'fps H.265'),
      pcPlayable: playable, reencode: !playable, note: pcNoteFor(pc),
    };
    qualities.push(pcEntry);
    // v2.8.3: 8K Original always offered alongside re-encode:
    // source file as-is, no transcode, even if not PC-playable.
    const orig = pickOriginal8k(allVideo) || pc;
    qualities.push({
      ...entry(orig),
      id: 'orig8k' + (orig.formatId ? '-f' + orig.formatId + (orig.hasAudio ? 'p' : '') : ''),
      label: shortSideOf(orig) + 'p (' + kLabel(shortSideOf(orig)) + ') Original — source as-is, no re-encode' +
        (orig.fps ? ' · ' + Math.round(orig.fps) + 'fps' : '') +
        (orig.codecLabel ? ' ' + orig.codecLabel : ''),
      pcPlayable: isPcPlayable(orig), reencode: false, original: true,
      note: 'Original 8K source file downloaded untouched. May not play smoothly on this PC (no 8K hardware decode); choose Re-encode for PC playback. If Settings → Black bar crop (auto) is on, bars are cropped after download, which re-encodes H.265 (no bars = untouched).',
    });
  }
  qualities.push({
    id: 'best',
    label: pc ? 'Best quality (8K PC ' + (pcEntry.pcPlayable ? 'Playable' : 'Reencode') + ')' : 'Best quality',
    size: pc ? pcEntry.size : (res.length ? entry(res[0]).size : 0),
    ...(pc ? { width: pc.width, height: pc.height, fps: pc.fps, codec: pc.codecKey, codecLabel: pc.codecLabel, pcPlayable: pcEntry.pcPlayable, reencode: pcEntry.reencode, note: pcEntry.note } : {}),
  });
  for (const r of res) {
    // The PC entry already is this exact stream; don't list it twice.
    if (pc && pc.formatId && r.formatId === pc.formatId) continue;
    qualities.push(entry(r));
  }
  qualities.push({ id: 'audio', label: 'Audio only (M4A)', size: audioSize });
  return {
    title: (info && info.title) || (info && info.id) || 'Media',
    extractor: (info && info.extractor_key) || (info && info.extractor) || '',
    duration: (info && info.duration) || 0,
    thumbnail: (info && info.thumbnail) || '',
    pc8k: pcEntry, pcProfile: PC_PROFILE.name,
    qualities,
  };
}

// Canonical cache key: watch / youtu.be / shorts / live of the same
// video share one cache entry, so prefetch always hits.
function videoIdOf(url) {
  try {
    const u = new URL(String(url || '').trim());
    const h = u.hostname.replace(/^www\.|^m\.|^music\./, '');
    if (h === 'youtu.be') return u.pathname.slice(1).split('/')[0] || '';
    if (u.pathname === '/watch') return u.searchParams.get('v') || '';
    const m = /^\/(shorts|live|embed|v)\/([\w-]+)/.exec(u.pathname);
    return m ? m[2] : '';
  } catch { return ''; }
}

// yt-dlp format selector for a quality id.
// v1.2.1 fix: many YouTube videos have NO progressive (single-file)
// format at all (only video-only + audio-only DASH streams, e.g.
// youtu.be/EwCcSBDi3Vk). The old no-ffmpeg selector 'b[ext=mp4]/b'
// then failed with "Requested format is not available". ffmpeg is now
// bundled, and the selector ALWAYS tries merged streams first with
// long-format fallbacks, whatever ffmpeg detection says.
function formatSelector(quality, hasFfmpeg) {
  if (quality === 'audio') return 'ba[ext=m4a]/bestaudio[ext=m4a]/ba/bestaudio/best';
  // v2.5.0 PC 8K pick: exact stream first when known, then the
  // PC-playable 8K selector chain, then the broad fallback.
  const pc = /^(?:pc8k|orig8k|reenc8k)(?:-f([\w.-]+?)(p)?)?$/.exec(quality || '');
  if (pc) {
    const exact = pc[1] ? (pc[2] ? `${pc[1]}/` : `${pc[1]}+ba/${pc[1]}/`) : '';
    return exact + pc8kSelector() + '/bv*+ba/bestvideo+bestaudio/best/b';
  }
  // Exact stream picked from the format list (8K/12K/16K included):
  // f<id> merges with best audio, f<id>p is progressive (own audio).
  // Broad fallbacks after it, so a stale format_id never hard-fails.
  const fm = /^f([\w.-]+?)(p)?$/.exec(quality || '');
  if (fm) {
    return fm[2]
      ? `${fm[1]}/bv*+ba/bestvideo+bestaudio/best/b`
      : `${fm[1]}+ba/${fm[1]}/bv*+ba/bestvideo+bestaudio/best/b`;
  }
  const m = /^h(\d+)$/.exec(quality || '');
  if (m) {
    const n = m[1];
    return `bv*[height<=${n}]+ba/bestvideo[height<=${n}]+bestaudio/` +
      `b[height<=${n}]/best[height<=${n}]/bv*+ba/bestvideo+bestaudio/best`;
  }
  // "Best quality" (v2.5.0): if the video has 8K, best = the PC-
  // playable 8K tier (<=30fps, H.264/H.265 first), not 12K/16K/8K60
  // this PC cannot play. No 8K -> every 8K tier fails and the old
  // bv*+ba behaviour is unchanged, so <=4K videos are unaffected.
  return pc8kSelector() + '/bv*+ba/bestvideo+bestaudio/best/b';
}
// Last-resort selector if yt-dlp still says format not available.
const FALLBACK_SELECTOR = 'bestvideo+bestaudio/best/bv*+ba/b';

const PROGRESS_TEMPLATE =
  'download:OMARDM|%(progress.downloaded_bytes)s|%(progress.total_bytes)s|' +
  '%(progress.total_bytes_estimate)s|%(progress.speed)s|%(progress.eta)s';

function parseProgressLine(line) {
  const m = /^OMARDM\|([^|]*)\|([^|]*)\|([^|]*)\|([^|]*)\|([^|]*)$/.exec(String(line).trim());
  if (!m) return null;
  const num = v => { const n = parseFloat(v); return isFinite(n) ? n : 0; };
  return {
    downloaded: num(m[1]),
    total: num(m[2]) || num(m[3]),
    speed: num(m[4]),
    eta: m[5] === 'NA' ? null : num(m[5]),
  };
}

function friendlyError(text) {
  const t = String(text || '');
  if (/private video/i.test(t)) return 'This video is private';
  if (/sign in to confirm your age|age.restricted/i.test(t)) return 'Age-restricted video — yt-dlp cannot fetch it without sign-in cookies';
  if (/video unavailable|has been removed|no longer available/i.test(t)) return 'Video unavailable or removed';
  if (/live event will begin|premieres in/i.test(t)) return 'Live stream has not started yet';
  if (/HTTP Error 403/i.test(t)) return 'Site refused the download (403) — try again, update yt-dlp, or set browser cookies in Settings';
  if (/unsupported url/i.test(t)) return 'No downloadable media found on this page';
  if (/no video formats|no formats found/i.test(t)) return 'No downloadable media formats found on this page';
  if (/login|sign in|cookies/i.test(t) && /required|needed|use --cookies/i.test(t)) return 'This site needs login — set “Browser cookies” in OmarDM Settings';
  if (/drm/i.test(t)) return 'This media is DRM-protected and cannot be downloaded';
  if (/geo|not available in your country|region/i.test(t)) return 'Not available in your region';
  const line = t.split('\n').filter(l => /ERROR/i.test(l)).pop();
  return (line || 'yt-dlp failed').replace(/^ERROR:\s*/i, '').slice(0, 220);
}

class YoutubeManager extends EventEmitter {
  constructor(opts = {}) {
    super();
    this.items = new Map();
    this.ytdlpPath = opts.ytdlpPath || 'yt-dlp';
    this.ffmpegPath = opts.ffmpegPath || ''; // '' = not found on this PC
    this.defaultDir = opts.defaultDir || process.cwd();
    this._infoCache = new Map();   // videoId -> {at, data}
    this._infoInflight = new Map(); // videoId -> Promise (dedupe)
    this._lastProgressEmit = 0;
    this.maxConcurrent = Math.max(1, Math.min(5, opts.maxConcurrent || 2));
    this.speedLimitKBs = 0; // unlimited, always
    this.autoChecksum = opts.autoChecksum !== false;
    this.checksumAlgo = opts.checksumAlgo || 'sha256';
    this.onLog = typeof opts.onLog === 'function' ? opts.onLog : () => {};
    this.cookiesBrowser = opts.cookiesBrowser || '';
    this.blackBarCrop = opts.blackBarCrop !== false; // v2.8.5 Settings toggle, default ON
    this._schedTick = setInterval(() => this._promoteScheduled(), 10000);
    if (this._schedTick.unref) this._schedTick.unref();
  }
  setDefaultDir(d) { if (d) this.defaultDir = d; }
  setSettings(s = {}) {
    if (s.maxConcurrent) this.maxConcurrent = Math.max(1, Math.min(5, s.maxConcurrent));
    this.speedLimitKBs = 0; // unlimited, always
    if (s.autoChecksum !== undefined) this.autoChecksum = !!s.autoChecksum;
    if (s.checksumAlgo) this.checksumAlgo = s.checksumAlgo;
    if (s.cookiesBrowser !== undefined) this.cookiesBrowser = s.cookiesBrowser;
    if (s.blackBarCrop !== undefined) this.blackBarCrop = !!s.blackBarCrop;
    this._pump();
  }
  _log(level, msg) { try { this.onLog(level, msg); } catch {} }
  _activeCount() { return [...this.items.values()].filter(i => ['downloading', 'verifying', 'reencoding'].includes(i.status)).length; }
  _promoteScheduled() {
    let changed = false;
    for (const i of this.items.values()) {
      if (i.status === 'scheduled' && i.scheduledAt && i.scheduledAt <= Date.now()) {
        i.status = 'queued'; i.scheduledAt = null; changed = true;
      }
    }
    if (changed) { this._emit(); this._pump(); }
  }
  _pump() {
    const queued = [...this.items.values()]
      .filter(i => i.status === 'queued' && !i.child && !i._removed).sort(queueOrder);
    for (const i of queued) {
      if (this._activeCount() >= this.maxConcurrent) break;
      if (i.reencodePending && i.sourcePath && fs.existsSync(i.sourcePath) && this.ffmpegPath) this._reencode(i);
      else this._run(i);
    }
  }
  list() { return [...this.items.values()].map(i => this._public(i)); }
  _public(i) { const { child, stderrTail, _removed, _deleteFileOnRemove, _crop, _needs8k, _cropOnly, ...rest } = i; return { ...rest, segments: [], checksum: i.checksum ? { ...i.checksum } : null }; }
  serialize() { return this.list().map(i => ({ ...i, speed: 0, eta: null })); }
  restore(arr = []) {
    for (const raw of arr) {
      const item = { ...raw, child: null, stderrTail: '', speed: 0, eta: null, _removed: false,
        priority: 'high', scheduledAt: raw.scheduledAt || null, checksum: raw.checksum || null };
      if (['downloading', 'queued', 'probing', 'verifying', 'reencoding'].includes(item.status)) item.status = 'paused';
      if (item.status === 'scheduled' && (!item.scheduledAt || item.scheduledAt <= Date.now())) item.status = 'paused';
      this.items.set(item.id, item);
    }
    this._emit();
  }
  _emit() { this._lastProgressEmit = Date.now(); this.emit('update', this.list()); }
  // Progress lines arrive many times a second; forwarding every one
  // to the window is what made the app screen flicker. Coalesce to
  // ~5 updates/sec — the bar still moves smoothly, rows stay stable.
  _emitProgress() {
    const now = Date.now();
    if (now - this._lastProgressEmit >= 200) { this._emit(); return; }
    if (!this._progressTimer) {
      this._progressTimer = setTimeout(() => { this._progressTimer = null; this._emit(); }, 200);
      if (this._progressTimer.unref) this._progressTimer.unref();
    }
  }

  // Video info, instant-first (v1.3.0):
  // - cache keyed by video id (watch/youtu.be/shorts share it)
  // - fresh cache (<30 min) returns immediately; if older than
  //   5 min a background refresh runs for next time (stale-while-
  //   revalidate), the caller never waits for it
  // - concurrent requests for the same video share ONE yt-dlp run
  //   (extension prefetch + click = one process, not two)
  // - fast flags: no user config, short socket timeout, few retries
  //   so a slow network fails fast instead of hanging the menu
  info(url) {
    if (!/^https?:\/\//i.test(String(url||'').trim())) return Promise.reject(new Error('Not a valid link'));
    const key = videoIdOf(url) || url;
    const hit = this._infoCache.get(key);
    if (hit && Date.now() - hit.at < 30 * 60 * 1000) {
      if (Date.now() - hit.at > 5 * 60 * 1000) this._fetchInfo(key, url).catch(() => {});
      return Promise.resolve(hit.data);
    }
    return this._fetchInfo(key, url);
  }
  _fetchInfo(key, url) {
    const flying = this._infoInflight.get(key);
    if (flying) return flying;
    const p = new Promise((resolve, reject) => {
      const child = spawnTool(this.ytdlpPath,
        ['-J', '--no-playlist', '--no-warnings', '--no-progress',
         '--ignore-config', '--skip-download',
         '--socket-timeout', '15', '--retries', '2', '--extractor-retries', '3',
         ...(this.cookiesBrowser ? ['--cookies-from-browser', this.cookiesBrowser] : []),
         url],
        { windowsHide: true });
      let out = '', err = '';
      const timer = setTimeout(() => { try { child.kill(); } catch {} reject(new Error('Media info timed out')); }, 45000);
      child.stdout.on('data', c => out += c);
      child.stderr.on('data', c => err += c);
      child.on('error', e => { clearTimeout(timer); reject(new Error('yt-dlp not found: ' + e.message)); });
      child.on('close', async code => {
        clearTimeout(timer);
        if (code !== 0) return reject(new Error(friendlyError(err)));
        try {
          const data = parseFormats(JSON.parse(out));
          this._infoCache.set(key, { at: Date.now(), data });
          while (this._infoCache.size > 100) this._infoCache.delete(this._infoCache.keys().next().value);
          resolve(data);
        } catch (e) { reject(new Error('Could not read video info')); }
      });
    });
    this._infoInflight.set(key, p);
    const done = () => { if (this._infoInflight.get(key) === p) this._infoInflight.delete(key); };
    p.then(done, done);
    return p;
  }

  add(url, opts = {}) {
    url = String(url || '').trim();
    if (!/^https?:\/\//i.test(url)) throw new Error('Only http/https links are supported');
    const youtube = isYouTubeUrl(url);
    const quality = opts.quality || 'best';
    const scheduledAt = opts.scheduledAt && +opts.scheduledAt > Date.now() ? +opts.scheduledAt : null;
    const algo = ['sha256', 'sha1', 'md5'].includes(opts.checksumAlgo) ? opts.checksumAlgo : this.checksumAlgo;
    const expected = String(opts.checksumExpected || '').trim().toLowerCase();
    if (expected && !isValidChecksum(expected, algo)) throw new Error(`Expected checksum is not a valid ${algo} hex digest`);
    const item = {
      id: crypto.randomUUID(), source: youtube ? 'youtube' : 'media', url,
      filename: opts.title ? sanitizeFilename(opts.title) : (youtube ? 'YouTube video' : 'Media download'),
      dir: opts.dir || this.defaultDir, filepath: '', partPath: '',
      total: opts.size || 0, downloaded: 0, status: scheduledAt ? 'scheduled' : 'queued',
      priority: 'high', // every download is high priority, no exceptions
      scheduledAt, checksum: expected ? { algo, expected, actual: '', status: 'pending', checkedAt: null } : null,
      quality, qualityLabel: opts.label || (quality === 'audio' ? 'Audio only (M4A)' : /^pc8k/.test(quality) ? '4320p (8K) PC pick' : quality === 'best' ? 'Best quality (8K Re-encode H.265 if needed)' : /^orig8k/.test(quality) ? '4320p (8K) Original' : /^reenc8k/.test(quality) ? '4320p (8K) Re-encode (PC playable)' : /^h\d+$/.test(quality) ? quality.slice(1) + 'p' : 'Best quality'),
      category: quality === 'audio' ? 'Audio' : 'Video',
      addedAt: Date.now(), completedAt: null, error: '', speed: 0, eta: null,
      child: null, stderrTail: '', pausedFlag: false,
      // v2.6.0: PC/Best picks re-encode an unplayable 8K source
      // after download; an explicit plain format pick stays raw.
      reencodeWanted: quality === 'best' || /^(pc8k|reenc8k)/.test(quality),
      // v2.8.4: black-bar crop (Settings toggle or per-download
      // opts.crop). Works for Original too — crop implies H.265
      // re-encode, labelled as such; no bars = untouched.
      cropWanted: quality !== 'audio' && (opts.crop !== undefined ? !!opts.crop : this.blackBarCrop),
      cropInfo: '', cropNote: '',
      reencodePending: false, sourcePath: '', reencodeProgress: null,
    };
    this.items.set(item.id, item);
    this._log('INFO', `Added ${youtube ? 'YouTube' : 'media'} download ${url} (${item.qualityLabel})`);
    this._emit();
    this._pump();
    return this._public(item);
  }

  _run(item, selectorOverride, attempt = 0) {
    item.status = 'downloading'; item.error = ''; item.pausedFlag = false; item.stderrTail = '';
    try { fs.mkdirSync(item.dir, { recursive: true }); } catch {}
    const playlist = item.playlist = /[?&]list=/.test(item.url) && !/[?&]v=/.test(item.url) || /\/playlist(\?|$)/.test(item.url);
    const args = [
      playlist ? '--yes-playlist' : '--no-playlist',
      '--newline', '--progress', '--progress-template', PROGRESS_TEMPLATE,
      '--continue', '--no-mtime', '--windows-filenames', '--no-warnings',
      '--retries', '10', '--fragment-retries', '10', '--socket-timeout', '30',
      '--concurrent-fragments', '16', '--http-chunk-size', '10M', '--buffer-size', '1M',
      '--print', 'after_move:OMARDM_FILE:%(filepath)s',
      ...(this.cookiesBrowser ? ['--cookies-from-browser', this.cookiesBrowser] : []),
      ...(attempt >= 2 ? ['--impersonate', 'chrome'] : []),
      '-f', selectorOverride || formatSelector(item.quality, !!this.ffmpegPath),
      '-P', item.dir,
      '-o', playlist ? '%(playlist_title).80B/%(playlist_index)03d - %(title).130B [%(id)s].%(ext)s' : '%(title).150B [%(id)s].%(ext)s',
    ];
    if (this.speedLimitKBs > 0) args.push('--limit-rate', Math.round(this.speedLimitKBs) + 'K');
    if (this.ffmpegPath) {
      args.push('--ffmpeg-location', this.ffmpegPath);
      if (item.quality !== 'audio') args.push('--merge-output-format', item.source === 'youtube' ? 'mp4' : 'mkv');
    }
    args.push(item.url);
    this._emit();
    let child;
    try { child = spawnTool(this.ytdlpPath, args, { windowsHide: true }); }
    catch (e) { item.status = 'error'; item.error = 'yt-dlp not found'; this._emit(); return; }
    item.child = child;
    let buf = '';
    const onLine = line => {
      const p = parseProgressLine(line);
      if (p) {
        // Two streams (video+audio) report separately; keep the larger total
        // and never let the bar run backwards between streams.
        if (p.total > item.total) item.total = p.total;
        if (p.downloaded > item.downloaded || p.total >= item.total) item.downloaded = Math.max(item.downloaded, p.downloaded);
        item.speed = p.speed; item.eta = p.eta;
        this._emitProgress(); // throttled: no screen flicker
        return;
      }
      let m = /^OMARDM_FILE:(.+)$/.exec(line) ||
              /^\[download\] Destination: (.+)$/.exec(line) ||
              /^\[Merger\] Merging formats into "(.+)"$/.exec(line) ||
              /^\[download\] (.+) has already been downloaded/.exec(line);
      if (m) {
        let fp = m[1].trim().replace(/^"|"$/g, '');
        if (!path.isAbsolute(fp)) fp = path.join(item.dir, fp);
        item.filepath = fp;
        item.filename = path.basename(fp);
        this._emit();
      }
    };
    child.stdout.on('data', c => {
      buf += c.toString();
      const lines = buf.split(/\r?\n/); buf = lines.pop();
      lines.forEach(onLine);
    });
    child.stderr.on('data', c => { item.stderrTail = (item.stderrTail + c.toString()).slice(-4000); });
    child.on('error', e => {
      item.child = null;
      if (!item.pausedFlag && !item._removed) { item.status = 'error'; item.error = 'yt-dlp not found: ' + e.message; this.emit('failed', this._public(item)); }
      this._emit(); this._pump();
    });
    child.on('close', async code => {
      item.child = null; item.speed = 0; item.eta = null;
      if (item._removed) {
        if (item._deleteFileOnRemove && item.filepath) {
          for (const p of [item.filepath, item.filepath + '.part']) try { fs.unlinkSync(p); } catch {}
        }
        this._pump(); return;
      }
      if (item.pausedFlag) { item.status = 'paused'; this._emit(); this._pump(); return; }
      if (code === 0) {
        // Merged file may differ from the last Destination line; verify on disk.
        if (!item.filepath || !fs.existsSync(item.filepath)) {
          const { resolveItemFile } = require('./paths');
          const found = resolveItemFile(item, item.dir);
          if (found) item.filepath = found;
        }
        if (item.filepath && fs.existsSync(item.filepath)) {
          item.filename = path.basename(item.filepath);
          item.total = item.downloaded = fs.statSync(item.filepath).size;
        } else { item.downloaded = item.total || item.downloaded; }
        // v2.6.0: unplayable 8K (60fps AV1/VP9) from a PC/Best
        // pick is re-encoded to 8K <=30fps H.264/H.265 before it
        // counts as completed. Explicit plain format picks, files
        // below 8K, playlists, and expected-checksum downloads
        // stay untouched.
        // v2.8.5: crop outcome is NEVER silent on a video row.
        if (item.quality === 'audio') item.cropNote = 'Black bar crop: skipped (audio only).';
        else if (item.playlist) item.cropNote = 'Black bar crop: skipped (playlist).';
        else if (item.checksum && item.checksum.expected) item.cropNote = 'Black bar crop: skipped (expected-checksum download must stay byte-identical).';
        else if (!this.ffmpegPath) item.cropNote = 'Black bar crop: skipped (ffmpeg not found on this PC).';
        else if (!item.filepath || !fs.existsSync(item.filepath)) item.cropNote = 'Black bar crop: skipped (downloaded file not found).';
        else if (!item.cropWanted) item.cropNote = 'Black bar crop: skipped (turned off in Settings).';
        if ((item.reencodeWanted || item.cropWanted) && !item.playlist && this.ffmpegPath &&
            !(item.checksum && item.checksum.expected) &&
            item.filepath && fs.existsSync(item.filepath)) {
          const probe = await reencode.probeFile(this.ffmpegPath, item.filepath);
          if (item._removed) { this._pump(); return; }
          const needs8k = item.reencodeWanted && reencode.needsReencode(probe.video);
          let crop = null;
          if (item.cropWanted && !probe.video)
            item.cropNote = 'Black bar crop: skipped (no video stream found).';
          if (item.cropWanted && probe.video) {
            item.status = 'reencoding'; item.cropInfo = 'detecting black bars…'; this._emit();
            crop = await reencode.detectBlackBars(this.ffmpegPath, item.filepath, probe, {
              registerChild: c => { item.child = c; },
              isCancelled: () => item.pausedFlag || item._removed,
            });
            item.child = null;
            if (item._removed) { this._pump(); return; }
            if (item.pausedFlag) {
              item.cropInfo = ''; item.sourcePath = item.filepath;
              item.reencodePending = true; item.status = 'paused';
              this._emit(); this._pump(); return;
            }
            if (!crop)
              item.cropNote = 'Black bar crop: no black bars detected — original kept untouched.';
          }
          if (needs8k || crop) {
            item.sourcePath = item.filepath;
            item.reencodePending = true;
            item._crop = crop; item._needs8k = needs8k;
            if (item.pausedFlag) { item.status = 'paused'; this._emit(); this._pump(); return; }
            this._reencode(item);
            return;
          }
          item.cropInfo = '';
        }
        await this._finish(item);
      } else if (attempt === 0 && /requested format is not available/i.test(item.stderrTail)) {
        item.downloaded = 0;
        this._run(item, FALLBACK_SELECTOR, 1);
        return;
      } else if (attempt < 2 && /403|forbidden|cloudflare|bot|sign in to confirm/i.test(item.stderrTail)) {
        // Browser impersonation often gets past bot walls.
        item.downloaded = 0;
        this._run(item, FALLBACK_SELECTOR, 2);
        return;
      } else if (attempt === 2 && /impersonat|curl_cffi|no impersonate target/i.test(item.stderrTail)) {
        item.status = 'error'; item.error = friendlyError(item.stderrTail.replace(/.*impersonat.*/gi, 'HTTP Error 403'));
        this.emit('failed', this._public(item));
      } else if (item.source === 'media' && /unsupported url|no video formats|no formats found/i.test(item.stderrTail)) {
        // Not a media page after all: let main fall back to a
        // plain multi-thread file download of the same URL.
        this.items.delete(item.id);
        this.emit('unsupported', { url: item.url, filename: item.filename });
        this._emit(); this._pump(); return;
      } else {
        item.status = 'error'; item.error = friendlyError(item.stderrTail);
        this._log('ERROR', `${item.filename}: ${item.error}`);
        this.emit('failed', this._public(item));
      }
      this._emit(); this._pump();
    });
  }

  async _finish(item) {
    if (item.category === 'Video' && !item.cropNote)
      item.cropNote = 'Black bar crop: skipped (not run).';
    item.completedAt = Date.now();
    const wantChecksum = ((item.checksum && item.checksum.expected) || this.autoChecksum) &&
      item.filepath && fs.existsSync(item.filepath);
    if (wantChecksum) {
      item.status = 'verifying'; this._emit();
      try {
        const algo = (item.checksum && item.checksum.algo) || this.checksumAlgo;
        const expected = (item.checksum && item.checksum.expected) || '';
        item.checksum = await verifyFile(item.filepath, algo, expected);
      } catch (e) { this._log('WARN', `Checksum failed for ${item.filename}: ${e.message}`); }
      if (item.checksum && item.checksum.status === 'mismatch') {
        item.status = 'error'; item.error = `Checksum mismatch (${item.checksum.algo})`;
        this.emit('failed', this._public(item)); this._emit(); this._pump(); return;
      }
    }
    item.status = 'completed';
    this._log('INFO', `Completed media download ${item.filename}`);
    this.emit('completed', this._public(item));
    this._emit(); this._pump();
  }

  // Transcode the downloaded 8K source to playable 8K30. Source is
  // deleted only after the output verifies; on failure/pause the
  // source stays and Resume retries the re-encode, not the download.
  async _reencode(item) {
    item.status = 'reencoding'; item.error = ''; item.pausedFlag = false;
    item.reencodeProgress = { pct: 0, speedX: 0, etaSec: null };
    // Resume path: crop decision was not persisted, re-detect.
    if (item.cropWanted && item._crop === undefined) {
      try {
        const pr0 = await reencode.probeFile(this.ffmpegPath, item.sourcePath);
        item._needs8k = !item._cropOnly && item.reencodeWanted && reencode.needsReencode(pr0.video);
        item.cropInfo = 'detecting black bars…'; this._emit();
        item._crop = pr0.video ? await reencode.detectBlackBars(this.ffmpegPath, item.sourcePath, pr0, {
          registerChild: c => { item.child = c; },
          isCancelled: () => item.pausedFlag || item._removed,
        }) : null;
        item.child = null;
        if (item.pausedFlag && !item._removed) { item.status = 'paused'; item.cropInfo = ''; this._emit(); this._pump(); return; }
        if (!item._crop) item.cropNote = 'Black bar crop: no black bars detected — original kept untouched.';
        if (!item._crop && !item._needs8k) {
          item.cropInfo = ''; item.reencodePending = false; item.reencodeProgress = null;
          item.cropNote = 'Black bar crop: no black bars detected — original kept untouched.';
          item.filepath = item.sourcePath; item.filename = path.basename(item.filepath);
          await this._finish(item); return;
        }
      } catch (e) {
        item.child = null;
        if (!item._needs8k) {
          item.cropInfo = ''; item.reencodePending = false; item.reencodeProgress = null; item._cropOnly = false;
          item.cropNote = 'Black bar crop: skipped (detection failed: ' + e.message + ') — original kept untouched.';
          item.filepath = item.sourcePath; item.filename = path.basename(item.filepath);
          await this._finish(item); return;
        }
        item._crop = null;
        item.cropNote = 'Black bar crop: skipped (detection failed) — 8K re-encode only.';
      }
    }
    const crop = item._crop || null;
    const fpsCap = !!item._needs8k; // crop-only Original keeps source fps
    item.cropInfo = crop ? `${crop.w}x${crop.h}` : '';
    try { const pr = await reencode.probeFile(this.ffmpegPath, item.sourcePath); if (pr.video) item.reencodeEstBytes = reencode.reencodePlan(pr, { crop, fpsCap }).estBytes; } catch {}
    item.eta = null;
    this._log('INFO', `Re-encoding ${item.filename} to 8K <=30fps H.264/H.265`);
    this._emit();
    try {
      const { outPath, plan } = await reencode.reencode8k(this.ffmpegPath, item.sourcePath, {
        crop, fpsCap,
        registerChild: c => { item.child = c; },
        onProgress: pr => {
          item.reencodeProgress = pr;
          item.eta = pr.etaSec;
          this._emitProgress();
        },
      });
      item.child = null;
      if (item._removed) {
        if (item._deleteFileOnRemove) {
          for (const f of [outPath, item.sourcePath]) try { fs.unlinkSync(f); } catch {}
        }
        this._pump(); return;
      }
      if (item.sourcePath && item.sourcePath !== outPath) {
        try { fs.unlinkSync(item.sourcePath); } catch {}
      }
      item.filepath = outPath;
      item.filename = path.basename(outPath);
      item.total = item.downloaded = fs.statSync(outPath).size;
      item.reencodePending = false; item._cropOnly = false;
      item.reencodeProgress = null;
      item.qualityLabel = plan.crop
        ? `${plan.crop.w}x${plan.crop.h} black bars cropped · ${plan.method === 'metadata' ? 'instant metadata, no re-encode' : plan.encoder + ' re-encoded'}`
        : `4320p (8K) ${Math.round(plan.fps)}fps ${plan.codecLabel} reencoded`;
      if (plan.crop) item.cropNote = plan.method === 'metadata'
        ? `Black bars cropped to ${plan.crop.w}x${plan.crop.h} (instant container metadata — no re-encode, no quality loss; some players (VLC/mpv) respect it, PotPlayer does not. Press “Crop black bars” again for a permanent GPU/CPU re-encode crop).`
        : `Black bars cropped to ${plan.crop.w}x${plan.crop.h} (${plan.encoder} H.265 re-encode).`;
      item.cropInfo = '';
      this._log('INFO', `Re-encoded to ${item.filename}`);
      await this._finish(item);
    } catch (e) {
      item.child = null;
      item.reencodeProgress = null;
      item.eta = null;
      if (item._removed) {
        if (item._deleteFileOnRemove && item.sourcePath) {
          try { fs.unlinkSync(item.sourcePath); } catch {}
        }
        this._pump(); return;
      }
      if (item.pausedFlag) {
        item.status = 'paused'; // source kept; Resume re-encodes
        this._emit(); this._pump(); return;
      }
      item.filepath = item.sourcePath || item.filepath;
      item.filename = path.basename(item.filepath);
      if (item._cropOnly) {
        // Manual crop of a completed file failed: file is intact,
        // row goes back to completed with the reason shown.
        item._cropOnly = false; item.reencodePending = false;
        item.status = 'completed'; item.error = '';
        item.cropNote = 'Black bar crop: skipped (' + e.message + ') — original kept untouched.';
        this._emit(); this._pump(); return;
      }
      item.status = 'error';
      item.error = e.message + ' Original file kept — Resume retries.';
      item.cropInfo = ''; item._crop = undefined;
      this._log('ERROR', `${item.filename}: ${item.error}`);
      this.emit('failed', this._public(item));
      this._emit(); this._pump();
    }
  }

  // v2.8.5: crop an already-completed video file in place.
  // Same cropdetect consensus + H.265 path as post-download crop;
  // progress via row status, no-bars/failure leaves file untouched
  // and says so in cropNote. Resolves with the public item.
  async cropBlackBars(id) {
    const i = this.items.get(id);
    if (!i) throw new Error('Download not found');
    if (i.child || ['downloading', 'queued', 'probing', 'verifying', 'reencoding', 'scheduled'].includes(i.status))
      throw new Error('Wait for the download to finish first');
    if (i.quality === 'audio' || i.category !== 'Video') throw new Error('Black bar crop is for video files');
    if (!i.filepath || !fs.existsSync(i.filepath)) throw new Error('Downloaded file not found on disk');
    if (!this.ffmpegPath) { i.cropNote = 'Black bar crop: skipped (ffmpeg not found on this PC).'; this._emit(); return this._public(i); }
    i.cropWanted = true; i._cropOnly = true; i._crop = undefined; i._needs8k = false;
    i.sourcePath = i.filepath; i.reencodePending = true;
    i.error = ''; i.pausedFlag = false; i.cropNote = '';
    i.status = 'reencoding'; i.cropInfo = 'detecting black bars…';
    this._emit();
    await this._reencode(i);
    return this._public(i);
  }
  pause(id) {
    const i = this.items.get(id); if (!i) return;
    i.pausedFlag = true;
    if (i.child) { try { i.child.kill(); } catch {} }
    if (['downloading', 'queued', 'probing', 'scheduled', 'reencoding'].includes(i.status)) i.status = 'paused';
    i.speed = 0; i.eta = null; this._emit(); this._pump();
  }
  resume(id) {
    const i = this.items.get(id);
    if (!i || i.status === 'completed' || i.status === 'verifying' || i.status === 'reencoding' || i.child) return;
    i.error = ''; i.pausedFlag = false;
    i.status = i.scheduledAt && i.scheduledAt > Date.now() ? 'scheduled' : 'queued';
    this._emit(); this._pump(); // yt-dlp --continue resumes the .part file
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
      if (i.status === 'downloading' || i.status === 'reencoding') this.pause(id);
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
  findDuplicate(url) {
    const u = String(url || '').trim();
    return this.list().find(i => i.url === u && i.status !== 'error') || null;
  }
  pauseAll() { for (const i of this.items.values()) if (['downloading', 'queued', 'reencoding'].includes(i.status)) this.pause(i.id); }
  resumeAll() { for (const i of this.items.values()) if (['paused', 'error'].includes(i.status)) this.resume(i.id); }
  remove(id, deleteFile = false) {
    const i = this.items.get(id); if (!i) return;
    i._removed = true; i._deleteFileOnRemove = !!deleteFile;
    this.items.delete(id);
    if (i.child) {
      i.pausedFlag = true;
      try { i.child.kill(); } catch {} // close handler deletes files after yt-dlp exits
    } else if (deleteFile && i.filepath) {
      for (const p of [i.filepath, i.filepath + '.part', i.sourcePath]) if (p) try { fs.unlinkSync(p); } catch {}
    }
    this._emit(); this._pump();
  }
  clearCompleted() {
    for (const i of [...this.items.values()]) if (i.status === 'completed') this.items.delete(i.id);
    this._emit();
  }
  clearByStatus(status) {
    for (const i of [...this.items.values()]) if (i.status === status) this.remove(i.id, false);
    this._emit();
  }
}

module.exports = { YoutubeManager, pickOriginal8k, isYouTubeUrl, isMediaPageUrl, isDirectFileUrl, isStreamUrl, extOf, parseFormats, formatSelector, FALLBACK_SELECTOR, parseProgressLine, friendlyError, videoIdOf, kLabel, PC_PROFILE, codecOf, pickPc8k, isPcPlayable, pc8kSelector, pcNoteFor };
