'use strict';
const assert=require('assert'),fs=require('fs'),os=require('os'),path=require('path');
const {resolveItemFile,resolveItemDir}=require('../paths');
const {isMediaPageUrl,isDirectFileUrl,isStreamUrl,parseFormats,YoutubeManager}=require('../youtube');
const core=require('../core');
(async()=>{
 // classification: all websites/formats
 for(const u of ['https://www.youtube.com/watch?v=x','https://vimeo.com/123','https://example.com/watch/abc',
   'https://site.example/embed/xyz','https://cdn.example/live.m3u8','https://cdn.example/manifest.mpd',
   'https://adult.example/video/12345','https://x.example/page.php?id=9'])
   assert(isMediaPageUrl(u),'media: '+u);
 for(const u of ['https://x/a.zip','https://x/a.mp4','https://x/a.mkv?dl=1','https://x/a.pdf','https://x/a.mp3'])
   assert(isDirectFileUrl(u)&&!isMediaPageUrl(u),'direct: '+u);
 assert(isStreamUrl('https://x/a.m3u8'));
 console.log('PASS url classification');
 // generic formats (no vcodec fields)
 const info=parseFormats({title:'T',formats:[
   {format_id:'hd',ext:'mp4',height:720,width:1280,filesize:1000},
   {format_id:'sd',ext:'mp4',height:360,width:640,filesize:400},
   {format_id:'au',ext:'m4a',filesize:100}]});
 assert(info.qualities.some(q=>q.label.startsWith('720p')));
 assert(info.qualities.some(q=>q.id==='audio'));
 console.log('PASS generic parseFormats');
 // cookies setting whitelist
 assert.strictEqual(core.validateSettings({cookiesBrowser:'chrome'}).cookiesBrowser,'chrome');
 assert.strictEqual(core.validateSettings({cookiesBrowser:'evil'}).cookiesBrowser,'');
 // path resolution: relative, merged ext, missing filepath scan
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'omardm-path-'));
 fs.writeFileSync(path.join(dir,'My Video [abc123].mkv'),'x');
 assert.strictEqual(resolveItemFile({filepath:'My Video [abc123].webm',dir,filename:'My Video [abc123].webm'},''),
   path.join(dir,'My Video [abc123].mkv'));
 assert.strictEqual(resolveItemFile({filepath:'',dir,filename:'My Video [abc123].mp4'},''),
   path.join(dir,'My Video [abc123].mkv'));
 assert.strictEqual(resolveItemFile({filepath:'/nope/gone.mp4',dir:'/nope',filename:'gone.mp4'},dir),'');
 assert.strictEqual(resolveItemDir({filepath:'',dir:'/nope2',filename:'x.mp4'},dir),dir);
 console.log('PASS resolveItemFile/Dir');
 // fake yt-dlp: relative Destination + after_move, generic site
 // .js fake: Windows cannot spawn shebang scripts (ENOENT);
 // spawn-tool.js runs .js tools via Node on every platform.
 const fake=path.join(dir,'fake-ytdlp.js');
 fs.writeFileSync(fake,`
const fs=require('fs'),path=require('path');
const a=process.argv.slice(2);
const D=a[a.indexOf('-P')+1];
fs.mkdirSync(D,{recursive:true});
fs.writeFileSync(path.join(D,'Generic Title [xyz789].mkv'),'vid');
console.log('[download] Destination: Generic Title [xyz789].webm');
console.log('OMARDM_FILE:'+path.join(D,'Generic Title [xyz789].mkv'));
`);
 const yt=new YoutubeManager({ytdlpPath:fake,ffmpegPath:'',defaultDir:dir});
 const item=yt.add('https://adult.example/video/xyz789',{});
 assert.strictEqual(item.source,'media');
 await new Promise((res,rej)=>{const t=setTimeout(()=>rej(new Error('timeout')),8000);
   yt.on('completed',i=>{clearTimeout(t);res(i)});yt.on('failed',i=>rej(new Error(i.error)))});
 const done=yt.list()[0];
 assert.strictEqual(done.status,'completed');
 assert.strictEqual(done.filepath,path.join(dir,'Generic Title [xyz789].mkv'));
 assert(fs.existsSync(done.filepath));
 console.log('PASS generic download + filepath');
 // unsupported -> event for direct fallback
 const fake2=path.join(dir,'fake2.js');
 fs.writeFileSync(fake2,'console.error("ERROR: Unsupported URL: https://x.example/page");process.exit(1);\n');
 const yt2=new YoutubeManager({ytdlpPath:fake2,ffmpegPath:'',defaultDir:dir});
 const got=new Promise(res=>yt2.on('unsupported',res));
 yt2.add('https://x.example/page',{});
 assert.strictEqual((await got).url,'https://x.example/page');
 assert.strictEqual(yt2.list().length,0);
 console.log('PASS unsupported fallback event');
 console.log('ALL v2.1 TESTS PASS');
})().catch(e=>{console.error(e);process.exit(1)});
