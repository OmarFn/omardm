'use strict';
const assert = require('assert'); const fs = require('fs'); const os = require('os');
const path = require('path'); const { execFileSync, spawnSync } = require('child_process');
const re = require('../reencode'); const { YoutubeManager } = require('../youtube');

// 1) consensus: dark/full samples don't veto; clustering tolerates jitter
const V = { width: 3840, height: 2160 };
const bar = { w: 3840, h: 1632, x: 0, y: 264 };
assert.deepStrictEqual(re.consensusCrop(
  [bar, bar, { w: 3840, h: 1640, x: 0, y: 260 }, null, { w: 3840, h: 2160, x: 0, y: 0 },
   { w: 800, h: 400, x: 1500, y: 800 }], V), bar, 'dark samples must not veto real bars');
assert.strictEqual(re.consensusCrop([bar, bar], V), null, 'needs >=3 votes');
assert.strictEqual(re.sampleTimes(100).length, 10, 'more samples');

// 2) encoder plans: GPU hevc_amf <=4K, CPU libx265 labelled last resort
const probe4k = { duration: 60, bitrateKbps: 20000, audioCodec: 'aac',
  video: { codec: 'vp9', width: 3840, height: 2160, fps: 24, pixFmt: 'yuv420p', hdr: false } };
const gpu = re.reencodePlan(probe4k, { crop: bar, fpsCap: false, encoder: 'hevc_amf' });
assert.strictEqual(gpu.method, 'gpu');
assert.ok(gpu.args.join(' ').includes('-c:v hevc_amf'));
assert.ok(gpu.encoder.includes('GPU'));
const cpu = re.reencodePlan(probe4k, { crop: bar, fpsCap: false, encoder: 'libx265' });
assert.strictEqual(cpu.method, 'cpu');
assert.ok(cpu.encoder.includes('last resort'));
const gpu8k = re.reencodePlan({ ...probe4k, video: { ...probe4k.video, width: 7680, height: 4320 } },
  { crop: { w: 7680, h: 3200, x: 0, y: 560 }, fpsCap: true, encoder: 'hevc_amf' });
assert.strictEqual(gpu8k.method, 'cpu', 'AMF cannot encode 8K output');

// 3) wiring + version
const yt = fs.readFileSync('youtube.js', 'utf8'), idx = fs.readFileSync('index.html', 'utf8');
assert.ok(yt.includes('instant container metadata') && yt.includes('permanent GPU/CPU'));
assert.ok(idx.includes('fastest path first') && idx.includes('hevc_amf'));
assert.strictEqual(JSON.parse(fs.readFileSync('package.json', 'utf8')).version, '2.8.6');
assert.ok(fs.readFileSync('main.js', 'utf8').includes("const VERSION = '2.8.6'"));
assert.strictEqual(JSON.parse(fs.readFileSync('extension/manifest.json', 'utf8')).version, '2.8.6');
const nsi = fs.readFileSync('installer-2.8.6.nsi', 'utf8');
assert.ok(nsi.includes('OmarDM-Setup-2.8.6.exe') && nsi.includes('MD Omar Faruque'));
const src = fs.readFileSync('reencode.js', 'utf8');
assert.ok(src.includes('cropdetect=limit=16:round=2:reset=1:mode=black'), 'dark-blue-safe cropdetect');

// 4) real ffmpeg: dark-blue stage letterbox (Omar's screenshot case).
//    limit=32 ate the dark-blue content and found nothing.
function findFfmpeg() {
  const bundled = path.join(__dirname, '..', 'bin', 'ffmpeg.exe');
  const cands = process.env.OMARDM_FFMPEG ? [process.env.OMARDM_FFMPEG]
    : [...(fs.existsSync(bundled) ? [bundled] : []), 'ffmpeg'];
  for (const c of cands) {
    const v = spawnSync(c, ['-hide_banner', '-version'], { encoding: 'utf8' });
    if (v.error || v.status !== 0) continue;
    const enc = spawnSync(c, ['-hide_banner', '-encoders'], { encoding: 'utf8' });
    if (['libx264', 'libx265', 'aac'].every(e => ((enc.stdout || '') + (enc.stderr || '')).includes(e))) return c;
  }
  return null;
}
const FFMPEG = findFfmpeg();
if (!FFMPEG) console.log('SKIP v286 ffmpeg e2e; PASS v286 cropdetect+fastest-path wiring');
else (async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omardm286-'));
  const file = path.join(dir, 'stage.mp4');
  execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi',
    '-i', 'color=c=0x050f3a:size=1280x544:rate=24:duration=4,pad=1280:720:0:88:black,' +
          'drawbox=x=200:y=300:w=120:h=120:color=0x2244ff:t=fill',
    '-f', 'lavfi', '-i', 'sine=frequency=440:duration=4',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
    '-movflags', '+faststart', '-shortest', '-y', file]);
  const probe = await re.probeFile(FFMPEG, file);
  const crop = await re.detectBlackBars(FFMPEG, file, probe);
  assert.deepStrictEqual(crop, { w: 1280, h: 544, x: 0, y: 88 }, 'dark-blue bars detected');
  // completed-row button path: instant metadata crop, no re-encode
  const mgr = new YoutubeManager({ ffmpegPath: FFMPEG, defaultDir: dir, autoChecksum: false });
  const it = mgr.add('https://www.youtube.com/watch?v=pAlApw8X9Vw', { quality: 'h2160' });
  const item = mgr.items.get(it.id);
  if (item.child) { try { item.child.kill(); } catch {} item.child = null; }
  Object.assign(item, { status: 'completed', filepath: file, filename: 'stage.mp4',
    total: fs.statSync(file).size, downloaded: fs.statSync(file).size, cropNote: '' });
  const t0 = Date.now();
  const r1 = await mgr.cropBlackBars(item.id);
  assert.strictEqual(r1.status, 'completed');
  assert.ok(/instant container metadata/.test(r1.cropNote), r1.cropNote);
  assert.strictEqual(r1.filepath, file, 'metadata crop in place');
  assert.ok(Date.now() - t0 < 20000, 'metadata crop is instant, not encode-time');
  assert.deepStrictEqual(re.readMp4Clap(file).w, 1280);
  assert.strictEqual(re.readMp4Clap(file).h, 544);
  execFileSync(FFMPEG, ['-hide_banner', '-v', 'error', '-i', file, '-f', 'null', '-']); // still decodes
  // press again: permanent encode crop; fake AMF fails -> CPU fallback
  const out = await re.reencode8k(FFMPEG, file,
    { crop, fpsCap: false, encoders: ['hevc_amf', 'libx265'] });
  assert.ok(['gpu', 'cpu'].includes(out.plan.method), out.plan.method);
  const op = await re.probeFile(FFMPEG, out.outPath);
  assert.strictEqual(op.video.width, 1280); assert.strictEqual(op.video.height, 544);
  assert.strictEqual(op.video.codec, 'hevc');
  clearInterval(mgr._schedTick);
  console.log('PASS v286 dark-blue cropdetect + metadata/GPU/CPU fastest path');
})().catch(e => { console.error(e); process.exit(1); });
