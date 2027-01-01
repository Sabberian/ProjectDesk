'use strict';
const path = require('node:path').win32;
const crypto = require('node:crypto');
const PIN = Object.freeze({
  version: '42.11.18', platform: 'win32', arch: 'x64',
  file: 'electron-v42.11.18-win32-x64.zip', size: 149404826,
  sha256: '95db2e9cdbe61d292f28ba42e863518b605115a79e6aebb3c21d5a99b28f35ba'
});
function demand(ok, reason) { if (!ok) throw new Error('OFFLINE_ELECTRON: ' + reason); }
function canonical(value) {
  demand(typeof value === 'string' && /^[A-Z]:\\/.test(value), 'absolute drive path required');
  demand(value.length < 240 && !value.includes('/'), 'path syntax');
  const parts = value.slice(3).split('\\');
  demand(parts.length > 0 && parts.every(p =>
    /^[A-Za-z0-9 _.-]+$/.test(p) && p !== '.' && p !== '..' &&
    !/[. ]$/.test(p) && !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(p)
  ), 'path alias, ADS, device or traversal');
  demand(path.normalize(value) === value, 'noncanonical path');
  return value;
}
function ancestors(value) {
  const result = [value];
  while (path.dirname(result[0]) !== result[0]) result.unshift(path.dirname(result[0]));
  return result;
}
async function inspectChain(file, io) {
  for (const p of ancestors(file)) {
    const m = await io.inspect(p);
    demand(m && m.reparse === false && m.symlink === false, 'reparse/unknown: ' + p);
    demand(typeof m.realPath === 'string' && m.realPath.toLowerCase() === p.toLowerCase(), 'resolved path changed: '+p);
    demand(p === file ? m.file === true && m.links === 1 : m.directory === true, 'file type or hardlink');
    if (p === file) demand(m.size === PIN.size, 'size mismatch');
  }
}
function select(request) {
  demand(request && Object.keys(request).sort().join(',') === 'arch,inputRoot,platform,version,zipPath', 'request keys');
  demand(request.version === PIN.version && request.platform === PIN.platform && request.arch === PIN.arch, 'target mismatch');
  const root = canonical(request.inputRoot);
  const zip = canonical(request.zipPath);
  demand(zip === path.join(root, PIN.file), 'exact ZIP path required');
  return { root, zip };
}
async function verify(request, io) {
  const selected = select(request);
  await inspectChain(selected.zip, io);
  const hash = crypto.createHash('sha256');
  let size = 0;
  for await (const chunk of io.chunks(selected.zip)) {
    demand(Buffer.isBuffer(chunk), 'invalid byte stream');
    size += chunk.length;
    demand(size <= PIN.size, 'stream too large');
    hash.update(chunk);
  }
  demand(size === PIN.size, 'stream size mismatch');
  demand(hash.digest('hex') === PIN.sha256, 'SHA256 mismatch');
  await inspectChain(selected.zip, io);
  return Object.freeze({ electronZipDir: selected.root, electronVersion: PIN.version });
}
// All IO and the delayed packager import are injectable for pure tests.
// No catch/retry/downloader fallback. Failure propagates before loadPackager.
async function packOffline(request, options, io, loadPackager) {
  demand(options && Object.getPrototypeOf(options) === Object.prototype, 'plain options required');
  const allowed = ['dir','name','platform','arch','icon','win32metadata','out','overwrite','asar','ignore'];
  demand(Object.keys(options).every(k => allowed.includes(k)), 'unsupported pack option');
  demand(options.platform === PIN.platform && options.arch === PIN.arch, 'pack target mismatch');
  demand(options.name === 'ProjectDesk' && options.overwrite === true && options.asar === false, 'pack recipe mismatch');
  demand(typeof options.ignore === 'function', 'ignore required');
  canonical(options.dir); canonical(options.out); canonical(options.icon);
  demand(options.win32metadata && Object.keys(options.win32metadata).sort().join(',') === 'FileDescription,ProductName' &&
    options.win32metadata.FileDescription === 'Project Desk' && options.win32metadata.ProductName === 'Project Desk', 'metadata mismatch');
  // Snapshot before awaits; never spread the caller object after verification.
  const snapshot = { ...options, win32metadata: { ...options.win32metadata } };
  const binding = await verify(request, io);
  const { packager } = await loadPackager();
  demand(typeof packager === 'function', 'packager export');
  return packager({ ...snapshot, ...binding });
}
module.exports = { PIN, canonical, select, verify, packOffline };
