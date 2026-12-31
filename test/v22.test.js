'use strict';
const assert=require('assert'),fs=require('fs'),path=require('path');
const {isMediaPageUrl,isDirectFileUrl}=require('../youtube');
const read=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');
// adult + all sites go to yt-dlp extractor path
for(const u of ['https://www.eporner.com/video-abc/title/','https://xhamster.com/videos/title-123',
 'https://www.xvideos.com/video123/title','https://pornhub.com/view_video.php?viewkey=x',
 'https://vimeo.com/123','https://dailymotion.com/video/x1','https://site.example/watch?id=9'])
  assert(isMediaPageUrl(u),'media: '+u);
for(const u of ['https://x/a.mp4','https://x/a.mkv?dl=1','https://x/a.zip','https://x/a.exe'])
  assert(isDirectFileUrl(u),'direct: '+u);
console.log('PASS adult/all-site classification');
// IDM bar exact in both content scripts
for(const f of ['extension/media.js','extension/youtube.js']){
  const s=read(f);
  assert(s.includes('Download this video'),f+' label');
  assert(s.includes('linear-gradient(180deg,#fefefe'),f+' grey IDM bar');
  assert(s.includes("id=\"help\"")||s.includes("id='help'")||s.includes('id="help"'),f+' ? button');
  assert(s.includes('✕'),f+' x button');
  assert(s.includes('composedPath'),f+' outside-click hide');
  assert(s.includes('Escape'),f+' esc hide');
  assert(!s.includes('9333ea')&&!s.includes('#3b82f6'),f+' no old purple/blue pill');
}
console.log('PASS IDM bar + outside-click hide');
// interception
const bg=read('extension/background.js'), media=read('extension/media.js');
assert(bg.includes('chrome.downloads.onCreated'),'downloads intercept');
assert(bg.includes('chrome.downloads.cancel'),'cancel browser dl');
assert(bg.includes('appRunning'),'only when app running');
assert(media.includes("closest('a[href]')"),'link click intercept');
assert(media.includes('preventDefault'),'link preventDefault');
const man=JSON.parse(read('extension/manifest.json'));
assert(man.permissions.includes('downloads')&&man.permissions.includes('storage'),'perms');
assert.strictEqual(man.version,'2.8.4');
assert(man.web_accessible_resources[0].resources.includes('icons/icon48.png'),'logo WAR');
console.log('PASS interception + manifest');
// logo industry files
for(const f of ['build/icon.png','build/icon.ico','logo.png','extension/icons/icon16.png',
 'extension/icons/icon32.png','extension/icons/icon48.png','extension/icons/icon128.png']){
  const p=path.join(__dirname,'..',f);
  assert(fs.existsSync(p)&&fs.statSync(p).size>500,f);
}
assert(read('index.html').includes('src="logo.png"'),'app logo');
assert(read('extension/popup.html').includes('icons/icon128.png'),'popup logo');
assert(read('extension/popup.html').includes('id="intercept"'),'popup toggle');
console.log('PASS logo + popup');
console.log('ALL v2.2 TESTS PASS');
