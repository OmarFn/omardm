'use strict';
/* Binary artwork is stored as base64 text (assets/*.b64) so the whole
   source tree can be pushed as UTF-8. Run this after checkout / in CI
   to materialise the real PNG/ICO files the app, site and extension use. */
const fs = require('fs');
const path = require('path');
const root = path.join(__dirname, '..');
const jobs = [
  ['assets/logo.png.b64', ['logo.png', 'build/icon.png', 'site/logo.png', 'microsoft-store/logo.png']],
  ['assets/icon.ico.b64', ['build/icon.ico']],
  ['assets/icon16.png.b64', ['extension/icons/icon16.png']],
  ['assets/icon32.png.b64', ['extension/icons/icon32.png']],
  ['assets/icon48.png.b64', ['extension/icons/icon48.png']],
  ['assets/icon128.png.b64', ['extension/icons/icon128.png']],
];
for (const [src, dests] of jobs) {
  const data = Buffer.from(fs.readFileSync(path.join(root, src), 'utf8').replace(/\s+/g, ''), 'base64');
  for (const dest of dests) {
    const out = path.join(root, dest);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, data);
    console.log('restored', dest, data.length, 'bytes');
  }
}
