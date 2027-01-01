'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {assertAllocations} = require('./disk-space.cjs');

function size(n) {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError('Invalid byte count');
  return n;
}
function windowsRoot(value) {
  if (/^[A-Za-z]:[\\/]/.test(value)) return true;
  // Require both UNC components and exclude device namespaces (\\.\ and \\?\).
  const unc = /^[\\/]{2}([^\\/]+)[\\/]([^\\/]+)/.exec(value);
  return !!unc && unc.slice(1).every(part =>
    !/[<>:"|?*\x00-\x1f]/.test(part) && !/[. ]$/.test(part));
}
function destination(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || value.includes('\0') ||
      (path.sep === '\\' && !windowsRoot(value)))
    throw new TypeError('Expected absolute destination');
  return value;
}
function counter(n) {
  if (typeof n !== 'bigint' && !Number.isSafeInteger(n) || n < 0)
    throw new RangeError('Invalid disk measurement');
  return BigInt(n);
}

// Only the host can supply verifyLink. It must attest a pinned, independently
// hashed source and link support for this exact destination. Never trust plan flags.
function reusable(jar, target, bytes, verifyLink, stat) {
  const sha256 = jar.sha256;
  if (typeof verifyLink !== 'function' || typeof sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(sha256)) return null;
  try {
    const proof = verifyLink({target, bytes, sha256});
    if (proof?.immutable !== true || proof.pinned !== true || proof.canLink !== true ||
        proof.target !== target || proof.verifiedSha256 !== sha256 ||
        proof.verifiedBytes !== bytes) return null;
    const source = destination(proof.source);
    if (path.resolve(source).toLowerCase() === path.resolve(target).toLowerCase()) return null;
    const file = stat(source);
    if (!file.isFile() || counter(file.size) !== BigInt(bytes)) return null;
    return {source, target, sha256, volume: String(counter(file.dev))};
  } catch {
    return null; // No usable evidence: charge the entire copy.
  }
}

// All groups are required, even when empty. Each entry is one live output.
// profile excludes worlds and jars. Temporary and final outputs overlap.
function assertProfileSpace(plan, {
  reserve = 64 * 1024 ** 2, stat = fs.statSync, statfs = fs.statfsSync, verifyLink
} = {}) {
  size(reserve);
  const allocations = [], links = [];
  const measurements = {
    reserve, purpose: 'профиля, временных файлов и артефактов',
    stat(existing) {
      return {dev: counter(stat(existing).dev)};
    },
    statfs(existing, options) {
      const info = statfs(existing, options);
      const bavail = counter(info.bavail), bsize = counter(info.bsize);
      if (!bsize || bavail * bsize > BigInt(Number.MAX_SAFE_INTEGER))
        throw new RangeError('Invalid disk measurement');
      return {bavail, bsize};
    }
  };
  for (const group of ['profile', 'worlds', 'temporary', 'artifacts', 'jars']) {
    const entries = plan[group];
    if (!Array.isArray(entries) || (group === 'profile' && !entries.length))
      throw new TypeError('Missing allocation group: ' + group);
    for (const [index, item] of entries.entries()) {
      const target = destination(item.path), bytes = size(item.bytes);
      const allocation = {path: target, bytes, label: group + '[' + index + ']'};
      const link = group === 'jars' && reusable(item, target, bytes, verifyLink, stat);
      if (link) {
        // Resolve even a not-yet-created target via the same real ancestor as
        // the final budget. This probe reserves nothing and never writes.
        const [device] = assertAllocations([{...allocation, bytes: 0}], {...measurements, reserve: 0});
        if (device.volume === link.volume) {
          allocation.bytes = 0;
          links.push({...link, label: allocation.label});
        }
      }
      allocations.push(allocation);
    }
  }
  const volumes = assertAllocations(allocations, measurements);
  for (const volume of volumes) {
    size(volume.required);
    size(volume.available);
  }
  const devices = new Map(volumes.flatMap(v => v.allocations.map(label => [label, v.volume])));
  if (links.some(link => devices.get(link.label) !== link.volume))
    throw new Error('Destination volume changed during preflight');
  return {volumes, links};
}

module.exports = {assertProfileSpace};
