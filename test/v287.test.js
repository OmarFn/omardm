'use strict';
// v2.8.7: real-file black bars encode above pure black, single
// cropdetect limit missed them. Per-row colour analysis:
// neutral near-black bars vs saturated dark-blue content.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { detectBlackBars, probeFile, analyzeGrayFrames } = require('../reencode');

assert.strictEqual(JSON.parse(fs.readFileSync('package.json', 'utf8')).version, '2.8.7');
assert.ok(fs.readFileSync('reencode.js', 'utf8').includes('analyzeGrayFrames'));

// Pure unit: rgb frame, neutral bars, dark-blue content.
{
  const w = 320, h = 180, f = Buffer.alloc(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 3;
    if (y < 22 || y >= h - 22) { f[o] = f[o + 1] = f[o + 2] = 24; } // gray bars
    else { f[o] = 5; f[o + 1] = 15; f[o + 2] = 58; } // dark blue
  }
  const crop = analyzeGrayFrames([f], w, h, { width: 1280, height: 720 });
  assert.ok(crop && Math.abs(crop.h - 544) <= 8 && Math.abs(crop.y - 88) <= 4, JSON.stringify(crop));
}

function findFfmpeg() {
  for (const c of [process.env.OMARDM_FFMPEG, 'ffmpeg']) {
    if (!c) continue;
    try { execFileSync(c, ['-version'], { stdio: 'ignore' }); return c; } catch {}
  }
  return null;
}
const FFMPEG = findFfmpeg();
if (!FFMPEG) { console.log('SKIP v287 ffmpeg e2e; PASS v287 wiring'); process.exit(0); }

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'v287-'));
  const make = (name, src, vf) => {
    const out = path.join(dir, name);
    execFileSync(FFMPEG, ['-y', '-v', 'error', '-f', 'lavfi', '-i', src,
      '-vf', vf, '-c:v', 'libvpx-vp9', '-b:v', '600k', out]);
    return out;
  };
  const stage = 'color=c=0x050f3a:s=1280x544:r=5:d=4,drawbox=x=100:y=200:w=40:h=40:color=white:t=fill,drawbox=x=1150:y=20:w=90:h=50:color=orange:t=fill';
  const cases = [
    // bars not pure black + noise + logo corner
    [make('gray.webm', stage, 'pad=1280:720:0:88:0x222222,format=yuv420p,noise=alls=6:allf=t'), { h: 544, y: 88 }],
    // pure black limited-range bars
    [make('black.webm', stage, 'pad=1280:720:0:88:black,format=yuv420p'), { h: 544, y: 88 }],
    // no bars
    [make('none.webm', 'color=c=0x050f3a:s=1280x720:r=5:d=3,drawbox=x=100:y=200:w=40:h=40:color=white:t=fill', 'format=yuv420p'), null],
    // pillarbox
    [make('pillar.webm', 'color=c=0x103010:s=960x720:r=5:d=3,drawbox=x=100:y=200:w=40:h=40:color=white:t=fill', 'pad=1280:720:160:0:0x1c1c1c,format=yuv420p'), { w: 960, x: 160 }],
  ];
  for (const [file, expect] of cases) {
    const probe = await probeFile(FFMPEG, file);
    const crop = await detectBlackBars(FFMPEG, file, probe);
    if (!expect) assert.strictEqual(crop, null, file + ' should have no crop, got ' + JSON.stringify(crop));
    else {
      assert.ok(crop, file + ' crop not found');
      if (expect.h) assert.ok(Math.abs(crop.h - expect.h) <= 8 && Math.abs(crop.y - expect.y) <= 6, JSON.stringify(crop));
      if (expect.w) assert.ok(Math.abs(crop.w - expect.w) <= 8 && Math.abs(crop.x - expect.x) <= 6, JSON.stringify(crop));
    }
  }
  console.log('PASS v287 row-colour black-bar detection (gray/black/no-bars/pillarbox)');
})().catch(e => { console.error(e); process.exit(1); });
