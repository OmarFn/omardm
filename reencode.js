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
  const videoArgs = ['-c:v', 'libx265', '-preset', 'veryfast', '-crf', '22',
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
    fps, codecLabel, tenBit, encoder: 'libx265 (CPU)', crf: 22,
    maxrateKbps, estBytes,
    encoderNote: 'CPU libx265 — RX 5500 GPU HEVC encode max 4K, 8K cannot use GPU',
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
// Consensus across sampled frames: the modal crop must appear in a
// majority of samples, so one dark scene cannot fake bars. Returns
// the crop, or null when there are no (consistent) bars.
function consensusCrop(samples, v) {
  const valid = (samples || []).filter(c => validateCrop(c, v)).map(c => normalizeCrop(c, v));
  if (!valid.length) return null;
  const counts = new Map();
  for (const c of valid) {
    const k = `${c.w}:${c.h}:${c.x}:${c.y}`;
    counts.set(k, { c, n: (counts.get(k)?.n || 0) + 1 });
  }
  const best = [...counts.values()].sort((a, b) => b.n - a.n)[0];
  const total = (samples || []).length;
  return best.n * 2 > total ? best.c : null;
}
function sampleTimes(duration) {
  const d = +duration || 0;
  if (d <= 0) return [0];
  return [0.1, 0.3, 0.5, 0.7, 0.9].map(f => Math.max(0, Math.min(d - 1, d * f)));
}
// Sample frames across the file and run cropdetect on each.
// Resolves crop|null; never rejects (detection failure = no crop,
// original kept — caller says so truthfully).
async function detectBlackBars(ffmpegPath, file, probe, opts = {}) {
  const v = probe && probe.video;
  if (!v) return null;
  const perSample = [];
  for (const at of sampleTimes(probe.duration)) {
    const text = await new Promise(resolve => {
      let err = '', child;
      try {
        child = spawnTool(ffmpegPath,
          ['-hide_banner', '-nostdin', '-ss', String(at), '-i', file,
           '-frames:v', '24', '-vf', 'cropdetect=limit=32:round=2:reset=0',
           '-an', '-f', 'null', '-'], { windowsHide: true });
      } catch { return resolve(''); }
      if (opts.registerChild) opts.registerChild(child);
      const timer = setTimeout(() => { try { child.kill(); } catch {} }, 90000);
      if (timer.unref) timer.unref();
      child.stderr.on('data', c => { err += c.toString(); });
      child.on('error', () => { clearTimeout(timer); resolve(''); });
      child.on('close', () => { clearTimeout(timer); resolve(err); });
    });
    // Last cropdetect line of the sample = settled value for it.
    const found = parseCropdetect(text);
    perSample.push(found.length ? found[found.length - 1] : null);
    if (opts.isCancelled && opts.isCancelled()) return null;
  }
  return consensusCrop(perSample, v); // nulls count against consensus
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
      // progress blocks end with progress=continue|end
      let idx;
      while ((idx = buf.search(/^progress=(continue|end)$/m)) >= 0) {
        const end = buf.indexOf('\n', idx);
        const block = buf.slice(0, end < 0 ? buf.length : end);
        buf = end < 0 ? '' : buf.slice(end + 1);
        const p = parseFfmpegProgress(block);
        if (opts.onProgress && probe.duration > 0) {
          // Frame count, not out_time: copied audio packets run
          // ahead of the buffered video encoder and would make
          // the bar jump then fall back.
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
  // Verify the result before replacing source: cropped output must
  // match the crop exactly (H.265); plain 8K must verify playable.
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
};
