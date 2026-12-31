'use strict';
// v2.5.0: 8K PC-compatible format selection for Omar's PC
// (Ryzen 5 PRO 4650G + RX 5500 8GB, 32GB RAM): keep 8K resolution,
// prefer fps<=30 and H.264/H.265, highest bitrate inside that tier.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const { parseFormats, formatSelector, codecOf, pickPc8k, isPcPlayable, PC_PROFILE } =
  require('../youtube');
const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

assert.strictEqual(PC_PROFILE.targetShortSide, 4320);
assert.strictEqual(PC_PROFILE.maxPlayableFps, 30);
assert.strictEqual(codecOf('avc1.640034').key, 'h264');
assert.strictEqual(codecOf('hev1.1.6').key, 'h265');
assert.strictEqual(codecOf('hvc1.1.6').key, 'h265');
assert.strictEqual(codecOf('vp09.00.62.08').key, 'vp9');
assert.strictEqual(codecOf('av01.0.13M.08').key, 'av1');
assert.ok(codecOf('avc1').rank < codecOf('hev1').rank);
assert.ok(codecOf('hev1').rank < codecOf('vp09').rank);
assert.ok(codecOf('vp09').rank < codecOf('av01').rank);

const audio = { format_id: '251', vcodec: 'none', acodec: 'opus', abr: 160, filesize: 2_000_000 };
// Full ladder: 8K60 AV1/VP9, 8K30 H.265, 8K30 H.264 (low+high bitrate),
// 8K24 H.264 very high bitrate, 4K60 VP9.
const info = parseFormats({ title: '8K ladder', formats: [
  { format_id: '571', width: 7680, height: 4320, vcodec: 'av01.0.13M.08', acodec: 'none', fps: 60, tbr: 80000, filesize: 900_000_000 },
  { format_id: '272', width: 7680, height: 4320, vcodec: 'vp09.00.62.08', acodec: 'none', fps: 60, tbr: 60000, filesize: 700_000_000 },
  { format_id: 'h265-30', width: 7680, height: 4320, vcodec: 'hev1.1.6', acodec: 'none', fps: 30, tbr: 45000, filesize: 500_000_000 },
  { format_id: 'h264-30-low', width: 7680, height: 4320, vcodec: 'avc1.640034', acodec: 'none', fps: 30, tbr: 30000, filesize: 350_000_000 },
  { format_id: 'h264-30', width: 7680, height: 4320, vcodec: 'avc1.640034', acodec: 'none', fps: 30, tbr: 50000, filesize: 550_000_000 },
  { format_id: 'h264-24', width: 7680, height: 4320, vcodec: 'avc1', acodec: 'none', fps: 24, tbr: 90000, filesize: 800_000_000 },
  { format_id: '313', width: 3840, height: 2160, vcodec: 'vp09', acodec: 'none', fps: 60, tbr: 20000, filesize: 300_000_000 },
  audio,
]});
const pc = info.qualities[0];
assert.strictEqual(pc.id, 'pc8k-fh264-30', '8K30 H.264 highest-bitrate wins');
assert.strictEqual(pc.label, '4320p (8K) PC Playable · 30fps H.264');
assert.strictEqual(pc.width, 7680); assert.strictEqual(pc.height, 4320);
assert.strictEqual(pc.fps, 30); assert.strictEqual(pc.codec, 'h264');
assert.strictEqual(pc.pcPlayable, true);
assert.strictEqual(pc.size, 552_000_000); // + best audio
assert.ok(/no 8K hardware decode/.test(pc.note));
assert.strictEqual(info.pc8k.id, pc.id);
// Best quality follows the PC pick when 8K exists
assert.strictEqual(info.qualities[2].id, 'best');
assert.strictEqual(info.qualities[2].label, 'Best quality (8K PC Playable)');
assert.strictEqual(info.qualities[2].size, pc.size);
// Plain entries still offer the untouched 8K60 AV1 and 4K60
assert.ok(info.qualities.some(q => q.id === 'f571' && q.label === '4320p (8K) 60fps AV1'));
assert.ok(info.qualities.some(q => q.id === 'f313' && q.label === '2160p (4K) 60fps VP9'));
assert.strictEqual(info.qualities[info.qualities.length - 1].id, 'audio');

// Codec outranks exact fps inside <=30: 8K24 H.264 beats 8K30 AV1
const tier = parseFormats({ title: 'tier', formats: [
  { format_id: 'av1-30', width: 7680, height: 4320, vcodec: 'av01', acodec: 'none', fps: 30, tbr: 90000, filesize: 900_000_000 },
  { format_id: 'h264-24', width: 7680, height: 4320, vcodec: 'avc1', acodec: 'none', fps: 24, tbr: 40000, filesize: 400_000_000 },
  audio,
]});
assert.strictEqual(tier.qualities[0].id, 'pc8k-fh264-24');
assert.strictEqual(tier.qualities[0].pcPlayable, true);

// H.265 30fps alone is Playable; VP9/AV1 30fps is only Best-effort
const h265 = parseFormats({ title: 'h265', formats: [
  { format_id: 'x1', width: 7680, height: 4320, vcodec: 'hvc1', acodec: 'none', fps: 30, filesize: 500_000_000 }, audio]});
assert.strictEqual(h265.qualities[0].label, '4320p (8K) PC Playable · 30fps H.265');
const av1 = parseFormats({ title: 'av1', formats: [
  { format_id: 'x2', width: 7680, height: 4320, vcodec: 'av01', acodec: 'none', fps: 30, filesize: 500_000_000 }, audio]});
assert.strictEqual(av1.qualities[0].label, '4320p (8K) Re-encode (PC playable) H.265 · 30fps AV1 → 30fps H.265');
assert.strictEqual(av1.qualities[0].pcPlayable, false);

// Only 8K60 exists (typical YouTube): v2.6.0 re-encodes the
// highest-bitrate source to 8K30 H.264, never labelled Playable
const only60 = parseFormats({ title: 'only60', formats: [
  { format_id: '571', width: 7680, height: 4320, vcodec: 'av01', acodec: 'none', fps: 60, filesize: 900_000_000 },
  { format_id: '272', width: 7680, height: 4320, vcodec: 'vp09', acodec: 'none', fps: 60, filesize: 700_000_000 },
  audio,
]});
assert.strictEqual(only60.qualities[0].id, 'pc8k-f571', 'highest-bitrate source for re-encode');
assert.strictEqual(only60.qualities[0].pcPlayable, false);
assert.ok(/re-encodes it to 8K 30fps H\.265/.test(only60.qualities[0].note));

// 8K bucket beats 12K/16K even at lower fps/better codec
const big = parseFormats({ title: 'big', formats: [
  { format_id: '16k', width: 15360, height: 8640, vcodec: 'avc1', acodec: 'none', fps: 24, filesize: 4_000_000_000 },
  { format_id: '8k', width: 7680, height: 4320, vcodec: 'av01', acodec: 'none', fps: 60, filesize: 900_000_000 },
  audio,
]});
assert.strictEqual(big.qualities[0].id, 'pc8k-f8k');
const big12 = parseFormats({ title: 'big12', formats: [
  { format_id: '12k', width: 11520, height: 6480, vcodec: 'avc1', acodec: 'none', fps: 24, filesize: 2_000_000_000 },
  { format_id: '8k', width: 7680, height: 4320, vcodec: 'av01', acodec: 'none', fps: 60, filesize: 900_000_000 },
  audio,
]});
assert.strictEqual(big12.qualities[0].id, 'pc8k-f8k', '8K class beats 12K');
assert.ok(big.qualities.some(q => q.id === 'f16k'), '16K still listed plainly');

// Portrait 8K counts; no 8K -> no PC entry, Best unchanged
const portrait = parseFormats({ title: 'p', formats: [
  { format_id: 'pv', width: 4320, height: 7680, vcodec: 'avc1', acodec: 'none', fps: 30, filesize: 500_000_000 }, audio]});
assert.strictEqual(portrait.qualities[0].label, '4320p (8K) PC Playable · 30fps H.264');
const no8k = parseFormats({ title: '4k', formats: [
  { format_id: '313', width: 3840, height: 2160, vcodec: 'vp09', acodec: 'none', fps: 60, filesize: 300_000_000 }, audio]});
assert.strictEqual(no8k.pc8k, null);
assert.strictEqual(no8k.qualities[0].id, 'best');
assert.strictEqual(no8k.qualities[0].label, 'Best quality');

// Selectors: exact stream first, then <=30fps H.264/H.265 tiers
const sel = formatSelector('pc8k-fh264-30', true);
assert.ok(sel.startsWith('h264-30+ba/h264-30/bv*[width>=4320]'), sel);
const iAvc = sel.indexOf('[fps<=?30][vcodec^=avc1]');
const iHev = sel.indexOf('[fps<=?30][vcodec^=hev1]');
const iVp9 = sel.indexOf('[fps<=?30][vcodec^=vp09]');
const iAv1 = sel.indexOf('[fps<=?30][vcodec^=av01]');
const iUncappedAvc = sel.indexOf('[height<=7680][vcodec^=avc1]');
assert.ok(iAvc > 0 && iAvc < iHev && iHev < iVp9 && iVp9 < iAv1, 'codec order in <=30 tier');
assert.ok(iAv1 < iUncappedAvc, '<=30 tier before uncapped fps');
assert.ok(sel.endsWith('/bv*+ba/bestvideo+bestaudio/best/b'));
assert.ok(formatSelector('pc8k', true).startsWith('bv*[width>=4320]'));
assert.ok(formatSelector('best', true).startsWith('bv*[width>=4320]'));
assert.ok(formatSelector('best', true).endsWith('/bv*+ba/bestvideo+bestaudio/best/b'));
// Plain exact pick unchanged (user can still force 8K60 AV1)
assert.strictEqual(formatSelector('f571', true), '571+ba/571/bv*+ba/bestvideo+bestaudio/best/b');

// pickPc8k/isPcPlayable units
assert.strictEqual(pickPc8k([]), null);
assert.strictEqual(isPcPlayable({ width: 7680, height: 4320, fps: 30, codecKey: 'h265' }), true);
assert.strictEqual(isPcPlayable({ width: 7680, height: 4320, fps: 60, codecKey: 'h264' }), false);
assert.strictEqual(isPcPlayable({ width: 3840, height: 2160, fps: 30, codecKey: 'h264' }), false);

// Version + publisher carried into every surface
const pkg = JSON.parse(read('package.json'));
assert.strictEqual(pkg.version, '2.8.4');
assert.strictEqual(pkg.author, 'MD Omar Faruque');
assert.ok(pkg.scripts.test.includes('test/v25.test.js'));
assert.ok(read('main.js').includes("const VERSION = '2.8.4'"));
const manifest = JSON.parse(read('extension/manifest.json'));
assert.strictEqual(manifest.version, '2.8.4');
assert.strictEqual(manifest.author, 'MD Omar Faruque');
const nsi = read('installer-2.8.4.nsi');
assert.ok(nsi.includes('OmarDM-Setup-2.8.4.exe'));
assert.ok(nsi.includes('OmarDM-Extension-2.8.4.zip'));
assert.ok(nsi.includes('"Publisher" "MD Omar Faruque"'));
assert.ok(read('extension/youtube.js').includes('q.note'));
assert.ok(read('extension/media.js').includes('q.note'));

console.log('v25.test.js OK');
