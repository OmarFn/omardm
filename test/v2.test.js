'use strict';
/* OmarDM v2 tests — core helpers, checksum, logger, scheduler,
   priority queue, resume robustness, bridge origin policy. */
const assert = require('assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const core = require('../core');
const { hashFile, verifyFile } = require('../checksum');
const { Logger } = require('../logger');
const { DownloadManager } = require('../download-engine');
const { YoutubeManager } = require('../youtube');

const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, what, timeout = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) { if (fn()) return; await sleep(60); }
  throw new Error('timeout waiting for ' + what);
}

(async () => {
  /* ---- core ---- */
  assert.strictEqual(core.sanitizeFilename('100%zz file.mp4'), '100%zz file.mp4', 'malformed % must not throw');
  assert.strictEqual(core.sanitizeFilename('CON.txt'), '_CON.txt');
  assert.strictEqual(core.sanitizeFilename('name...   '), 'name');
  assert.strictEqual(core.sanitizeFilename('a/b:c?.mp4'), 'b_c_.mp4');
  assert.strictEqual(core.categoryOf('x.tar.gz'), 'Compressed');
  assert.strictEqual(core.categoryOf('x.srt'), 'Other');
  assert.strictEqual(core.categoryOf('x.srt', { srt: 'Documents' }), 'Documents');
  assert.strictEqual(core.categoryOf('x.srt', { srt: 'Hacked' }), 'Other', 'invalid rule category ignored');

  const at = (h, m) => { const d = new Date(2026, 0, 1, h, m); return d; };
  assert(core.isWithinWindow(at(3, 0), '02:00', '08:00'));
  assert(!core.isWithinWindow(at(9, 0), '02:00', '08:00'));
  assert(core.isWithinWindow(at(23, 30), '22:00', '06:00'), 'window wraps midnight');
  assert(core.isWithinWindow(at(5, 0), '22:00', '06:00'));
  assert(!core.isWithinWindow(at(12, 0), '22:00', '06:00'));
  assert(core.isWithinWindow(at(12, 0), '', ''), 'unset window = always');
  assert(core.nextWindowStart(at(9, 0), '02:00') > at(9, 0).getTime());

  const s = core.validateSettings({ connections: 999, maxConcurrent: 0, theme: 'neon',
    evil: 'x', schedulerStart: '25:99', categoryRules: { SRT: 'Documents', 'bad ext!': 'Video', exe: 'Nope' },
    speedLimitKBs: -5, checksumAlgo: 'sha512' });
  assert.strictEqual(s.connections, 64);
  assert.strictEqual(s.theme, 'dark', 'invalid theme rejected');
  assert.strictEqual(s.evil, undefined, 'unknown keys dropped');
  assert.strictEqual(s.schedulerStart, '02:00', 'invalid time rejected');
  assert.deepStrictEqual(s.categoryRules, { srt: 'Documents' });
  assert.strictEqual(s.speedLimitKBs, 0);
  assert.strictEqual(s.checksumAlgo, 'sha256');
  assert.strictEqual(core.DEFAULT_SETTINGS.connections, 64, 'default is 64 (v2.3.0 max-speed)');

  assert(core.isAllowedBridgeOrigin('chrome-extension://abc'));
  assert(!core.isAllowedBridgeOrigin('https://www.youtube.com'), 'websites relay via extension');
  assert(!core.isAllowedBridgeOrigin(''), 'empty origin rejected');
  assert(!core.isAllowedBridgeOrigin('https://evil.example'), 'drive-by origin rejected');
  assert(!core.isAllowedBridgeOrigin('http://www.youtube.com.evil.example'));

  assert.strictEqual(core.compareVersions('2026.01.01', '2025.12.31'), 1);
  assert.strictEqual(core.compareVersions('1.3.0', '2.0.0'), -1);
  assert.strictEqual(core.compareVersions('2.0.0', '2.0.0'), 0);
  const sums = 'a'.repeat(64) + '  yt-dlp.exe\n' + 'b'.repeat(64) + '  yt-dlp\n';
  assert.strictEqual(core.parseShaSums(sums, 'yt-dlp.exe'), 'a'.repeat(64));
  assert.strictEqual(core.parseShaSums(sums, 'nope.exe'), '');

  assert.deepStrictEqual(core.parseBatchUrls('https://a/x\nnot a url\nhttps://a/x\n https://b/y '),
    ['https://a/x', 'https://b/y']);
  const csv = core.historyCsv([{ filename: 'a,"b".mp4', url: 'https://x', category: 'Video',
    status: 'completed', total: 5, addedAt: 0, filepath: 'C:\\a.mp4',
    checksum: { algo: 'sha256', actual: 'ab', status: 'verified' } }]);
  assert(csv.includes('"a,""b"".mp4"'), 'csv escaping: ' + csv);
  assert(core.isValidChecksum('a'.repeat(64), 'sha256'));
  assert(!core.isValidChecksum('a'.repeat(63), 'sha256'));
  console.log('PASS core helpers');

  /* ---- checksum + logger ---- */
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'omardm-v2-'));
  const f = path.join(tmp, 'data.bin');
  fs.writeFileSync(f, Buffer.alloc(2 * 1024 * 1024, 9));
  assert.strictEqual(await hashFile(f), sha(fs.readFileSync(f)));
  assert.strictEqual((await verifyFile(f, 'sha256', sha(fs.readFileSync(f)))).status, 'verified');
  assert.strictEqual((await verifyFile(f, 'sha256', '0'.repeat(64))).status, 'mismatch');
  assert.strictEqual((await verifyFile(f, 'sha256', 'xyz')).status, 'invalid-expected');

  const logDir = path.join(tmp, 'logs');
  const lg = new Logger(logDir, { maxBytes: 600, keep: 2 });
  for (let i = 0; i < 40; i++) lg.info('line ' + i + ' ' + 'x'.repeat(30));
  assert(fs.existsSync(path.join(logDir, 'omardm.log.1')), 'log rotated');
  assert(lg.tail(5).length === 5);
  console.log('PASS checksum + rotating logger');

  /* ---- engine v2 against a local server ---- */
  const DATA = crypto.randomBytes(2 * 1024 * 1024 + 777);
  const DATA2 = crypto.randomBytes(DATA.length);
  let etag = '"v1"', payload = DATA, probeDelay = 0;
  const server = http.createServer((req, res) => {
    const send = () => {
      if (req.url === '/gzip.bin') {
        const gz = zlib.gzipSync(DATA);
        res.writeHead(200, { 'Content-Encoding': 'gzip', 'Content-Length': gz.length });
        return res.end(gz);
      }
      const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
      if (m && req.url !== '/norange.bin') {
        const st = +m[1], en = m[2] ? Math.min(+m[2], payload.length - 1) : payload.length - 1;
        res.writeHead(206, { 'Content-Range': `bytes ${st}-${en}/${payload.length}`,
          'Content-Length': en - st + 1, 'Accept-Ranges': 'bytes', ETag: etag,
          'Content-Disposition': 'attachment; filename="file.bin"' });
        const slice = payload.subarray(st, en + 1); let off = 0;
        const t = setInterval(() => {
          if (off >= slice.length) { clearInterval(t); return res.end(); }
          res.write(slice.subarray(off, off + 32768)); off += 32768;
        }, 45);
        req.on('close', () => clearInterval(t));
        return;
      }
      res.writeHead(200, { 'Content-Length': payload.length, ETag: etag });
      res.end(payload);
    };
    if (probeDelay && (req.headers.range || '') === 'bytes=0-0') setTimeout(send, probeDelay);
    else send();
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omardm-v2-dl-'));

  // checksum verified / mismatch / invalid expected rejected
  {
    const dm = new DownloadManager({ defaultDir: dir, connections: 4 }); dm.setSettings({allowPrivateNetwork:true});
    await assert.rejects(() => dm.add(base + '/file.bin', { checksumExpected: 'zz' }), /valid sha256/);
    const ok = await dm.add(base + '/file.bin', { filename: 'ok.bin', checksumExpected: sha(DATA) });
    await waitFor(() => dm.list().find(i => i.id === ok.id).status === 'completed', 'checksum ok complete');
    assert.strictEqual(dm.list()[0].checksum.status, 'verified');
    const bad = await dm.add(base + '/file.bin', { filename: 'bad.bin', checksumExpected: '0'.repeat(64) });
    await waitFor(() => dm.list().find(i => i.id === bad.id).status === 'error', 'checksum mismatch error');
    assert(/Checksum mismatch/.test(dm.list().find(i => i.id === bad.id).error));
    assert(dm.findDuplicate(base + '/file.bin'), 'duplicate detected');
    console.log('PASS checksum verify/mismatch + duplicate detection');
  }

  // scheduled download does not start until due; schedule() can release it
  {
    const dm = new DownloadManager({ defaultDir: dir, connections: 4 }); dm.setSettings({allowPrivateNetwork:true});
    const it = await dm.add(base + '/file.bin', { filename: 'sched.bin', scheduledAt: Date.now() + 60000 });
    await sleep(400);
    assert.strictEqual(dm.list()[0].status, 'scheduled');
    assert.strictEqual(dm.list()[0].downloaded, 0);
    dm.schedule(it.id, null);
    await waitFor(() => dm.list()[0].status === 'completed', 'scheduled released completes');
    assert.strictEqual(sha(fs.readFileSync(dm.list()[0].filepath)), sha(DATA));
    console.log('PASS per-download scheduling');
  }

  // v2.3.0: every download is high priority, queue drains in add order
  {
    const dm = new DownloadManager({ defaultDir: dir, connections: 2, maxConcurrent: 1 }); dm.setSettings({allowPrivateNetwork:true});
    const order = [];
    dm.on('completed', i => order.push(i.filename));
    const first = await dm.add(base + '/file.bin', { filename: 'first.bin' });
    await sleep(150);
    await dm.add(base + '/file.bin', { filename: 'low.bin', priority: 'low' });
    await dm.add(base + '/file.bin', { filename: 'high.bin', priority: 'high' });
    await waitFor(() => order.length === 3, 'priority queue drains', 30000);
    assert.deepStrictEqual(order, ['first.bin', 'low.bin', 'high.bin'], 'all high priority, FIFO order=' + order);
    assert.ok(dm.list().every(i => i.priority === 'high'), 'every download high priority');
    console.log('PASS all-high-priority queue');
  }

  // pause during probing must not start downloading afterwards
  {
    probeDelay = 600;
    const dm = new DownloadManager({ defaultDir: dir, connections: 4 }); dm.setSettings({allowPrivateNetwork:true});
    const it = await dm.add(base + '/file.bin', { filename: 'probe.bin' });
    await sleep(120);
    dm.pause(it.id);
    await sleep(900);
    const cur = dm.list()[0];
    assert.strictEqual(cur.status, 'paused', 'pause during probe, got ' + cur.status);
    assert.strictEqual(cur.downloaded, 0);
    probeDelay = 0;
    dm.resume(it.id);
    await waitFor(() => dm.list()[0].status === 'completed', 'resume after probe-pause');
    console.log('PASS pause during probing');
  }

  // ETag change on resume restarts instead of stitching two files
  {
    etag = '"v1"'; payload = DATA;
    const dm = new DownloadManager({ defaultDir: dir, connections: 4 }); dm.setSettings({allowPrivateNetwork:true});
    const it = await dm.add(base + '/file.bin', { filename: 'etag.bin' });
    await waitFor(() => dm.list()[0].downloaded > 200000, 'partial download');
    dm.pause(it.id);
    await sleep(350);
    etag = '"v2"'; payload = DATA2; // same size, different content
    dm.resume(it.id);
    await waitFor(() => dm.list()[0].status === 'completed', 'etag restart completes', 30000);
    assert.strictEqual(sha(fs.readFileSync(dm.list()[0].filepath)), sha(DATA2),
      'file must be the NEW payload, not a stitch');
    etag = '"v1"'; payload = DATA;
    console.log('PASS ETag-change resume restart');
  }

  // remove while downloading + deleteFile: file must not reappear
  {
    const dm = new DownloadManager({ defaultDir: dir, connections: 4 }); dm.setSettings({allowPrivateNetwork:true});
    const it = await dm.add(base + '/file.bin', { filename: 'gone.bin' });
    await waitFor(() => dm.list()[0].downloaded > 100000, 'partial for remove');
    const filepath = dm.list()[0].filepath;
    dm.remove(it.id, true);
    await sleep(700);
    assert.strictEqual(dm.list().length, 0);
    assert(!fs.existsSync(filepath), 'deleted file reappeared');
    assert(!fs.existsSync(filepath + '.omardm.part'), 'part file left behind');
    console.log('PASS remove-while-downloading race');
  }

  // gzip-encoded no-range body is decompressed
  {
    const dm = new DownloadManager({ defaultDir: dir, connections: 4 }); dm.setSettings({allowPrivateNetwork:true});
    await dm.add(base + '/gzip.bin', { filename: 'gz.bin' });
    await waitFor(() => dm.list()[0].status === 'completed', 'gzip completes');
    assert.strictEqual(sha(fs.readFileSync(dm.list()[0].filepath)), sha(DATA));
    console.log('PASS gzip decompression');
  }

  // restore: corrupt segments clamped, scheduled-in-past becomes paused
  {
    const dm = new DownloadManager({ defaultDir: dir }); dm.setSettings({allowPrivateNetwork:true});
    dm.restore([
      { id: 'a', url: base + '/file.bin', filename: 'x.bin', status: 'downloading',
        total: 100, downloaded: 999, segments: [{ start: 0, end: 99, downloaded: 999 }] },
      { id: 'b', url: base + '/file.bin', filename: 'y.bin', status: 'scheduled', scheduledAt: Date.now() - 1000 },
      { bogus: true },
    ]);
    const [a, b] = dm.list();
    assert.strictEqual(a.status, 'paused');
    assert.strictEqual(a.segments[0].downloaded, 100);
    assert.strictEqual(b.status, 'paused');
    assert.strictEqual(dm.list().length, 2);
    console.log('PASS restore hardening');
  }
  server.close();

  /* ---- youtube queue + scheduling (fake yt-dlp) ---- */
  {
    const fake = path.join(tmp, 'fake-yt-dlp-slow.js');
    fs.writeFileSync(fake, `#!/usr/bin/env node
const fs=require('fs'),path=require('path');
const a=process.argv.slice(2);
const dir=a[a.indexOf('-P')+1]; fs.mkdirSync(dir,{recursive:true});
const file=path.join(dir,'Vid [x].mp4');
console.log('[download] Destination: '+file);
setTimeout(()=>{ fs.writeFileSync(file,Buffer.alloc(1024,5));
  console.log('OMARDM|1024|1024|NA|1024|0'); }, 700);
`, { mode: 0o755 });
    const yt = new YoutubeManager({ ytdlpPath: fake, ffmpegPath: '', defaultDir: tmp, maxConcurrent: 1 });
    const a = yt.add('https://youtu.be/aaa', { quality: 'best' });
    const b = yt.add('https://youtu.be/bbb', { quality: 'best' });
    await sleep(200);
    const states = Object.fromEntries(yt.list().map(i => [i.id, i.status]));
    assert.strictEqual(states[a.id], 'downloading');
    assert.strictEqual(states[b.id], 'queued', 'second yt download must queue, got ' + states[b.id]);
    const sched = yt.add('https://youtu.be/ccc', { quality: 'best', scheduledAt: Date.now() + 60000 });
    assert.strictEqual(yt.list().find(i => i.id === sched.id).status, 'scheduled');
    yt.remove(sched.id);
    await waitFor(() => yt.list().every(i => i.status === 'completed'), 'yt queue drains');
    assert(yt.list()[0].checksum && yt.list()[0].checksum.status === 'computed', 'yt checksum computed');
    console.log('PASS youtube queue + scheduling + checksum');
  }

  console.log('v2.test.js: ALL PASS');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
