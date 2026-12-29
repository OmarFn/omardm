'use strict';
// v2.4.0: publisher MD Omar Faruque, every download high priority,
// maximum-speed profile (64 connections, no speed limit, yt-dlp 16 fragments).
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

const pkg = JSON.parse(read('package.json'));
assert.strictEqual(pkg.version, '2.8.0');
assert.strictEqual(pkg.author, 'MD Omar Faruque');
assert.ok(read('electron-builder.yml').includes('Copyright (c) MD Omar Faruque'));
const nsi = read('installer-2.8.0.nsi');
assert.ok(nsi.includes('VIAddVersionKey "CompanyName" "MD Omar Faruque"'));
assert.ok(nsi.includes('"Publisher" "MD Omar Faruque"'));
assert.ok(!nsi.includes('"Omar Faruque"') || nsi.includes('"MD Omar Faruque"'));
assert.ok(read('index.html').includes('Publisher: MD Omar Faruque'));
const manifest = JSON.parse(read('extension/manifest.json'));
assert.strictEqual(manifest.author, 'MD Omar Faruque');
assert.strictEqual(manifest.version, '2.8.0');

const { DEFAULT_SETTINGS, formatSpeed, formatBytes, validateSettings } = require('../core');
assert.strictEqual(formatSpeed(0), '0 bps');
assert.strictEqual(formatSpeed(12500000), '100 Mbps');
assert.strictEqual(formatSpeed(125000000), '1.00 Gbps');
assert.strictEqual(formatSpeed(125e9), '1.00 Tbps');
assert.strictEqual(formatSpeed(125e12), '1.00 Pbps');
assert.strictEqual(formatSpeed(125e15), '1.00 Ebps');
assert.strictEqual(formatBytes(1024 ** 6), '1.00 EB');
const forced = validateSettings({ speedLimitKBs: 500, globalSpeedLimitKBs: 500 });
assert.strictEqual(forced.speedLimitKBs, 0, 'limit forced unlimited');
assert.strictEqual(forced.globalSpeedLimitKBs, 0, 'global limit forced unlimited');
assert.strictEqual(DEFAULT_SETTINGS.connections, 64);
assert.strictEqual(DEFAULT_SETTINGS.speedLimitKBs, 0);
assert.strictEqual(DEFAULT_SETTINGS.globalSpeedLimitKBs, 0);
assert.strictEqual(DEFAULT_SETTINGS.settingsVersion, 4);

const { DownloadManager } = require('../download-engine');
const { YoutubeManager } = require('../youtube');
(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omardm-v23-'));
  const dm = new DownloadManager({ defaultDir: dir });
  assert.strictEqual(dm.connections, 64);
  const item = await dm.add('https://example.com/file.zip', { priority: 'low', connections: 64 });
  assert.strictEqual(item.priority, 'high', 'low request must be forced high');
  dm.setPriority(item.id, 'low');
  assert.strictEqual(dm.list()[0].priority, 'high', 'setPriority cannot lower it');
  dm.pause(item.id);
  const dm2 = new DownloadManager({ defaultDir: dir });
  dm2.restore([{ id: 'x', url: 'https://example.com/a.zip', priority: 'low', status: 'paused', segments: [] }]);
  assert.strictEqual(dm2.list()[0].priority, 'high', 'restored items become high');

  const yt = new YoutubeManager({ ytdlpPath: 'yt-dlp', defaultDir: dir });
  const y = yt.add('https://www.youtube.com/watch?v=abc', { priority: 'normal' });
  assert.strictEqual(y.priority, 'high');
  yt.setPriority(y.id, 'low');
  assert.strictEqual(yt.list()[0].priority, 'high');
  yt.pause(y.id);

  const ytSrc = read('youtube.js');
  assert.ok(ytSrc.includes("'--concurrent-fragments', '16'"));
  assert.ok(ytSrc.includes("'--http-chunk-size', '10M'"));
  const eng = read('download-engine.js');
  assert.ok(eng.includes('maxSockets: 256'), 'wide keep-alive socket pool');
  console.log('v23.test.js OK');
})().catch(e => { console.error(e); process.exit(1); });
