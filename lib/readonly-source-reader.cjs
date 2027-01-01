'use strict';
// Host internal API; never expose options, executable paths, manifests, or native
// requests through MCP. P3 owns auth/registry/revision/audit and the shared limiter.
// P4 installs both fixed paths in trusted application resources. The manifest is
// package-owned (not a user/agent config); pending/missing validation disables ALL
// operations. P5/independent review must supply an authentic receipt before P9.
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createHash } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const policy = require('./readonly-source-paths.cjs');
const { LIMITS, ERROR_CODES } = require('./readonly-sources.cjs');
const { fail } = policy;
const VERSION = 'pdr-1.0.0';
const PROTOCOL = 1;
const HELPER = path.resolve(__dirname, '../assets/native/win32-x64/readonly-source.exe');
const MANIFEST = path.resolve(__dirname, '../assets/native/win32-x64/readonly-source.json');
const HASH = /^[a-f0-9]{64}$/;
function exact(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).length !== keys.length || keys.some(k => !Object.hasOwn(value, k)))
    fail('READER_UNAVAILABLE');
}
async function boundedFile(name, max) {
  let handle;
  try {
    handle = await fs.open(name, 'r');
    const stat = await handle.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > max) fail('READER_UNAVAILABLE');
    const buffer = Buffer.alloc(max + 1);
    let used = 0;
    while (used < buffer.length) {
      const { bytesRead } = await handle.read(buffer, used, buffer.length - used, used);
      if (!bytesRead) break;
      used += bytesRead;
    }
    const after = await handle.stat();
    if (used > max || used !== stat.size || stat.size !== after.size ||
        stat.mtimeMs !== after.mtimeMs || stat.ctimeMs !== after.ctimeMs)
      fail('READER_UNAVAILABLE');
    return buffer.subarray(0, used);
  } finally { await handle?.close(); }
}
async function verifyInstallation() {
  if (process.platform !== 'win32' || process.arch !== 'x64') fail('READER_UNAVAILABLE');
  try {
    const m = JSON.parse((await boundedFile(MANIFEST, 4096)).toString('utf8'));
    exact(m, ['schema', 'protocol', 'version', 'sha256', 'windowsValidation']);
    exact(m.windowsValidation, ['status', 'receiptSha256']);
    if (m.schema !== 1 || m.protocol !== PROTOCOL || m.version !== VERSION ||
        !HASH.test(m.sha256) || m.windowsValidation.status !== 'passed' ||
        !HASH.test(m.windowsValidation.receiptSha256)) fail('READER_UNAVAILABLE');
    const executable = await boundedFile(HELPER, 8 * 1024 * 1024);
    if (createHash('sha256').update(executable).digest('hex') !== m.sha256) fail('READER_UNAVAILABLE');
    // Package identity relies on host-owned installation ACLs. This does not
    // claim to defend against an attacker able to replace installed application code.
  } catch { fail('READER_UNAVAILABLE'); }
}
function environment() {
  // Start with an allowlist, not a blacklist of known token names. No PATH,
  // NODE_OPTIONS, proxies, source/admin token, or inherited test controls.
  const env = {};
  for (const key of ['SystemRoot', 'WINDIR']) {
    const actual = Object.keys(process.env).find(k => k.toLowerCase() === key.toLowerCase());
    if (actual && process.env[actual]) env[key] = process.env[actual];
  }
  return env;
}
function identity(record) {
  if (!record || typeof record !== 'object') fail('INVALID_ARGUMENT');
  const canonicalBase = policy.canonicalBase(record.canonicalBase);
  if (typeof record.volumeId !== 'string' || typeof record.rootId !== 'string' ||
      !/^[a-f0-9]{16}$/.test(record.volumeId) || !/^[a-f0-9]{32}$/.test(record.rootId))
    fail('INVALID_ARGUMENT');
  return { canonicalBase, volumeId: record.volumeId, rootId: record.rootId };
}
function request(mode, base, relativePath, volumeId, rootId) {
  const hex = s => Buffer.from(s, 'utf8').toString('hex');
  const data = ['PDR1', mode, hex(base), relativePath ? hex(relativePath) : '-',
    volumeId || '-', rootId || '-'].join('\n') + '\n';
  if (Buffer.byteLength(data) > 16384) fail('INVALID_ARGUMENT');
  return data;
}
function decode(raw, read, expected) {
  let result;
  try { result = JSON.parse(raw.toString('utf8')); } catch { fail('READER_UNAVAILABLE'); }
  if (result?.ok === false) {
    exact(result, ['protocol', 'version', 'ok', 'code']);
    if (result.protocol !== PROTOCOL || result.version !== VERSION ||
        !ERROR_CODES.includes(result.code)) fail('READER_UNAVAILABLE');
    fail(result.code);
  }
  exact(result, ['protocol', 'version', 'ok', 'volumeId', 'rootId',
    ...(read ? ['byteLength', 'mtimeTicks', 'content'] : [])]);
  if (result.protocol !== PROTOCOL || result.version !== VERSION || result.ok !== true ||
      typeof result.volumeId !== 'string' || typeof result.rootId !== 'string' ||
      !/^[a-f0-9]{16}$/.test(result.volumeId) || !/^[a-f0-9]{32}$/.test(result.rootId))
    fail('READER_UNAVAILABLE');
  if (!read) return { canonicalBase: expected.canonicalBase, volumeId: result.volumeId, rootId: result.rootId };
  if (result.volumeId !== expected.volumeId || result.rootId !== expected.rootId) fail('SOURCE_CHANGED');
  if (!Number.isSafeInteger(result.byteLength) || result.byteLength < 0 ||
      result.byteLength > LIMITS.maxBytes || typeof result.content !== 'string' ||
      result.content.length > LIMITS.maxBase64Chars || result.content.length % 4 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(result.content) ||
      typeof result.mtimeTicks !== 'string' || !/^[0-9]{1,19}$/.test(result.mtimeTicks))
    fail('READER_UNAVAILABLE');
  const bytes = Buffer.from(result.content, 'base64');
  if (bytes.length !== result.byteLength || bytes.toString('base64') !== result.content) fail('READER_UNAVAILABLE');
  let mtimeUtc;
  try {
    const ticks = BigInt(result.mtimeTicks);
    if (ticks > 0x7fffffffffffffffn) fail('READER_UNAVAILABLE');
    mtimeUtc = new Date(Number(ticks / 10000n - 11644473600000n)).toISOString();
  } catch { fail('READER_UNAVAILABLE'); }
  return {
    relativePath: expected.relativePath,
    originalPath: expected.canonicalBase + '/' + expected.relativePath,
    byteLength: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
    encoding: 'base64', content: result.content, mtimeUtc,
  };
}
async function invoke(data, read, expected, signal) {
  const started = performance.now(), readStartedAt = new Date().toISOString();
  const aborted = () => signal?.aborted === true;
  if (aborted()) fail('SOURCE_REVOKED');
  // Bound package verification as well as native execution. A timed-out local
  // verification may finish its bounded read, but cannot subsequently spawn a
  // child or return data. It has no access to the source files.
  let verifyTimer, verifyAbort;
  try {
    await Promise.race([
      verifyInstallation(),
      new Promise((_, reject) => {
        const refuse = code => reject(Object.assign(new Error(code), { code }));
        verifyTimer = setTimeout(() => refuse('READ_TIMEOUT'), LIMITS.deadlineMs);
        verifyAbort = () => refuse('SOURCE_REVOKED');
        signal?.addEventListener('abort', verifyAbort, { once: true });
        if (aborted()) verifyAbort();
      }),
    ]);
  } finally {
    clearTimeout(verifyTimer);
    if (verifyAbort) signal?.removeEventListener('abort', verifyAbort);
  }
  if (aborted()) fail('SOURCE_REVOKED');
  const remaining = LIMITS.deadlineMs - (performance.now() - started);
  if (remaining <= 0) fail('READ_TIMEOUT');
  const raw = await new Promise((resolve, reject) => {
    let child, timer, code, closed = false, terminating = false, chunks = [], size = 0, stderr = 0;
    const stop = reason => {
      code ||= reason;
      // Only this child PID; no tree/name/taskkill or external command.
      if (child && !closed && !terminating) {
        terminating = true;
        child.kill();
      }
    };
    const abort = () => stop('SOURCE_REVOKED');
    try {
      child = spawn(HELPER, [], {
        shell: false, windowsHide: true, cwd: path.dirname(HELPER),
        env: environment(), stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch { reject(Object.assign(new Error('READER_UNAVAILABLE'), { code: 'READER_UNAVAILABLE' })); return; }
    timer = setTimeout(() => stop('READ_TIMEOUT'), remaining);
    signal?.addEventListener('abort', abort, { once: true });
    if (aborted()) abort();
    child.on('error', () => stop('READER_UNAVAILABLE'));
    child.stdin.on('error', () => stop('READER_UNAVAILABLE'));
    child.stdout.on('error', () => stop('READER_UNAVAILABLE'));
    child.stderr.on('error', () => stop('READER_UNAVAILABLE'));
    child.stdout.on('data', chunk => {
      if (code) return;
      size += chunk.length;
      if (size > LIMITS.maxEnvelopeBytes) { chunks = []; stop('READER_UNAVAILABLE'); }
      else chunks.push(chunk);
    });
    child.stderr.on('data', chunk => {
      // No native diagnostics are part of this protocol. Drain, never forward.
      stderr += chunk.length;
      if (stderr) stop('READER_UNAVAILABLE');
    });
    child.on('close', (exitCode, exitSignal) => {
      closed = true; clearTimeout(timer); signal?.removeEventListener('abort', abort);
      if (!code && (exitCode !== 0 || exitSignal || size === 0)) code = 'READER_UNAVAILABLE';
      if (!code && performance.now() - started >= LIMITS.deadlineMs) code = 'READ_TIMEOUT';
      // Do not settle/release the P1 limiter until the child and stdio have closed.
      if (code) { chunks = []; reject(Object.assign(new Error(code), { code })); }
      else resolve(Buffer.concat(chunks, size));
    });
    child.stdin.end(data);
  });
  if (aborted()) fail('SOURCE_REVOKED');
  const result = decode(raw, read, expected);
  if (performance.now() - started >= LIMITS.deadlineMs) fail('READ_TIMEOUT');
  return read ? { ...result, readStartedAt, readCompletedAt: new Date().toISOString() } : result;
}
async function verifyBase(basePath, { signal } = {}) {
  const canonicalBase = policy.canonicalBase(basePath);
  return invoke(request('VERIFY', canonicalBase), false, { canonicalBase }, signal);
}
async function readFile(record, relativePath, { signal } = {}) {
  const base = identity(record);
  const allowed = policy.allowedPath(relativePath);
  return invoke(request('READ', base.canonicalBase, allowed, base.volumeId, base.rootId),
    true, { ...base, relativePath: allowed }, signal);
}
module.exports = Object.freeze({ verifyBase, readFile, VERSION, PROTOCOL });
