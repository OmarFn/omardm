'use strict';
// v2.8.8: auto crop must be permanent. Omar's real 4K file
// (pAIApw8X9Vw 3840x2160 VP9): detection correct 3840x1644 y=252,
// but MP4 clap metadata ignored by PotPlayer -> bars remained.
const assert=require('assert');const fs=require('fs');
const src=fs.readFileSync('reencode.js','utf8');
assert.ok(src.includes("method === 'metadata'"),'metadata explicit only');
assert.ok(!src.includes("method === 'auto' || method === 'metadata'"),'auto must not metadata-crop');
assert.strictEqual(JSON.parse(fs.readFileSync('package.json','utf8')).version,'2.8.8');
assert.ok(fs.readFileSync('index.html','utf8').includes('permanent crop'));
console.log('PASS v288 permanent crop default');
