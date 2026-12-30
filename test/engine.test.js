'use strict';
const http=require('http'),fs=require('fs'),os=require('os'),path=require('path'),crypto=require('crypto'),assert=require('assert');
const {DownloadManager,categoryOf,sanitizeFilename}=require('../download-engine');
const DATA=crypto.randomBytes(3*1024*1024+12345);
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
let rangeReqs=0;
const server=http.createServer((req,res)=>{
  if(req.url==='/norange.bin'){res.writeHead(200,{'Content-Length':DATA.length});return res.end(DATA);}
  const m=/bytes=(\d+)-(\d*)/.exec(req.headers.range||'');
  if(m){rangeReqs++;const s=+m[1],e=m[2]?Math.min(+m[2],DATA.length-1):DATA.length-1;
    res.writeHead(206,{'Content-Range':`bytes ${s}-${e}/${DATA.length}`,'Content-Length':e-s+1,'Accept-Ranges':'bytes','Content-Disposition':'attachment; filename="movie test.mp4"'});
    // drip slowly so pause can land
    const slice=DATA.subarray(s,e+1);let off=0;
    const t=setInterval(()=>{if(off>=slice.length){clearInterval(t);return res.end();}
      res.write(slice.subarray(off,off+32768));off+=32768;},60);
    req.on('close',()=>clearInterval(t));return;}
  res.writeHead(200,{'Content-Length':DATA.length});res.end(DATA);
});
(async()=>{
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const port=server.address().port, dir=fs.mkdtempSync(path.join(os.tmpdir(),'omardm-'));
  // default 64 (v2.3.0 max-speed), 64 segments planned for a large file
  const dmDef=new DownloadManager({defaultDir:dir});
  assert.strictEqual(dmDef.connections,64,'default connections 64');
  dmDef.setSettings({connections:999}); assert.strictEqual(dmDef.connections,64,'max connections 64');
  dmDef.setSettings({connections:64});
  const fake={total:64*1024*1024,supportsRange:true,connections:64,segments:[],downloaded:0};
  dmDef._planSegments(fake); assert.strictEqual(fake.segments.length,64,'64 segments, got '+fake.segments.length);
  console.log('PASS default 64 / max 64 / 64 segments planned');
  assert.strictEqual(categoryOf('a.MKV'),'Video');assert.strictEqual(categoryOf('a.zip'),'Compressed');
  assert.strictEqual(sanitizeFilename('a/b:c?.mp4'),'b_c_.mp4');
  // 1) segmented + pause + resume
  const dm=new DownloadManager({defaultDir:dir,connections:8,maxConcurrent:2});dm.setSettings({allowPrivateNetwork:true}); // local test server
  const item=await dm.add(`http://127.0.0.1:${port}/file`);
  await new Promise(r=>setTimeout(r,350));
  dm.pause(item.id);
  await new Promise(r=>setTimeout(r,250));
  let cur=dm.list()[0];
  assert.strictEqual(cur.status,'paused','paused, got '+cur.status);
  assert(cur.downloaded>0&&cur.downloaded<cur.total,'partial '+cur.downloaded+'/'+cur.total);
  const partial=cur.downloaded;
  dm.resume(item.id);
  await new Promise((res,rej)=>{dm.on('completed',res);dm.on('failed',i=>rej(new Error(i.error)));setTimeout(()=>rej(new Error('timeout')),20000);});
  cur=dm.list()[0];
  assert.strictEqual(cur.filename,'movie test.mp4');assert.strictEqual(cur.category,'Video');
  assert(cur.segments.length>1,'segments '+cur.segments.length);
  assert.strictEqual(sha(fs.readFileSync(cur.filepath)),sha(DATA),'sha match after pause/resume');
  console.log(`PASS segmented pause/resume: ${cur.segments.length} segments, paused at ${partial}/${cur.total}, rangeReqs=${rangeReqs}, sha OK`);
  // 2) no-range fallback + queue
  const dm2=new DownloadManager({defaultDir:dir,connections:8,maxConcurrent:1});dm2.setSettings({allowPrivateNetwork:true});
  const a=await dm2.add(`http://127.0.0.1:${port}/norange.bin`);
  const b=await dm2.add(`http://127.0.0.1:${port}/norange.bin`,{filename:'second.bin'});
  let done=0;await new Promise((res,rej)=>{dm2.on('completed',()=>{if(++done===2)res();});dm2.on('failed',i=>rej(new Error(i.error)));setTimeout(()=>rej(new Error('timeout2')),20000);});
  for(const i of dm2.list())assert.strictEqual(sha(fs.readFileSync(i.filepath)),sha(DATA));
  console.log('PASS no-range fallback + queue (maxConcurrent=1), both sha OK');
  server.close();console.log('ALL TESTS PASS');
})().catch(e=>{console.error('FAIL',e);process.exit(1);});
