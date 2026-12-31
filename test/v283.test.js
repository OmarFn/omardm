'use strict';const assert=require('assert');const fs=require('fs');const path=require('path');
const re=require('../reencode');const {parseFormats,formatSelector,YoutubeManager}=require('../youtube');
const info=parseFormats({title:'8K',formats:[
 {format_id:'571',width:7680,height:4320,fps:60,vcodec:'av01.0.16M.08',acodec:'none',ext:'mp4',filesize:900e6,tbr:80000},
 {format_id:'313',width:3840,height:2160,fps:30,vcodec:'vp09',acodec:'none',ext:'webm',filesize:200e6},
 {format_id:'251',vcodec:'none',acodec:'opus',ext:'webm',filesize:5e6,abr:160}]});
const labels=info.qualities.map(q=>q.label);console.log(labels);
assert.ok(labels.some(l=>/8K.*Original/.test(l)),'Original option');
assert.ok(labels.some(l=>/Re-encode \(PC playable\) H\.265/.test(l)),'Re-encode option');
const orig=info.qualities.find(q=>q.original);assert.strictEqual(orig.reencode,false);
assert.ok(formatSelector(orig.id,true).startsWith('571+ba'));
const plan=re.reencodePlan({duration:100,bitrateKbps:80000,audioCodec:'opus',video:{codec:'av1',width:7680,height:4320,fps:60,pixFmt:'yuv420p',hdr:false}});
const a=plan.args.join(' ');assert.ok(a.includes('-c:v libx265'));assert.ok(a.includes('-crf 22'));assert.ok(!a.includes('libx264'));
assert.ok(a.includes('-maxrate 72000k'));assert.ok(plan.estBytes>0&&plan.estBytes<=100*80000*1000/8);
assert.strictEqual(plan.fps,30);assert.ok(plan.encoderNote.includes('max 4K'));
const hdr=re.reencodePlan({duration:10,bitrateKbps:50000,audioCodec:'aac',video:{codec:'av1',width:7680,height:4320,fps:60,pixFmt:'yuv420p10le',hdr:true}});
assert.ok(hdr.args.join(' ').includes('main10'));
console.log('PASS v283 8K original + H265');
