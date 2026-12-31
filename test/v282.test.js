'use strict';
/* v2.8.3 security patch — behaviour tests (not string matching):
   updater tag/filename validation, mandatory-checksum helpers,
   CSV formula escape, protocol validation, SSRF guard, bridge
   origin/host policy, setPriority actually emitting. */
const assert = require('assert');
const core = require('../core');
const updater = require('../updater');
const crypto = require('crypto');

// --- updater: strict semver tag ---
assert.strictEqual(updater.tagFromLocation('https://github.com/OmarFn/omardm/releases/tag/v2.8.3'), 'v2.8.3');
assert.strictEqual(updater.tagFromLocation('https://github.com/OmarFn/omardm/releases/tag/../../evil'), '');
assert.strictEqual(updater.tagFromLocation('https://github.com/OmarFn/omardm/releases/tag/v2.8'), '');
assert.strictEqual(updater.tagFromLocation('https://github.com/OmarFn/omardm/releases/tag/v2.8.3-beta'), '');
assert.strictEqual(updater.summarizeTag('v9.9.9', '2.8.3').available, true);
assert.strictEqual(updater.summarizeTag('evil', '2.8.3').available, false);
assert.strictEqual(updater.summarize({ tag_name: 'v9.9.9', assets: [] }, '2.8.3').sums, null,
  'no SHA256SUMS asset -> sums null -> installer must hard-stop');
const rel = updater.summarize({ tag_name: 'v9.9.9', assets: [
  { name: '../../OmarDM-Setup-9.9.9.exe', browser_download_url: 'https://x/y', size: 1 },
  { name: 'SHA256SUMS.txt', browser_download_url: 'https://x/s' },
] }, '2.8.3');
assert.strictEqual(rel.setup.name, 'OmarDM-Setup-9.9.9.exe', 'basename only, no traversal');
assert.strictEqual(updater.safeSetupName('evil.exe'), '');
assert.strictEqual(updater.safeSetupName('OmarDM-Setup-2.8.3.exe'), 'OmarDM-Setup-2.8.3.exe');
// checksum parse actually verifies a real digest line
const digest = crypto.createHash('sha256').update('omardm').digest('hex');
assert.strictEqual(updater.parseSums(`${digest}  OmarDM-Setup-2.8.3.exe\n`, 'OmarDM-Setup-2.8.3.exe'), digest);
assert.strictEqual(updater.parseSums(`${digest}  other.exe\n`, 'OmarDM-Setup-2.8.3.exe'), '');

// --- CSV formula injection ---
assert.strictEqual(core.csvCell('=2+2'), "'=2+2");
assert.strictEqual(core.csvCell('+cmd'), "'+cmd");
assert.strictEqual(core.csvCell('-2+2'), "'-2+2");
assert.strictEqual(core.csvCell('@SUM(A1)'), "'@SUM(A1)");
assert.strictEqual(core.csvCell('normal.mp4'), 'normal.mp4');
assert.ok(core.historyCsv([{ filename: '=evil', url: 'https://x' }]).includes("'=evil"));

// --- protocol handler ---
assert.strictEqual(core.parseProtocolUrl('omardm://https://example.com/f.zip'), 'https://example.com/f.zip');
assert.strictEqual(core.parseProtocolUrl('omardm://file:///etc/passwd'), '');
assert.strictEqual(core.parseProtocolUrl('omardm://javascript:alert(1)'), '');

// --- SSRF guard ---
for (const u of ['http://127.0.0.1:47821/add', 'http://localhost/x', 'http://10.0.0.5/x',
  'http://192.168.1.1/x', 'http://172.16.0.1/x', 'http://169.254.169.254/latest/meta-data',
  'http://[::1]/x', 'http://printer.local/x', 'file:///etc/passwd'])
  assert.strictEqual(core.isBlockedDownloadUrl(u), true, u);
for (const u of ['https://example.com/f.zip', 'https://www.youtube.com/watch?v=x', 'http://8.8.8.8/f'])
  assert.strictEqual(core.isBlockedDownloadUrl(u), false, u);
assert.strictEqual(core.validateSettings({ allowPrivateNetwork: true }).allowPrivateNetwork, true);
assert.strictEqual(core.DEFAULT_SETTINGS.allowPrivateNetwork, false);
assert.strictEqual(core.DEFAULT_SETTINGS.connections, 64, '64 connections default kept');

// --- bridge origin/host policy ---
assert.strictEqual(core.isAllowedBridgeOrigin('chrome-extension://abcdefghijklmnopabcdefghijklmnop'), true);
assert.strictEqual(core.isAllowedBridgeOrigin('https://www.youtube.com'), false);
assert.strictEqual(core.isAllowedBridgeOrigin(''), false);
assert.strictEqual(core.bridgeExtensionId('chrome-extension://abc123'), 'abc123');
assert.strictEqual(core.isAllowedBridgeHost('127.0.0.1:47821'), true);
assert.strictEqual(core.isAllowedBridgeHost('evil.example:47821'), false);

// --- setPriority bug: emit/pump must actually run ---
const { DownloadManager } = require('../download-engine');
const dm = new DownloadManager({ defaultDir: '/tmp' });
let emitted = 0;
dm.on('update', () => emitted++);
dm.items.set('x', { id: 'x', priority: 'low', status: 'paused' });
dm.setPriority('x', 'low');
assert.strictEqual(dm.items.get('x').priority, 'high');
assert.ok(emitted > 0, 'setPriority emits (comment bug fixed)');

console.log('v282 tests passed');
