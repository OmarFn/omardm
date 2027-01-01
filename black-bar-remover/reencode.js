'use strict';
// OmarDM v2.6.0 — 8K re-encode for Omar's PC (Ryzen 5 PRO 4650G +
// Radeon RX 5500 8GB). Neither GPU hardware-decodes 8K, and YouTube
// 8K is usually only 60fps AV1/VP9, so format selection alone left
// a file this PC cannot play smoothly. Omar asked for a real
// re-encode: download the 8K source, then transcode with the
// bundled ffmpeg to the SAME 8K resolution at <=30fps H.265/HEVC
// (Main10 when 10-bit/HDR). v2.8.3: H.264 CRF17 made files ~3x the
// AV1 source; libx265 CRF22 + source-bitrate cap keeps size at or
// below the original where possible.
//
// Encoder choice: RX 5500 / Vega AMF HEVC encode tops out at 4K,
// so 8K encode is CPU libx265 (UI says so truthfully; <=4K could
// use AMF but this path is 8K-only). CRF 22 veryfast + a maxrate
// cap derived from the source bitrate targets <= original size.
const fs = require('fs');
const path = require('path');
const { spawnTool } = require('./spawn-tool');

const TARGET_SHORT_SIDE = 4320; // 8K
const MAX_FPS = 30;

// Parse `ffmpeg -i file` stderr (no ffprobe is bundled).
// Returns {duration, video:{codec,width,height,fps,pixFmt,hdr}, audioCodec}
function parseProbe(text) {
  const t = String(text || '');
  let duration = 0;
  const dm = /Duration:\s*(\d+):(\d+):([\d.]+)/.exec(t);
  if (dm) duration = (+dm[1]) * 3600 + (+dm[2]) * 60 + parseFloat(dm[3]);
  let video = null, audioCodec = '', bitrateKbps = 0;
  const bm = /bitrate:\s*([\d.]+)\s*kb\/s/.exec(t); if (bm) bitrateKbps = parseFloat(bm[1]);
  for (const line of t.split(/\r?\n/)) {
    const vm = /Stream #\d+:\d+.*?: Video: ([a-z0-9_]+).*?,\s*([a-z0-9]+)(?:\([^)]*\))?,\s*(\d+)x(\d+)/i.exec(line);
    if (vm && !video) {
      const fpsM = /([\d.]+)\s*fps/.exec(line) || /([\d.]+)\s*tbr/.exec(line);
      video = {
        codec: vm[1].toLowerCase(),
        pixFmt: vm[2].toLowerCase(),
        width: +vm[3], height: +vm[4],
        fps: fpsM ? parseFloat(fpsM[1]) : 0,
        hdr: /smpte2084|arib-std-b67|bt2020/i.test(line),
      };
      continue;
    }
    const am = /Stream #\d+:\d+.*?: Audio: ([a-z0-9_]+)/i.exec(line);
    if (am && !audioCodec) audioCodec = am[1].toLowerCase();
  }
  return { duration, video, audioCodec, bitrateKbps };
}

function probeFile(ffmpegPath, file) {
  return new Promise(resolve => {
    let err = '';
    let child;
    try { child = spawnTool(ffmpegPath, ['-hide_banner', '-i', file], { windowsHide: true }); }
    catch { return resolve({ duration: 0, video: null, audioCodec: '', bitrateKbps: 0 }); }
    const timer = setTimeout(() => { try { child.kill(); } catch {} }, 30000);
    if (timer.unref) timer.unref();
    child.stderr.on('data', c => { err += c.toString(); });
    child.on('error', () => { clearTimeout(timer); resolve({ duration: 0, video: null, audioCodec: '', bitrateKbps: 0 }); });
    child.on('close', () => { clearTimeout(timer); resolve(parseProbe(err)); });
  });
}

function shortSide(v) {
  return v && v.width && v.height ? Math.min(v.width, v.height) : 0;
}
// Already playable on this PC: 8K-class, <=30fps, H.264/H.265.
function isPlayable8k(v) {
  return !!v && shortSide(v) >= TARGET_SHORT_SIDE &&
    v.fps > 0 && v.fps <= MAX_FPS && (v.codec === 'h264' || v.codec === 'hevc');
}
// Re-encode when the file is 8K-class but not playable (60fps,
// AV1/VP9, unknown fps). Below 8K is left untouched.
function needsReencode(v) {
  return !!v && shortSide(v) >= TARGET_SHORT_SIDE && !isPlayable8k(v);
}
// 60->30, 50->25, 48->24 (even frame drop, no judder pattern);
// <=30 keeps its own fps; anything else caps at 30.
function targetFps(fps) {
  const f = +fps || 0;
  if (f > 0 && f <= MAX_FPS) return Math.round(f * 100) / 100;
  if (f > MAX_FPS && f <= 62) return Math.round((f / 2) * 100) / 100;
  return MAX_FPS;
}
function is10bit(v) {
  return !!v && (/10le|10be|p010|yuv420p10/.test(v.pixFmt || '') || v.hdr);
}

// Build the ffmpeg plan. Pure function so tests can pin it down.
// opts.crop {w,h,x,y}: black-bar crop (v2.8.4) in the same pass.
// opts.fpsCap=false keeps source fps (crop-only of an Original);
// default caps to <=30 for the 8K PC-playable path.
function reencodePlan(probe, opts = {}) {
  const v = probe.video;
  const crop = opts.crop && validateCrop(opts.crop, v) ? normalizeCrop(opts.crop, v) : null;
  const fps = opts.fpsCap === false && v.fps > 0 ? Math.round(v.fps * 100) / 100 : targetFps(v.fps);
  const tenBit = is10bit(v);
  const codecLabel = 'H.265';
  // Scale only if bigger than 8K class (12K/16K fallback): keep the
  // long side at 7680, aspect preserved, even dimensions.
  const outW = crop ? crop.w : v.width, outH = crop ? crop.h : v.height;
  let scale = '';
  if (Math.max(outW, outH) > 7680) {
    scale = outW >= outH ? ',scale=7680:-2:flags=lanczos' : ',scale=-2:7680:flags=lanczos';
  }
  const filters = (crop ? `crop=${crop.w}:${crop.h}:${crop.x}:${crop.y},` : '') + `fps=${fps}${scale}`;
  // Cap at ~90% of source total bitrate (fps is halved, HEVC is
  // efficient) so output stays <= original size where possible.
  const srcKbps = probe.bitrateKbps || 0;
  const maxrateKbps = srcKbps > 0 ? Math.max(1000, Math.round(srcKbps * 0.9)) : 0;
  const capArgs = maxrateKbps ? ['-maxrate', maxrateKbps + 'k', '-bufsize', (maxrateKbps * 2) + 'k'] : [];
  // v2.8.6 fastest-first: GPU hevc_amf (RX 5500 HEVC encode max
  // 4096x2176) when the output fits, CPU libx265 only as last
  // resort (8K output, or AMF missing/failing — caller retries).
  const gpu = opts.encoder === 'hevc_amf' && outW <= 4096 && outH <= 2176;
  const videoArgs = gpu
    ? ['-c:v', 'hevc_amf', '-quality', 'quality', '-rc', 'cqp',
       '-qp_i', '22', '-qp_p', '22', '-qp_b', '22',
       '-pix_fmt', tenBit ? 'p010le' : 'nv12',
       '-profile:v', tenBit ? 'main10' : 'main', '-tag:v', 'hvc1']
    : ['-c:v', 'libx265', '-preset', 'veryfast', '-crf', '22',
       ...capArgs,
       '-pix_fmt', tenBit ? 'yuv420p10le' : 'yuv420p',
       '-profile:v', tenBit ? 'main10' : 'main', '-tag:v', 'hvc1',
       '-x265-params', 'log-level=error'];
  // MP4-friendly audio is copied untouched; Opus/Vorbis (YouTube)
  // becomes AAC 320k, transparent at YouTube bitrates.
  const copyAudio = ['aac', 'mp3', 'ac3', 'eac3', 'alac'].includes(probe.audioCodec);
  const audioArgs = probe.audioCodec
    ? (copyAudio ? ['-c:a', 'copy'] : ['-c:a', 'aac', '-b:a', '320k'])
    : [];
  const estBytes = probe.duration > 0 && maxrateKbps
    ? Math.round(probe.duration * maxrateKbps * 1000 / 8) : 0;
  return {
    fps, codecLabel, tenBit, crf: 22,
    encoder: gpu ? 'hevc_amf (GPU)' : 'libx265 (CPU — last resort)',
    method: gpu ? 'gpu' : 'cpu',
    maxrateKbps: gpu ? 0 : maxrateKbps, estBytes: gpu ? 0 : estBytes,
    encoderNote: gpu ? 'GPU hevc_amf (RX 5500, up to 4K)'
      : 'CPU libx265 (last resort) — RX 5500 GPU HEVC encode max 4K, 8K cannot use GPU',
    crop,
    suffix: crop ? ` [Cropped ${crop.w}x${crop.h} ${codecLabel}]` : ` [8K${Math.round(fps)} ${codecLabel}]`,
    args: [
      '-hide_banner', '-nostdin', '-y',
      '-i', '{IN}',
      '-map', '0:v:0', ...(probe.audioCodec ? ['-map', '0:a:0'] : []),
      '-vf', filters,
      ...videoArgs,
      '-r', String(fps),
      ...audioArgs,
      '-movflags', '+faststart',
      '-progress', 'pipe:1', '-nostats',
      '{OUT}',
    ],
  };
}


/* ---------- black-bar crop (v2.8.4) ---------- */
// Even dimensions/offsets (H.265 4:2:0), inside the frame.
function normalizeCrop(c, v) {
  if (!c || !v) return null;
  const even = n => Math.max(0, Math.floor(+n / 2) * 2);
  let w = even(c.w), h = even(c.h), x = even(c.x), y = even(c.y);
  if (x + w > v.width) w = even(v.width - x);
  if (y + h > v.height) h = even(v.height - y);
  return { w, h, x, y };
}
// Real bars only: something actually removed (>=8px on a side),
// crop keeps >=25% of the frame (a dark scene must not shrink the
// video to a postage stamp), sane minimum size.
function validateCrop(c, v) {
  if (!c || !v || !v.width || !v.height) return false;
  const n = normalizeCrop(c, v);
  if (!n || n.w < 64 || n.h < 64) return false;
  if (n.x + n.w > v.width || n.y + n.h > v.height) return false;
  const removedX = v.width - n.w, removedY = v.height - n.h;
  if (removedX < 8 && removedY < 8) return false; // no bars / full frame
  if (n.w * n.h < 0.25 * v.width * v.height) return false;
  return true;
}
// All crop=w:h:x:y values in cropdetect stderr.
function parseCropdetect(text) {
  const out = [];
  for (const m of String(text || '').matchAll(/crop=(\d+):(\d+):(\d+):(\d+)/g))
    out.push({ w: +m[1], h: +m[2], x: +m[3], y: +m[4] });
  return out;
}
// Consensus across sampled frames (v2.8.6): dark/full-frame
// samples are non-informative and do not vote (a dark-blue stage
// scene must not veto real bars, and one dark scene must not fake
// them). Valid crops cluster within 16px; the winning cluster
// needs >=3 votes and >=40% of valid votes.
function consensusCrop(samples, v) {
  const valid = (samples || []).filter(c => validateCrop(c, v)).map(c => normalizeCrop(c, v));
  if (valid.length < 3) return null;
  const clusters = [];
  for (const c of valid) {
    const cl = clusters.find(k => Math.abs(k.c.w - c.w) <= 16 && Math.abs(k.c.h - c.h) <= 16 &&
      Math.abs(k.c.x - c.x) <= 16 && Math.abs(k.c.y - c.y) <= 16);
    if (cl) cl.members.push(c); else clusters.push({ c, members: [c] });
  }
  clusters.sort((a, b) => b.members.length - a.members.length);
  const best = clusters[0];
  if (best.members.length < 3 || best.members.length < 0.4 * valid.length) return null;
  // Representative = most common exact crop in the winning cluster.
  const counts = new Map();
  for (const c of best.members) {
    const k = `${c.w}:${c.h}:${c.x}:${c.y}`;
    counts.set(k, { c, n: (counts.get(k)?.n || 0) + 1 });
  }
  return [...counts.values()].sort((a, b) => b.n - a.n)[0].c;
}
function sampleTimes(duration) {
  const d = +duration || 0;
  if (d <= 0) return [0];
  return [0.05, 0.15, 0.25, 0.35, 0.45, 0.55, 0.65, 0.75, 0.85, 0.95].map(f => Math.max(0, Math.min(d - 1, d * f)));
}
// Per-row/column luma analysis (v2.8.7): the reliable detector.
// cropdetect with a single limit fails on real YouTube files:
// limit=16 misses bars that encode slightly above pure black
// (luma 17-24 after VP9 compression), limit>=28 eats dark-blue
// stage content. Here we decode a few small gray frames and look
// at each row across ALL samples: a bar row stays near-uniform
// near-black in every frame, while a content row eventually
// shows stage lights, a logo, or brighter blue somewhere.
function analyzeGrayFrames(frames, w, h, v) {
  // frames are rgb24 buffers (w*h*3). Bars are NEUTRAL near-black
  // (R~G~B, low); dark-blue stage content has B>>R even when its
  // luma is almost as low as the bars — colour separates them.
  if (!frames.length || !w || !h || !v) return null;
  const mk = n => ({ bright: new Array(n).fill(0), sat: new Array(n).fill(0), std: new Array(n).fill(0) });
  const rows = mk(h), cols = mk(w);
  const lineStats = (get, n) => {
    let bright = 0, sat = 0, sum = 0; const lumas = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const [r, g, b] = get(i);
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      bright += mx; sat += mx - mn;
      const l = 0.2126 * r + 0.7152 * g + 0.0722 * b; lumas[i] = l; sum += l;
    }
    const mean = sum / n; let varSum = 0;
    for (let i = 0; i < n; i++) { const d = lumas[i] - mean; varSum += d * d; }
    return { bright: bright / n, sat: sat / n, std: Math.sqrt(varSum / n) };
  };
  for (const f of frames) {
    for (let y = 0; y < h; y++) {
      const st = lineStats(i => { const o = (y * w + i) * 3; return [f[o], f[o + 1], f[o + 2]]; }, w);
      if (st.bright > rows.bright[y]) rows.bright[y] = st.bright;
      if (st.sat > rows.sat[y]) rows.sat[y] = st.sat;
      if (st.std > rows.std[y]) rows.std[y] = st.std;
    }
    for (let x = 0; x < w; x++) {
      const st = lineStats(i => { const o = (i * w + x) * 3; return [f[o], f[o + 1], f[o + 2]]; }, h);
      if (st.bright > cols.bright[x]) cols.bright[x] = st.bright;
      if (st.sat > cols.sat[x]) cols.sat[x] = st.sat;
      if (st.std > cols.std[x]) cols.std[x] = st.std;
    }
  }
  const isBar = (a, i) => a.bright[i] <= 46 && a.sat[i] <= 16 && a.std[i] <= 9;
  let top = 0; while (top < h && isBar(rows, top)) top++;
  let bottom = 0; while (bottom < h - top && isBar(rows, h - 1 - bottom)) bottom++;
  let left = 0; while (left < w && isBar(cols, left)) left++;
  let right = 0; while (right < w - left && isBar(cols, w - 1 - right)) right++;
  const sym = (a, b, total) => {
    if (a < 2 && b < 2) return [0, 0];
    if (Math.abs(a - b) > Math.max(4, total * 0.04)) { const m = Math.min(a, b); return [m, m]; }
    return [a, b];
  };
  [top, bottom] = sym(top, bottom, h);
  [left, right] = sym(left, right, w);
  const sx = v.width / w, sy = v.height / h;
  const crop = normalizeCrop({
    x: left * sx, y: top * sy,
    w: v.width - (left + right) * sx, h: v.height - (top + bottom) * sy,
  }, v);
  return validateCrop(crop, v) ? crop : null;
}
async function extractGrayFrames(ffmpegPath, file, probe, opts = {}) {
  const v = probe.video;
  const w = 320, h = Math.max(2, Math.round(v.height * w / v.width / 2) * 2);
  const frames = [];
  for (const at of sampleTimes(probe.duration)) {
    const buf = await new Promise(resolve => {
      let child; const chunks = [];
      try {
        child = spawnTool(ffmpegPath,
          ['-hide_banner', '-nostdin', '-ss', String(at), '-i', file,
           '-frames:v', '1', '-vf', `scale=${w}:${h},format=rgb24`,
           '-an', '-f', 'rawvideo', '-'], { windowsHide: true });
      } catch { return resolve(null); }
      if (opts.registerChild) opts.registerChild(child);
      const timer = setTimeout(() => { try { child.kill(); } catch {} }, 90000);
      if (timer.unref) timer.unref();
      child.stdout.on('data', c => chunks.push(c));
      child.stderr.resume();
      child.on('error', () => { clearTimeout(timer); resolve(null); });
      child.on('close', () => { clearTimeout(timer); resolve(Buffer.concat(chunks)); });
    });
    if (buf && buf.length >= w * h * 3) frames.push(buf.subarray(0, w * h * 3));
    if (opts.isCancelled && opts.isCancelled()) return { frames, w, h };
  }
  return { frames, w, h };
}
// Sample frames and detect bars. Primary: per-row luma analysis.
// Fallback: cropdetect at several limits, most common non-full
// crop wins. Resolves crop|null; never rejects.
async function detectBlackBars(ffmpegPath, file, probe, opts = {}) {
  const v = probe && probe.video;
  if (!v) return null;
  try {
    const { frames, w, h } = await extractGrayFrames(ffmpegPath, file, probe, opts);
    const byRows = analyzeGrayFrames(frames, w, h, v);
    if (byRows) return byRows;
  } catch {}
  if (opts.isCancelled && opts.isCancelled()) return null;
  const perSample = [];
  for (const limit of [16, 20, 24]) {
    for (const at of sampleTimes(probe.duration)) {
      const text = await new Promise(resolve => {
        let err = '', child;
        try {
          child = spawnTool(ffmpegPath,
            ['-hide_banner', '-nostdin', '-ss', String(at), '-i', file,
             '-frames:v', '12', '-vf', `cropdetect=limit=${limit}:round=2:reset=1:mode=black:skip=0`,
             '-an', '-f', 'null', '-'], { windowsHide: true });
        } catch { return resolve(''); }
        if (opts.registerChild) opts.registerChild(child);
        const timer = setTimeout(() => { try { child.kill(); } catch {} }, 90000);
        if (timer.unref) timer.unref();
        child.stderr.on('data', c => { err += c.toString(); });
        child.on('error', () => { clearTimeout(timer); resolve(''); });
        child.on('close', () => { clearTimeout(timer); resolve(err); });
      });
      perSample.push(...parseCropdetect(text));
      if (opts.isCancelled && opts.isCancelled()) return null;
    }
    const found = consensusCrop(perSample, v);
    if (found) return found;
  }
  return consensusCrop(perSample, v);
}


/* ---------- instant container-metadata crop (v2.8.6) ---------- */
// Fastest crop: no re-encode at all. MP4/MOV get a `clap` (clean
// aperture) box; MKV gets PixelCrop via mkvpropedit when present;
// other containers stream-copy remux to MKV + PixelCrop when
// mkvpropedit is present. Players that respect it: VLC, mpv,
// VLC/mpv/QuickTime. PotPlayer IGNORES clap (Omar's real file,
// 2027-01-01) so metadata is explicit-opt-in only, never auto.
// already-metadata-cropped MP4 falls through to a real encode.
function* iterBoxes(buf, start, end) {
  let off = start;
  while (off + 8 <= end) {
    let size = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    let header = 8;
    if (size === 1) { size = Number(buf.readBigUInt64BE(off + 8)); header = 16; }
    else if (size === 0) size = end - off;
    if (size < header || off + size > end) break;
    yield { type, start: off, size, header, end: off + size };
    off += size;
  }
}
function findVideoTrak(moov) {
  for (const trak of iterBoxes(moov, moov._hdr || 8, moov.length)) {
    if (trak.type !== 'trak') continue;
    let tkhd = null, clap = null, isVideo = false;
    for (const b of iterBoxes(moov, trak.start + trak.header, trak.end)) {
      if (b.type === 'tkhd') tkhd = b;
      if (b.type === 'clap') clap = b;
      if (b.type === 'mdia') {
        for (const m of iterBoxes(moov, b.start + b.header, b.end))
          if (m.type === 'hdlr' && moov.toString('ascii', m.start + m.header + 8, m.start + m.header + 12) === 'vide')
            isVideo = true;
      }
    }
    if (isVideo && tkhd) return { trak, tkhd, clap };
  }
  return null;
}
function parseClap(buf, box) {
  if (!box || box.size < 40) return null;
  const o = box.start + box.header;
  const rat = i => { const d = buf.readInt32BE(o + i + 4); return d ? buf.readInt32BE(o + i) / d : 0; };
  return { w: Math.round(rat(0)), h: Math.round(rat(8)), horizOff: rat(16), vertOff: rat(24) };
}
function buildClap(crop, v) {
  const b = Buffer.alloc(40);
  b.writeUInt32BE(40, 0); b.write('clap', 4, 'ascii');
  const rat = (i, n, d) => { b.writeInt32BE(n, 8 + i); b.writeInt32BE(d, 8 + i + 4); };
  rat(0, crop.w, 1); rat(8, crop.h, 1);
  rat(16, 2 * crop.x + crop.w - v.width, 2);
  rat(24, 2 * crop.y + crop.h - v.height, 2);
  return b;
}
// Locate moov/mdat by scanning top-level box headers only.
function scanTopBoxes(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const total = fs.fstatSync(fd).size;
    const boxes = []; let off = 0; const head = Buffer.alloc(16);
    while (off + 8 <= total) {
      fs.readSync(fd, head, 0, 16, off);
      let size = head.readUInt32BE(0);
      const type = head.toString('ascii', 4, 8);
      if (size === 1) size = Number(head.readBigUInt64BE(8));
      else if (size === 0) size = total - off;
      if (size < 8 || off + size > total) break;
      boxes.push({ type, start: off, size, end: off + size });
      off += size;
    }
    return { boxes, total };
  } finally { fs.closeSync(fd); }
}
function readMoov(file) {
  const { boxes, total } = scanTopBoxes(file);
  const moovBox = boxes.find(b => b.type === 'moov');
  if (!moovBox || moovBox.size > 256 * 1024 * 1024) return null;
  const buf = Buffer.alloc(moovBox.size);
  const fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, buf, 0, buf.length, moovBox.start); } finally { fs.closeSync(fd); }
  buf._hdr = 8;
  return { buf, moovBox, boxes, total };
}
function readMp4Clap(file) {
  try {
    const m = readMoov(file); if (!m) return null;
    const t = findVideoTrak(m.buf); if (!t || !t.clap) return null;
    return parseClap(m.buf, t.clap);
  } catch { return null; }
}
async function copyRange(src, dstFd, start, end) {
  if (end <= start) return;
  await new Promise((resolve, reject) => {
    const rs = fs.createReadStream(src, { start, end: end - 1 });
    rs.on('data', c => fs.writeSync(dstFd, c));
    rs.on('error', reject); rs.on('end', resolve);
  });
}
// Insert/replace clap in a copy, adjusting moov/trak sizes and
// stco/co64 chunk offsets when moov sits before mdat. Returns
// {applied} | {already:true} | null (unsupported).
async function applyMp4Clap(file, crop, v) {
  const m = readMoov(file); if (!m) return null;
  const t = findVideoTrak(m.buf); if (!t) return null;
  const existing = t.clap ? parseClap(m.buf, t.clap) : null;
  if (existing && existing.w === crop.w && existing.h === crop.h) return { already: true };
  const clap = buildClap(crop, v);
  let newMoov, delta = 0;
  if (t.clap && t.clap.size === 40) {
    newMoov = Buffer.from(m.buf); clap.copy(newMoov, t.clap.start);
  } else if (!t.clap) {
    delta = 40;
    const at = t.tkhd.end;
    newMoov = Buffer.concat([m.buf.subarray(0, at), clap, m.buf.subarray(at)]);
    newMoov.writeUInt32BE(newMoov.readUInt32BE(0) + delta, 0);
    newMoov.writeUInt32BE(newMoov.readUInt32BE(t.trak.start) + delta, t.trak.start);
    const mdat = m.boxes.find(b => b.type === 'mdat');
    if (mdat && m.moovBox.start < mdat.start) {
      // Chunk offsets shift by delta; fix every stco/co64 in moov.
      const fix = (start, end) => {
        for (const b of iterBoxes(newMoov, start, end)) {
          if (['trak', 'mdia', 'minf', 'stbl'].includes(b.type)) fix(b.start + b.header, b.end);
          else if (b.type === 'stco' || b.type === 'co64') {
            const n = newMoov.readUInt32BE(b.start + b.header + 4);
            for (let i = 0; i < n; i++) {
              const o = b.start + b.header + 8 + i * (b.type === 'stco' ? 4 : 8);
              if (b.type === 'stco') newMoov.writeUInt32BE(newMoov.readUInt32BE(o) + delta, o);
              else newMoov.writeBigUInt64BE(newMoov.readBigUInt64BE(o) + BigInt(delta), o);
            }
          }
        }
      };
      fix(8, newMoov.length);
    }
  } else return null;
  const tmp = file + '.omardm-clap-tmp';
  const fd = fs.openSync(tmp, 'w');
  try {
    await copyRange(file, fd, 0, m.moovBox.start);
    fs.writeSync(fd, newMoov);
    await copyRange(file, fd, m.moovBox.end, m.total);
  } finally { fs.closeSync(fd); }
  const check = readMp4Clap(tmp);
  if (!check || check.w !== crop.w || check.h !== crop.h) {
    try { fs.unlinkSync(tmp); } catch {}
    return null;
  }
  fs.unlinkSync(file); fs.renameSync(tmp, file);
  return { applied: true };
}
function findMkvpropedit(ffmpegPath, opts = {}) {
  const cands = [opts.mkvpropeditPath,
    ffmpegPath && path.join(path.dirname(ffmpegPath), 'mkvpropedit.exe'),
    ffmpegPath && path.join(path.dirname(ffmpegPath), 'mkvpropedit'),
    'mkvpropedit'].filter(Boolean);
  for (const c of cands) {
    try {
      const r = require('child_process').spawnSync(c, ['--version'], { windowsHide: true });
      if (!r.error && r.status === 0) return c;
    } catch {}
  }
  return null;
}
function runTool(bin, args, opts = {}) {
  return new Promise(resolve => {
    let child;
    try { child = spawnTool(bin, args, { windowsHide: true }); }
    catch { return resolve(false); }
    if (opts.registerChild) opts.registerChild(child);
    child.on('error', () => resolve(false));
    child.on('close', code => resolve(code === 0));
    if (child.stdout) child.stdout.resume();
    if (child.stderr) child.stderr.resume();
  });
}
async function applyMkvPixelCrop(ffmpegPath, file, crop, v, opts = {}) {
  const prop = findMkvpropedit(ffmpegPath, opts);
  if (!prop) return null;
  const ext = path.extname(file).toLowerCase();
  let target = file, remuxed = null;
  if (ext !== '.mkv') {
    remuxed = uniqueOutPath(path.dirname(file),
      path.basename(file).replace(/\.[^.]+$/, ''), ` [Cropped ${crop.w}x${crop.h}]`)
      .replace(/\.mp4$/i, '.mkv');
    const ok = await runTool(ffmpegPath, ['-hide_banner', '-nostdin', '-y', '-i', file,
      '-map', '0', '-c', 'copy', remuxed], opts);
    if (!ok) { try { fs.unlinkSync(remuxed); } catch {} return null; }
    target = remuxed;
  }
  const ok = await runTool(prop, [target, '--edit', 'track:v1',
    '--set', 'pixel-crop-top=' + crop.y,
    '--set', 'pixel-crop-bottom=' + (v.height - crop.y - crop.h),
    '--set', 'pixel-crop-left=' + crop.x,
    '--set', 'pixel-crop-right=' + (v.width - crop.x - crop.w)], opts);
  if (!ok) { if (remuxed) try { fs.unlinkSync(remuxed); } catch {} return null; }
  return { applied: true, outPath: target };
}
// Returns {applied,outPath,method} | {already:true} | null.
async function metadataCrop(ffmpegPath, file, crop, v, opts = {}) {
  const ext = path.extname(file).toLowerCase();
  if (['.mp4', '.mov', '.m4v'].includes(ext)) {
    const r = await applyMp4Clap(file, crop, v);
    if (r && r.applied) return { applied: true, outPath: file, method: 'mp4-clap' };
    if (r && r.already) return { already: true };
    // fall through to MKV remux if mkvpropedit exists
  }
  const r = await applyMkvPixelCrop(ffmpegPath, file, crop, v, opts);
  if (r && r.applied) return { applied: true, outPath: r.outPath, method: 'mkv-pixelcrop' };
  return null;
}
const _encoderCache = new Map();
function listEncoders(ffmpegPath) {
  if (_encoderCache.has(ffmpegPath)) return _encoderCache.get(ffmpegPath);
  const p = new Promise(resolve => {
    let out = '', child;
    try { child = spawnTool(ffmpegPath, ['-hide_banner', '-encoders'], { windowsHide: true }); }
    catch { return resolve([]); }
    child.stdout.on('data', c => { out += c.toString(); });
    child.on('error', () => resolve([]));
    child.on('close', () => resolve([...out.matchAll(/^\s*[VAS.][A-Z.]{5}\s+(\S+)/gm)].map(m => m[1])));
  });
  _encoderCache.set(ffmpegPath, p);
  return p;
}

// ffmpeg -progress key=value blocks -> {outTimeSec, speedX, frame}
function parseFfmpegProgress(text) {
  const get = k => {
    const m = new RegExp('^' + k + '=([^\\n]+)$', 'm').exec(String(text || ''));
    return m ? m[1].trim() : '';
  };
  const us = parseFloat(get('out_time_us'));
  const ms = parseFloat(get('out_time_ms')); // ffmpeg quirk: also microseconds
  const speed = parseFloat(get('speed'));
  return {
    outTimeSec: isFinite(us) ? us / 1e6 : (isFinite(ms) ? ms / 1e6 : 0),
    speedX: isFinite(speed) ? speed : 0,
    frame: parseInt(get('frame'), 10) || 0,
    done: get('progress') === 'end',
  };
}

function uniqueOutPath(dir, baseNoExt, suffix) {
  let p = path.join(dir, baseNoExt + suffix + '.mp4');
  for (let n = 2; fs.existsSync(p); n++) p = path.join(dir, `${baseNoExt}${suffix} (${n}).mp4`);
  return p;
}

// Run the transcode. onProgress({pct, speedX, etaSec}) throttled by
// caller. Resolves {outPath, plan, probe}; rejects on failure and
// leaves the source file untouched. opts.registerChild(child) lets
// the manager pause/remove by killing ffmpeg.
async function reencode8k(ffmpegPath, inPath, opts = {}) {
  const probe = await probeFile(ffmpegPath, inPath);
  if (!probe.video) throw new Error('Could not read the downloaded video for re-encoding');
  const v = probe.video;
  const crop = opts.crop && validateCrop(opts.crop, v) ? normalizeCrop(opts.crop, v) : null;
  const cropOnly = !!crop && opts.fpsCap === false;
  const method = opts.cropMethod || 'auto'; // auto|metadata|gpu|cpu
  // 1) Instant container-metadata crop (crop-only; an 8K
  //    re-encode still needs a real transcode to be playable).
  if (cropOnly && method === 'metadata') { // v2.8.8: auto = permanent encode; PotPlayer ignores MP4 clap metadata (verified on Omar's real 4K file: detection 3840x1644 y=252 correct, bars still shown)
    const meta = await metadataCrop(ffmpegPath, inPath, crop, v, opts).catch(() => null);
    if (meta && meta.applied) {
      return { outPath: meta.outPath, probe, outProbe: probe, plan: {
        crop, method: 'metadata', metaMethod: meta.method,
        encoder: 'container metadata (instant, no re-encode)',
        codecLabel: 'metadata crop', fps: v.fps || 0, estBytes: 0,
        suffix: ` [Cropped ${crop.w}x${crop.h}]`,
      } };
    }
    if (method === 'metadata' && !(meta && meta.already))
      throw new Error('Metadata crop not supported for this file/container');
    // already metadata-cropped -> user pressed Crop again:
    // fall through to a permanent encode crop.
  }
  // 2) GPU hevc_amf when output fits RX 5500 (<=4096x2176) and
  //    the encoder exists; 3) CPU libx265 last resort. A GPU
  //    failure retries on CPU instead of failing the download.
  const outW = crop ? crop.w : v.width, outH = crop ? crop.h : v.height;
  const encoders = opts.encoders || await listEncoders(ffmpegPath);
  const attempts = [];
  if (method !== 'cpu' && outW <= 4096 && outH <= 2176 && encoders.includes('hevc_amf'))
    attempts.push('hevc_amf');
  if (method !== 'gpu') attempts.push('libx265');
  if (!attempts.length) attempts.push('libx265');
  let lastErr = null;
  for (const encoder of attempts) {
    try {
      return await runEncode(ffmpegPath, inPath, probe, { ...opts, crop, encoder });
    } catch (e) {
      lastErr = e;
      if (opts.isCancelled && opts.isCancelled()) throw e;
    }
  }
  throw lastErr;
}

async function runEncode(ffmpegPath, inPath, probe, opts = {}) {
  const plan = reencodePlan(probe, opts);
  const dir = path.dirname(inPath);
  const base = path.basename(inPath).replace(/\.[^.]+$/, '');
  const outPath = uniqueOutPath(dir, base, plan.suffix);
  const tmpPath = outPath.replace(/\.mp4$/i, '.omardm-tmp.mp4');
  const args = plan.args.map(a => a === '{IN}' ? inPath : a === '{OUT}' ? tmpPath : a);
  await new Promise((resolve, reject) => {
    let child;
    try { child = spawnTool(ffmpegPath, args, { windowsHide: true }); }
    catch (e) { return reject(new Error('ffmpeg not found: ' + e.message)); }
    if (opts.registerChild) opts.registerChild(child);
    let buf = '', errTail = '';
    child.stdout.on('data', c => {
      buf += c.toString();
      let idx;
      while ((idx = buf.search(/^progress=(continue|end)$/m)) >= 0) {
        const end = buf.indexOf('\n', idx);
        const block = buf.slice(0, end < 0 ? buf.length : end);
        buf = end < 0 ? '' : buf.slice(end + 1);
        const p = parseFfmpegProgress(block);
        if (opts.onProgress && probe.duration > 0) {
          const doneSec = p.frame > 0 ? p.frame / plan.fps : 0;
          const pct = Math.min(100, doneSec / probe.duration * 100);
          const etaSec = p.speedX > 0 && p.frame > 0
            ? Math.max(0, (probe.duration - doneSec) / p.speedX) : null;
          opts.onProgress({ pct, speedX: p.speedX, etaSec, frame: p.frame });
        }
      }
    });
    child.stderr.on('data', c => { errTail = (errTail + c.toString()).slice(-3000); });
    child.on('error', e => reject(new Error('ffmpeg failed: ' + e.message)));
    child.on('close', code => {
      if (code === 0 && fs.existsSync(tmpPath) && fs.statSync(tmpPath).size > 0) return resolve();
      try { fs.unlinkSync(tmpPath); } catch {}
      const line = errTail.split(/\r?\n/).filter(l => l.trim()).pop() || ('ffmpeg exited ' + code);
      reject(new Error('Re-encode failed: ' + line.slice(0, 220)));
    });
  });
  const outProbe = await probeFile(ffmpegPath, tmpPath);
  const cropOk = plan.crop && outProbe.video && outProbe.video.codec === 'hevc' &&
    Math.abs(outProbe.video.width - plan.crop.w) <= 2 &&
    Math.abs(outProbe.video.height - plan.crop.h) <= 2;
  if (plan.crop ? !cropOk : !isPlayable8k(outProbe.video)) {
    try { fs.unlinkSync(tmpPath); } catch {}
    const v = outProbe.video;
    throw new Error((plan.crop ? 'Cropped file did not verify as ' + plan.crop.w + 'x' + plan.crop.h + ' H.265'
      : 'Re-encoded file did not verify as 8K <=30fps H.264/H.265') +
      (v ? ` (got ${v.width}x${v.height} ${v.fps}fps ${v.codec})` : ''));
  }
  fs.renameSync(tmpPath, outPath);
  return { outPath, plan, probe, outProbe };
}

module.exports = {
  TARGET_SHORT_SIDE, MAX_FPS,
  parseProbe, probeFile, shortSide, isPlayable8k, needsReencode,
  targetFps, is10bit, reencodePlan, parseFfmpegProgress, reencode8k,
  normalizeCrop, validateCrop, parseCropdetect, consensusCrop, sampleTimes, detectBlackBars,
  metadataCrop, readMp4Clap, applyMp4Clap, listEncoders, analyzeGrayFrames,
};
