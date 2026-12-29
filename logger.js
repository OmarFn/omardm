'use strict';
/* Rotating file logger: omardm.log, rotated to .1/.2 at 1 MB.
   Logging must never crash the app — every write is best-effort. */
const fs = require('fs');
const path = require('path');

class Logger {
  constructor(dir, opts = {}) {
    this.dir = dir;
    this.maxBytes = opts.maxBytes || 1024 * 1024;
    this.keep = opts.keep || 2;
    this.file = path.join(dir, 'omardm.log');
    this._size = 0;
    try { fs.mkdirSync(dir, { recursive: true }); this._size = fs.statSync(this.file).size; } catch {}
  }
  _rotate() {
    try {
      for (let i = this.keep; i >= 1; i--) {
        const from = i === 1 ? this.file : `${this.file}.${i - 1}`;
        const to = `${this.file}.${i}`;
        try { fs.unlinkSync(to); } catch {}
        try { fs.renameSync(from, to); } catch {}
      }
    } catch {}
    this._size = 0;
  }
  log(level, msg) {
    const line = `${new Date().toISOString()} [${level}] ${String(msg).replace(/[\r\n]+/g, ' ')}\n`;
    try {
      if (this._size + line.length > this.maxBytes) this._rotate();
      fs.appendFileSync(this.file, line);
      this._size += line.length;
    } catch {}
    return line;
  }
  info(m) { return this.log('INFO', m); }
  warn(m) { return this.log('WARN', m); }
  error(m) { return this.log('ERROR', m); }
  tail(maxLines = 300) {
    try {
      const lines = fs.readFileSync(this.file, 'utf8').split('\n').filter(Boolean);
      return lines.slice(-Math.max(1, Math.min(2000, maxLines)));
    } catch { return []; }
  }
}
module.exports = { Logger };
