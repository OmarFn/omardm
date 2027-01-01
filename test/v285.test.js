'use strict';
const assert = require('assert'); const fs = require('fs'); const os = require('os');
const path = require('path'); const { execFileSync, spawnSync } = require('child_process');
const core = require('../core'); const { YoutubeManager } = require('../youtube');

// 1) default ON + migration turns it on once for pre-v5 settings,
//    and a later deliberate OFF (settingsVersion 5) sticks.
assert.strictEqual(core.DEFAULT_SETTINGS.blackBarCrop, true);
assert.strictEqual(core.DEFAULT_SETTINGS.settingsVersion, 5);
const old = core.migrateSettings({ settingsVersion: 4, blackBarCrop: false, connections: 8 });
assert.strictEqual(old.blackBarCrop, true, 'existing untouched settings migrated ON');
assert.strictEqual(old.settingsVersion, 5);
const off = core.migrateSettings({ settingsVersion: 5, blackBarCrop: false });
assert.strictEqual(off.blackBarCrop, false, 'deliberate off after migration sticks');
assert.strictEqual(new YoutubeManager({}).blackBarCrop, true, 'manager defaults ON');
assert.strictEqual(new YoutubeManager({ blackBarCrop: false }).blackBarCrop, false);

// 2) wiring: button, IPC, preload, visible Settings label, never-silent notes
const idx = fs.readFileSync('index.html', 'utf8'), ren = fs.readFileSync('renderer.js', 'utf8');
const yt = fs.readFileSync('youtube.js', 'utf8'), main = fs.readFileSync('main.js', 'utf8');
const pre = fs.readFileSync('preload.js', 'utf8');
assert.ok(idx.includes('ON by default') && idx.includes('Crop black bars'));
assert.ok(ren.includes("mk('crop', 'Crop black bars')") && ren.includes('cropBlackBars'));
assert.ok(ren.includes('not run yet'), 'old completed rows show outcome, never silent');
assert.ok(main.includes("ipcMain.handle('dl:cropBlackBars'") && pre.includes('cropBlackBars'));
for (const s of ['skipped (turned off in Settings)', 'skipped (ffmpeg not found',
                 'skipped (playlist)', 'skipped (audio only)', 'no black bars detected'])
  assert.ok(yt.includes(s), 'outcome note: ' + s);
assert.strictEqual(JSON.parse(fs.readFileSync('package.json', 'utf8')).version, '2.8.8');
assert.ok(main.includes("const VERSION = '2.8.8'"));
assert.strictEqual(JSON.parse(fs.readFileSync('extension/manifest.json', 'utf8')).version, '2.8.8');
const nsi = fs.readFileSync('installer-2.8.8.nsi', 'utf8');
assert.ok(nsi.includes('OmarDM-Setup-2.8.8.exe') && nsi.includes('MD Omar Faruque'));

// 3) real ffmpeg: crop a completed letterboxed VP9-in-mp4-style file
//    in place via the button path; no-bar file stays untouched.
//    Skips gracefully when no usable ffmpeg is present (e.g. a CI
//    runner before bin/ffmpeg.exe is fetched): sections 1-2 above
//    have already run, so only this e2e part is skipped.
function findFfmpeg() {
  const bundled = path.join(__dirname, '..', 'bin', 'ffmpeg.exe');
  const candidates = process.env.OMARDM_FFMPEG
    ? [process.env.OMARDM_FFMPEG]
    : [...(fs.existsSync(bundled) ? [bundled] : []), 'ffmpeg'];
  for (const c of candidates) {
    const v = spawnSync(c, ['-hide_banner', '-version'], { encoding: 'utf8' });
    if (v.error || v.status !== 0) continue;
    const enc = spawnSync(c, ['-hide_banner', '-encoders'], { encoding: 'utf8' });
    const list = (enc.stdout || '') + (enc.stderr || '');
    if (['libvpx-vp9', 'libx264', 'libx265', 'aac'].every(e => list.includes(e))) return c;
  }
  return null;
}
const FFMPEG = findFfmpeg();
if (!FFMPEG) {
  console.log('SKIP v285 ffmpeg e2e (no usable ffmpeg found); PASS v285 crop default-on + wiring');
} else (async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omardm285-'));
  const mk = (name, vf, codec) => {
    const f = path.join(dir, name);
    execFileSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi',
      '-i', 'testsrc2=size=640x360:rate=24:duration=3', '-f', 'lavfi',
      '-i', 'sine=frequency=440:duration=3', '-vf', vf, '-c:v', codec,
      ...(codec === 'libvpx-vp9' ? ['-b:v', '800k', '-deadline', 'realtime'] : []),
      '-c:a', 'aac', '-shortest', '-y', f]);
    return f;
  };
  const mgr = new YoutubeManager({ ffmpegPath: FFMPEG, defaultDir: dir, autoChecksum: false });
  const addDone = file => {
    const it = mgr.add('https://www.youtube.com/watch?v=pAlApw8X9Vw', { quality: 'h2160' });
    const item = mgr.items.get(it.id);
    if (item.child) { try { item.child.kill(); } catch {} item.child = null; }
    Object.assign(item, { status: 'completed', filepath: file, filename: path.basename(file),
      total: fs.statSync(file).size, downloaded: fs.statSync(file).size, cropNote: '' });
    return item;
  };
  // letterboxed VP9 (Omar's case: 2160p VP9 mp4, bars top/bottom)
  const barred = mk('barred.mp4', 'pad=640:480:0:60:black', 'libvpx-vp9');
  const a = addDone(barred);
  assert.strictEqual(a.cropWanted, true, 'new video download wants crop by default');
  const ra = await mgr.cropBlackBars(a.id);
  assert.strictEqual(ra.status, 'completed');
  assert.ok(/Black bars cropped to 640x360/.test(ra.cropNote), ra.cropNote);
  assert.ok(/H\.265 re-encode/.test(ra.cropNote), 'permanent crop (PotPlayer ignores clap): ' + ra.cropNote);
  assert.notStrictEqual(ra.filepath, barred, 'permanent crop writes cropped file');
  // no bars: untouched + truthful note
  const plain = mk('plain.mp4', 'null', 'libx264');
  const b = addDone(plain); const sizeBefore = fs.statSync(plain).size;
  const rb = await mgr.cropBlackBars(b.id);
  assert.strictEqual(rb.status, 'completed');
  assert.ok(/no black bars detected/.test(rb.cropNote), rb.cropNote);
  assert.strictEqual(rb.filepath, plain); assert.strictEqual(fs.statSync(plain).size, sizeBefore);
  clearInterval(mgr._schedTick);
  console.log('PASS v285 crop default-on + completed-row crop + never silent');
})().catch(e => { console.error(e); process.exit(1); });
