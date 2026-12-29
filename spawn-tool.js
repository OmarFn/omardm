'use strict';
// Spawn an external tool (yt-dlp / ffmpeg) cross-platform.
//
// Real tools are native binaries (yt-dlp.exe / ffmpeg.exe on Windows,
// plain executables elsewhere) and are spawned directly, no shell, so
// arguments containing |, %, spaces or quotes reach the tool verbatim.
//
// A tool path ending in .js is run with the current Node runtime
// instead. Windows cannot execute a shebang script (spawn fails with
// ENOENT) and cannot launch .cmd/.bat shims without a shell (which
// would mangle yt-dlp's progress-template / format-selector args), so
// the test suite's fake yt-dlp/ffmpeg are .js files routed through
// here. ELECTRON_RUN_AS_NODE makes the packaged Electron binary act
// as Node for that case; it is harmless under plain Node.
const { spawn } = require('child_process');

function spawnTool(toolPath, args, opts = {}) {
  const p = String(toolPath || '');
  if (/\.js$/i.test(p)) {
    return spawn(process.execPath, [p, ...args], {
      ...opts,
      env: { ...process.env, ...(opts.env || {}), ELECTRON_RUN_AS_NODE: '1' },
    });
  }
  return spawn(p, args, opts);
}

module.exports = { spawnTool };
