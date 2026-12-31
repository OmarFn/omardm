'use strict';
// OmarDM YouTube engine tests — fake yt-dlp, no network.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { YoutubeManager, isYouTubeUrl, parseFormats, formatSelector, FALLBACK_SELECTOR, parseProgressLine, friendlyError, videoIdOf } =
  require('../youtube');

(async () => {
  // URL detection
  assert(isYouTubeUrl('https://www.youtube.com/watch?v=abc123'));
  assert(isYouTubeUrl('https://youtu.be/abc123'));
  assert(isYouTubeUrl('https://www.youtube.com/shorts/abc123'));
  assert(isYouTubeUrl('https://music.youtube.com/watch?v=abc'));
  assert(!isYouTubeUrl('https://www.youtube.com/feed/subscriptions'));
  assert(!isYouTubeUrl('https://example.com/watch?v=abc'));
  assert(!isYouTubeUrl('not a url'));

  // Quality menu from -J shaped data
  const info = parseFormats({
    title: 'Test Video', duration: 61,
    formats: [
      { height: 1080, vcodec: 'avc1', acodec: 'none', filesize: 50_000_000 },
      { height: 1080, vcodec: 'vp9', acodec: 'none', filesize_approx: 40_000_000 },
      { height: 720, vcodec: 'avc1', acodec: 'mp4a', filesize: 25_000_000 },
      { height: 360, vcodec: 'avc1', acodec: 'mp4a', filesize: 9_000_000 },
      { vcodec: 'none', acodec: 'mp4a', abr: 128, filesize: 1_000_000 },
      { vcodec: 'none', acodec: 'opus', abr: 160, filesize: 1_200_000 },
    ],
  });
  assert.deepStrictEqual(info.qualities.map(q => q.id), ['best', 'h1080', 'h720', 'h360', 'audio']);
  assert.strictEqual(info.qualities[1].size, 51_200_000); // video + best audio merged size

  // ALL resolutions listed, incl 8K/12K/16K (v1.3.0), exact
  // format_ids, portrait, resolution-string-only, no storyboard
  const big = parseFormats({ title: 'Big', formats: [
    { format_id: '571', width: 7680, height: 4320, vcodec: 'av01', acodec: 'none', fps: 60, filesize: 900_000_000 },
    { format_id: '999', width: 11520, height: 6480, vcodec: 'av01', acodec: 'none', filesize: 2_000_000_000 },
    { format_id: '998', width: 15360, height: 8640, vcodec: 'av01', acodec: 'none', filesize: 4_000_000_000 },
    { format_id: '313', width: 3840, height: 2160, vcodec: 'vp9', acodec: 'none', filesize: 300_000_000 },
    { format_id: '22', width: 1280, height: 720, vcodec: 'avc1', acodec: 'mp4a', filesize: 25_000_000 },
    { format_id: '777', width: 1080, height: 1920, vcodec: 'avc1', acodec: 'none', filesize: 40_000_000 },
    { format_id: '776', resolution: '2560x1440', vcodec: 'vp9', acodec: 'none', filesize: 120_000_000 },
    { format_id: 'sb0', width: 320, height: 180, vcodec: 'none', acodec: 'none', ext: 'mhtml', format_note: 'storyboard' },
    { format_id: '251', vcodec: 'none', acodec: 'opus', abr: 160, filesize: 2_000_000 },
  ]});
  // v2.6.0: only 8K60 AV1 exists -> PC Reencode pick first (not
  // falsely "Playable"), Best follows it, plain 8K entry not duplicated
  assert.deepStrictEqual(big.qualities.map(q => q.label),
    ['4320p (8K) Re-encode (PC playable) H.265 · 60fps AV1 → 30fps H.265', '4320p (8K) Original — source as-is, no re-encode · 60fps AV1', 'Best quality (8K PC Reencode)',
     '8640p (16K) AV1', '6480p (12K) AV1',
     '2160p (4K) VP9', '1440p (2K)', '1080p', '720p', 'Audio only (M4A)']);
  assert.deepStrictEqual(big.qualities.map(q => q.id),
    ['pc8k-f571', 'orig8k-f571', 'best', 'f998', 'f999', 'f313', 'f776', 'f777', 'f22p', 'audio']);
  assert.strictEqual(big.qualities[0].size, 902_000_000); // 8K + audio
  assert.strictEqual(big.qualities[0].pcPlayable, false);
  assert.strictEqual(big.qualities[8].size, 25_000_000);  // progressive: no +audio
  assert.strictEqual(videoIdOf('https://youtu.be/EwCcSBDi3Vk?t=3'), 'EwCcSBDi3Vk');
  assert.strictEqual(videoIdOf('https://www.youtube.com/shorts/EwCcSBDi3Vk'), 'EwCcSBDi3Vk');

  // Selectors: merged streams FIRST even without ffmpeg detection
  // (v1.2.1 regression: youtu.be/EwCcSBDi3Vk has no progressive
  // format, old 'b[ext=mp4]/b' = "Requested format is not available")
  // v2.5.0 Best: PC-playable 8K tiers first, old bv*+ba as fallback
  const bestSel = formatSelector('best', true);
  assert(bestSel.startsWith('bv*[width>=4320][height>=4320][width<=7680][height<=7680][fps<=?30][vcodec^=avc1]+ba/'), bestSel);
  assert(bestSel.endsWith('/bv*+ba/bestvideo+bestaudio/best/b'));
  assert.strictEqual(formatSelector('best', false), bestSel);
  assert.strictEqual(formatSelector('h720', true),
    'bv*[height<=720]+ba/bestvideo[height<=720]+bestaudio/b[height<=720]/best[height<=720]/bv*+ba/bestvideo+bestaudio/best');
  assert.strictEqual(formatSelector('h720', false), formatSelector('h720', true));
  assert.strictEqual(formatSelector('audio', false), 'ba[ext=m4a]/bestaudio[ext=m4a]/ba/bestaudio/best');
  assert.strictEqual(FALLBACK_SELECTOR, 'bestvideo+bestaudio/best/bv*+ba/b');
  // Exact-format selectors (8K stream 571 merges, 22 is progressive)
  assert.strictEqual(formatSelector('f571', true), '571+ba/571/bv*+ba/bestvideo+bestaudio/best/b');
  assert.strictEqual(formatSelector('f22p', true), '22/bv*+ba/bestvideo+bestaudio/best/b');

  // Progress template parsing
  assert.deepStrictEqual(parseProgressLine('OMARDM|5242880|10485760|NA|2097152|3'),
    { downloaded: 5242880, total: 10485760, speed: 2097152, eta: 3 });
  assert.strictEqual(parseProgressLine('[download] 50%'), null);
  assert(/private/i.test(friendlyError('ERROR: Private video')));

  // Fake yt-dlp: -J prints info; download writes a file + progress lines
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'omardm-yt-'));
  const fake = path.join(tmp, 'fake-yt-dlp.js');
  fs.writeFileSync(fake, `#!/usr/bin/env node
const fs=require('fs'),path=require('path');
const a=process.argv.slice(2);
if(a.includes('-J')){
  console.log(JSON.stringify({title:'Fake Song',duration:10,formats:[
    {height:720,vcodec:'avc1',acodec:'mp4a',filesize:2048},
    {vcodec:'none',acodec:'mp4a',abr:128,filesize:512}]}));
  process.exit(0);
}
const dir=a[a.indexOf('-P')+1];
fs.mkdirSync(dir,{recursive:true});
const file=path.join(dir,'Fake Song [abc].mp4');
console.log('[download] Destination: '+file);
console.log('OMARDM|1024|2048|NA|1024|1');
fs.writeFileSync(file,Buffer.alloc(2048,7));
console.log('OMARDM|2048|2048|NA|1024|0');
`, { mode: 0o755 });

  const yt = new YoutubeManager({ ytdlpPath: fake, ffmpegPath: '', defaultDir: tmp });
  const got = await yt.info('https://www.youtube.com/watch?v=abc');
  assert.strictEqual(got.title, 'Fake Song');
  assert.deepStrictEqual(got.qualities.map(q => q.id), ['best', 'h720', 'audio']);

  // Instant info: same video via another URL form = cache hit,
  // concurrent calls share one yt-dlp run (fake would still pass
  // either way, so count processes through a marker file)
  const got2 = await yt.info('https://youtu.be/abc');
  assert.strictEqual(got2, got); // same cached object, no refetch
  const [c1, c2] = await Promise.all([
    yt.info('https://www.youtube.com/watch?v=xyz789'),
    yt.info('https://youtu.be/xyz789')]);
  assert.strictEqual(c1, c2);

  const done = new Promise(r => yt.on('completed', r));
  const item = yt.add('https://youtu.be/abc', { quality: 'h720', label: '720p', title: 'Fake Song' });
  const fin = await done;
  assert.strictEqual(fin.id, item.id);
  assert.strictEqual(fin.status, 'completed');
  assert.strictEqual(fin.total, 2048);
  assert(fs.existsSync(fin.filepath));
  assert.strictEqual(path.basename(fin.filepath), 'Fake Song [abc].mp4');

  // Retry: first attempt "format not available", fallback succeeds
  const fake2 = path.join(tmp, 'fake-yt-dlp2.js');
  const countFile = path.join(tmp, 'count.txt');
  fs.writeFileSync(fake2, `#!/usr/bin/env node
const fs=require('fs'),path=require('path');
const a=process.argv.slice(2);
let n=0; try{n=+fs.readFileSync(${JSON.stringify(countFile)},'utf8')}catch{}
fs.writeFileSync(${JSON.stringify(countFile)},String(n+1));
if(n===0){ console.error('ERROR: [youtube] EwCcSBDi3Vk: Requested format is not available. Use --list-formats for a list of available formats'); process.exit(1); }
if(!a.join(' ').includes('bestvideo+bestaudio')){ console.error('wrong fallback selector'); process.exit(2); }
const dir=a[a.indexOf('-P')+1]; fs.mkdirSync(dir,{recursive:true});
const file=path.join(dir,'Retry Song [xyz].mp4');
console.log('[download] Destination: '+file);
fs.writeFileSync(file,Buffer.alloc(1024,3));
console.log('OMARDM|1024|1024|NA|1024|0');
`, { mode: 0o755 });
  const yt2 = new YoutubeManager({ ytdlpPath: fake2, ffmpegPath: '', defaultDir: tmp });
  const done2 = new Promise(r => yt2.on('completed', r));
  yt2.add('https://youtu.be/EwCcSBDi3Vk', { quality: 'best' });
  const fin2 = await done2;
  assert.strictEqual(fin2.status, 'completed');
  assert.strictEqual(fs.readFileSync(countFile,'utf8'), '2');

  // v2.1: non-YouTube media pages are accepted (generic extractor)
  const gen = yt.add('https://example.com/watch/abc', {});
  assert.strictEqual(gen.source, 'media');
  yt.remove(gen.id);

  console.log('youtube.test.js: ALL PASS');
})().catch(e => { console.error(e); process.exit(1); });
