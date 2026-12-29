'use strict';
/* Streaming file checksum (sha256 / sha1 / md5) — never loads the
   whole file into memory, so multi-GB downloads verify safely. */
const fs = require('fs');
const crypto = require('crypto');
const { isValidChecksum } = require('./core');

function hashFile(filepath, algo = 'sha256', onProgress) {
  return new Promise((resolve, reject) => {
    if (!['sha256', 'sha1', 'md5'].includes(algo)) return reject(new Error('Unsupported checksum algorithm: ' + algo));
    const hash = crypto.createHash(algo);
    const rs = fs.createReadStream(filepath, { highWaterMark: 1024 * 1024 });
    let done = 0;
    rs.on('data', chunk => { hash.update(chunk); done += chunk.length; if (onProgress) onProgress(done); });
    rs.on('error', reject);
    rs.on('end', () => resolve(hash.digest('hex')));
  });
}

async function verifyFile(filepath, algo = 'sha256', expected = '') {
  const actual = await hashFile(filepath, algo);
  const exp = String(expected || '').trim().toLowerCase();
  let status = 'computed';
  if (exp) status = !isValidChecksum(exp, algo) ? 'invalid-expected' : (actual === exp ? 'verified' : 'mismatch');
  return { algo, expected: exp, actual, status, checkedAt: Date.now() };
}

module.exports = { hashFile, verifyFile };
