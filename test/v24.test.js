const assert=require('assert');const u=require('../updater');
assert(u.compareVersions('2.4.0','2.3.9')>0);assert(u.compareVersions('v2.4.0','2.4.0')===0);
const s=u.summarize({tag_name:'v2.5.0',html_url:'x',assets:[{name:'OmarDM-Setup-2.5.0.exe',browser_download_url:'u1',size:5},{name:'SHA256SUMS.txt',browser_download_url:'u2'},{name:'OmarDM-Extension-2.5.0.zip',browser_download_url:'u3'}]},'2.4.0');
assert(s.available&&s.setup.url==='u1'&&s.sums.url==='u2'&&s.extension.url==='u3');
assert(!u.summarize({tag_name:'v2.4.0',assets:[]},'2.4.0').available);
assert(u.parseSums('a'.repeat(64)+'  OmarDM-Setup-2.5.0.exe','OmarDM-Setup-2.5.0.exe')==='a'.repeat(64));
console.log('v24 updater tests pass');
