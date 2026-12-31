'use strict';const assert=require('assert');const fs=require('fs');
const re=require('../reencode');const core=require('../core');
const V={width:1920,height:1080};
// cropdetect parsing
const txt='[Parsed_cropdetect] x1:0 x2:1919 y1:140 y2:939 w:1920 h:800 x:0 y:140 crop=1920:800:0:140\ncrop=1920:800:0:140';
assert.deepStrictEqual(re.parseCropdetect(txt)[0],{w:1920,h:800,x:0,y:140});
// letterbox consensus (majority), pillarbox, no bars, dark-scene rejection
assert.deepStrictEqual(re.consensusCrop([{w:1920,h:800,x:0,y:140},{w:1920,h:800,x:0,y:140},{w:1920,h:800,x:0,y:140},null,{w:1920,h:1080,x:0,y:0}],V),{w:1920,h:800,x:0,y:140});
assert.deepStrictEqual(re.consensusCrop([{w:1440,h:1080,x:240,y:0},{w:1440,h:1080,x:240,y:0},{w:1440,h:1080,x:240,y:0}],V),{w:1440,h:1080,x:240,y:0});
assert.strictEqual(re.consensusCrop([{w:1920,h:1080,x:0,y:0},{w:1920,h:1080,x:0,y:0},{w:1920,h:1080,x:0,y:0}],V),null,'full frame = no bars');
assert.strictEqual(re.consensusCrop([{w:400,h:200,x:700,y:400},{w:1920,h:1080,x:0,y:0},{w:1920,h:1080,x:0,y:0}],V),null,'one dark scene cannot fake bars');
assert.strictEqual(re.validateCrop({w:1920,h:1076,x:0,y:2},V),false,'<8px removed is not bars');
assert.deepStrictEqual(re.normalizeCrop({w:1919,h:801,x:1,y:139},V),{w:1918,h:800,x:0,y:138});
assert.strictEqual(re.sampleTimes(100).length,10);
// crop plan: H.265 CRF22, crop filter first, fps kept for Original, audio copy, est size
const probe={duration:60,bitrateKbps:10000,audioCodec:'aac',video:{codec:'h264',width:1920,height:1080,fps:60,pixFmt:'yuv420p',hdr:false}};
const plan=re.reencodePlan(probe,{crop:{w:1920,h:800,x:0,y:140},fpsCap:false});
const a=plan.args.join(' ');
assert.ok(a.includes('-vf crop=1920:800:0:140,fps=60'));assert.ok(a.includes('-c:v libx265'));assert.ok(a.includes('-crf 22'));
assert.ok(a.includes('-c:a copy'));assert.ok(plan.estBytes>0);assert.ok(plan.suffix.includes('Cropped 1920x800'));
// crop + 8K re-encode single pass caps fps
const p8=re.reencodePlan({duration:60,bitrateKbps:80000,audioCodec:'opus',video:{codec:'av1',width:7680,height:4320,fps:60,pixFmt:'yuv420p',hdr:false}},{crop:{w:7680,h:3200,x:0,y:560},fpsCap:true});
assert.ok(p8.args.join(' ').includes('crop=7680:3200:0:560,fps=30'));
// settings default ON (v2.8.6) + validated
assert.strictEqual(core.DEFAULT_SETTINGS.blackBarCrop,true);
assert.strictEqual(core.validateSettings({blackBarCrop:true}).blackBarCrop,true);
assert.strictEqual(core.validateSettings({blackBarCrop:'yes'}).blackBarCrop,true);
// wiring: settings UI + manager + truthful no-bars note
const idx=fs.readFileSync('index.html','utf8'),ren=fs.readFileSync('renderer.js','utf8'),yt=fs.readFileSync('youtube.js','utf8');
assert.ok(idx.includes('setBlackBarCrop')&&idx.includes('Black bar crop (auto, ON by default)'));
assert.ok(ren.includes('blackBarCrop'));assert.ok(yt.includes('detectBlackBars'));
assert.ok(yt.includes('no black bars detected — original kept untouched'));
assert.strictEqual(JSON.parse(fs.readFileSync('package.json','utf8')).version,'2.8.6');
console.log('PASS v284 black-bar crop');
