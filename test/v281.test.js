const assert=require('assert'),fs=require('fs'),path=require('path');
const u=require('../updater');const root=path.join(__dirname,'..');const read=f=>fs.readFileSync(path.join(root,f),'utf8');
// User-Agent / GitHub headers (missing UA = GitHub HTTP 403)
assert.strictEqual(u.userAgent('2.8.1'),'OmarDM/2.8.1 (+https://github.com/OmarFn/omardm)');
const h=u.githubHeaders('2.8.1');
assert.ok(h['User-Agent'].startsWith('OmarDM/2.8.1'));
assert.strictEqual(h.Accept,'application/vnd.github+json');
assert.ok(h['X-GitHub-Api-Version']);
// Non-API latest-release redirect -> tag -> fixed asset URLs
assert.strictEqual(u.tagFromLocation('https://github.com/OmarFn/omardm/releases/tag/v2.8.1'),'v2.8.1');
assert.strictEqual(u.tagFromLocation(''),'');
const s=u.summarizeTag('v2.8.1','2.8.0');
assert.ok(s.available&&s.latest==='2.8.1');
assert.strictEqual(s.setup.url,'https://github.com/OmarFn/omardm/releases/download/v2.8.1/OmarDM-Setup-2.8.1.exe');
assert.strictEqual(s.sums.url,'https://github.com/OmarFn/omardm/releases/download/v2.8.1/SHA256SUMS.txt');
assert.strictEqual(s.extension.url,'https://github.com/OmarFn/omardm/releases/download/v2.8.1/OmarDM-Extension-2.8.1.zip');
assert.ok(!u.summarizeTag('v2.8.1','2.8.1').available);
// parseSums must not crash on non-matching lines
assert.strictEqual(u.parseSums('junk line\n'+'b'.repeat(64)+'  OmarDM-Setup-2.8.1.exe','OmarDM-Setup-2.8.1.exe'),'b'.repeat(64));
// main.js wiring: UA everywhere, redirect first, API fallback with headers, no bare API check
const main=read('main.js');
assert.ok(main.includes("const VERSION = '2.8.3'"));
assert.ok(main.includes('updater.userAgent(VERSION)'));
assert.ok(main.includes('updater.LATEST_PAGE'));
assert.ok(main.includes('updater.githubHeaders(VERSION)'));
assert.ok(main.includes('latestReleaseInfo'));
assert.ok(!main.includes("'OmarDM/' + VERSION"));
assert.strictEqual(JSON.parse(read('package.json')).version,'2.8.3');
assert.strictEqual(JSON.parse(read('extension/manifest.json')).version,'2.8.3');
const nsi=read('installer-2.8.3.nsi');
assert.ok(nsi.includes('OmarDM-Setup-2.8.3.exe')&&nsi.includes('MD Omar Faruque'));
console.log('v281 update-403 fix tests passed');
