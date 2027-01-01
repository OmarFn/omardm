'use strict';
// v2.6.0: 8K60 AV1/VP9 re-encode to 8K30 H.264/H.265 (Omar asked
// for a real re-encode after v2.5.0 selection left 60fps AV1).
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const re = require('../reencode');
const { parseFormats, YoutubeManager } = require('../youtube');
const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

// Probe parsing (ffmpeg -i stderr shape)
const probe = re.parseProbe([
  '  Duration: 00:04:32.50, start: 0.000000, bitrate: 25000 kb/s',
  '  Stream #0:0[0x1](und): Video: av1 (Main) (av01 / 0x31307661), yuv420p(tv, bt709), 7680x4320 [SAR 1:1 DAR 16:9], 24000 kb/s, 60 fps, 60 tbr, 15360 tbn (default)',
  '  Stream #0:1[0x2](und): Audio: opus, 48000 Hz, stereo, fltp, 160 kb/s (default)',
].join('\n'));
assert.strictEqual(probe.duration, 272.5);
assert.deepStrictEqual(
  [probe.video.codec, probe.video.width, probe.video.height, probe.video.fps, probe.audioCodec],
  ['av1', 7680, 4320, 60, 'opus']);
assert.strictEqual(re.needsReencode(probe.video), true);
assert.strictEqual(re.isPlayable8k({ codec: 'h264', width: 7680, height: 4320, fps: 30 }), true);
assert.strictEqual(re.needsReencode({ codec: 'h264', width: 7680, height: 4320, fps: 30 }), false);
assert.strictEqual(re.needsReencode({ codec: 'av1', width: 3840, height: 2160, fps: 60 }), false, 'below 8K untouched');
assert.strictEqual(re.needsReencode({ codec: 'av1', width: 7680, height: 4320, fps: 30 }), true, '8K30 AV1 still re-encodes');

// fps targets: even drop, keep <=30, cap the rest
assert.strictEqual(re.targetFps(60), 30);
assert.strictEqual(re.targetFps(59.94), 29.97);
assert.strictEqual(re.targetFps(48), 24);
assert.strictEqual(re.targetFps(50), 25);
assert.strictEqual(re.targetFps(24), 24);
assert.strictEqual(re.targetFps(120), 30);
assert.strictEqual(re.targetFps(0), 30);

// Plan: 8K60 AV1 + Opus -> 8K30 libx265 CRF17, AAC, faststart, no scale
const plan = re.reencodePlan(probe);
assert.strictEqual(plan.fps, 30);
assert.strictEqual(plan.codecLabel, 'H.265');
assert.strictEqual(plan.suffix, ' [8K30 H.265]');
const args = plan.args.join(' ');
assert.ok(args.includes('-vf fps=30 '), args);
assert.ok(args.includes('-c:v libx265 -preset veryfast -crf 22'), args);
assert.ok(args.includes('-profile:v main -tag:v hvc1'), args);
assert.ok(args.includes('-c:a aac -b:a 320k'), args);
assert.ok(args.includes('-movflags +faststart'), args);
assert.ok(!args.includes('scale='), '8K resolution kept, no downscale');

// HDR/10-bit -> H.265 Main10, AAC copied, 12K scaled to 8K
const hdr = re.reencodePlan({
  duration: 60, audioCodec: 'aac',
  video: { codec: 'av1', pixFmt: 'yuv420p10le', width: 11520, height: 6480, fps: 60, hdr: true },
});
assert.strictEqual(hdr.codecLabel, 'H.265');
assert.ok(hdr.args.join(' ').includes('libx265'));
assert.ok(hdr.args.join(' ').includes('main10'));
assert.ok(hdr.args.join(' ').includes('scale=7680:-2'));
assert.ok(hdr.args.join(' ').includes('-c:a copy'));

// Progress parsing
const pr = re.parseFfmpegProgress('frame=900\nout_time_us=30000000\nspeed=0.5x\nprogress=continue\n');
assert.deepStrictEqual([pr.frame, pr.outTimeSec, pr.speedX, pr.done], [900, 30, 0.5, false]);

// Format list: only 8K60 AV1 (screenshot case) -> Reencode label,
// Best follows, plain entry untouched
const audio = { format_id: '251', vcodec: 'none', acodec: 'opus', abr: 160, filesize: 2_000_000 };
const only60 = parseFormats({ title: 'Ranjithame', formats: [
  { format_id: '571', width: 7680, height: 4320, vcodec: 'av01.0.13M.08', acodec: 'none', fps: 60, tbr: 25000, filesize: 927_000_000 },
  { format_id: '313', width: 3840, height: 2160, vcodec: 'vp09', acodec: 'none', fps: 60, filesize: 300_000_000 },
  audio,
]});
assert.strictEqual(only60.qualities[0].label, '4320p (8K) Re-encode (PC playable) H.265 · 60fps AV1 → 30fps H.265');
assert.strictEqual(only60.qualities[0].reencode, true);
assert.strictEqual(only60.qualities[0].pcPlayable, false);
assert.ok(/re-encodes it to 8K 30fps H\.265/.test(only60.qualities[0].note));
assert.strictEqual(only60.qualities[2].label, 'Best quality (8K PC Reencode)');
// Source pick for re-encode = highest bitrate 8K, not lightest codec
const both = parseFormats({ title: 'both', formats: [
  { format_id: '571', width: 7680, height: 4320, vcodec: 'av01', acodec: 'none', fps: 60, tbr: 80000, filesize: 900_000_000 },
  { format_id: '272', width: 7680, height: 4320, vcodec: 'vp09', acodec: 'none', fps: 60, tbr: 60000, filesize: 700_000_000 },
  audio,
]});
assert.strictEqual(both.qualities[0].id, 'pc8k-f571', 'AV1 higher-bitrate source wins for re-encode');
// Playable 8K30 H.264 still needs no re-encode
const playable = parseFormats({ title: 'p', formats: [
  { format_id: 'h1', width: 7680, height: 4320, vcodec: 'avc1', acodec: 'none', fps: 30, filesize: 500_000_000 },
  audio,
]});
assert.strictEqual(playable.qualities[0].label, '4320p (8K) PC Playable · 30fps H.264');
assert.strictEqual(playable.qualities[0].reencode, false);

// Integration: fake yt-dlp + fake ffmpeg through YoutubeManager.
// Download completes -> reencoding -> verified output replaces source.
(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'omardm-v26-'));
  const fakeYt = path.join(tmp, 'fake-yt-dlp.js');
  fs.writeFileSync(fakeYt, `#!/usr/bin/env node
const fs=require('fs'),path=require('path');
const a=process.argv.slice(2);
const dir=a[a.indexOf('-P')+1];
const f=path.join(dir,'Song [abc].mp4');
fs.writeFileSync(f,Buffer.alloc(100000,1));
console.log('OMARDM|100000|100000|100000|1000000|0');
console.log('OMARDM_FILE:'+f);
`);
  const fakeFf = path.join(tmp, 'fake-ffmpeg.js');
  fs.writeFileSync(fakeFf, `#!/usr/bin/env node
const fs=require('fs');
const a=process.argv.slice(2);
if (a.length===3 && a[1]==='-i') { // probe
  const tmpOut=a[2].includes('omardm-tmp');
  console.error('  Duration: 00:01:00.00, start: 0.000000, bitrate: 25000 kb/s');
  console.error(tmpOut
    ? '  Stream #0:0: Video: h264 (High), yuv420p, 7680x4320, 20000 kb/s, 30 fps, 30 tbr'
    : '  Stream #0:0: Video: av1 (Main), yuv420p, 7680x4320, 24000 kb/s, 60 fps, 60 tbr');
  console.error('  Stream #0:1: Audio: opus, 48000 Hz, stereo, 160 kb/s');
  process.exit(1);
}
const out=a[a.length-1];
if (!a.join(' ').includes('libx265') || !a.join(' ').includes('fps=30')) process.exit(3);
fs.writeFileSync(out,Buffer.alloc(80000,2));
console.log('frame=1800\\nout_time_us=60000000\\nspeed=0.5x\\nprogress=end');
`);
  fs.chmodSync(fakeYt, 0o755); fs.chmodSync(fakeFf, 0o755);
  const yt = new YoutubeManager({ ytdlpPath: fakeYt, ffmpegPath: fakeFf, defaultDir: tmp, autoChecksum: false });
  const statuses = [];
  yt.on('update', list => { if (list[0]) statuses.push(list[0].status); });
  const done = new Promise((resolve, reject) => {
    yt.on('completed', resolve);
    yt.on('failed', i => reject(new Error(i.error)));
    setTimeout(() => reject(new Error('timeout')), 15000).unref();
  });
  yt.add('https://www.youtube.com/watch?v=abc123', { quality: 'best', label: 'Best quality (8K PC Reencode)' });
  const item = await done;
  assert.strictEqual(item.status, 'completed');
  assert.ok(item.filename.endsWith('[8K30 H.265].mp4'), item.filename);
  assert.ok(fs.existsSync(item.filepath), 'reencoded file exists');
  assert.ok(!fs.existsSync(path.join(tmp, 'Song [abc].mp4')), '8K60 source replaced');
  assert.strictEqual(item.qualityLabel, '4320p (8K) 30fps H.265 reencoded');
  assert.ok(statuses.includes('reencoding'), 'reencoding status shown: ' + statuses.join(','));

  // Version + publisher on every surface
  const pkg = JSON.parse(read('package.json'));
  assert.strictEqual(pkg.version, '2.8.8');
  assert.strictEqual(pkg.author, 'MD Omar Faruque');
  assert.ok(pkg.scripts.test.includes('test/v26.test.js'));
  assert.ok(read('main.js').includes("const VERSION = '2.8.8'"));
  assert.strictEqual(JSON.parse(read('extension/manifest.json')).version, '2.8.8');
  const nsi = read('installer-2.8.8.nsi');
  assert.ok(nsi.includes('OmarDM-Setup-2.8.8.exe'));
  assert.ok(nsi.includes('OmarDM-Extension-2.8.8.zip'));
  assert.ok(nsi.includes('"Publisher" "MD Omar Faruque"'));
  assert.ok(read('electron-builder.yml').includes('- reencode.js'));
  assert.ok(read('renderer.js').includes("'reencoding'"));
  console.log('v26.test.js OK');
})().catch(e => { console.error(e); process.exit(1); });
