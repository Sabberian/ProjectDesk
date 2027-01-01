'use strict';
const {createHash} = require('node:crypto');
const {performance} = require('node:perf_hooks');
const {TextDecoder} = require('node:util');
const {inflateRawSync} = require('node:zlib');

const MiB = 1024 * 1024;
const limits = Object.freeze({
  archive: 32 * MiB, parts: 4096, entries: 10000, nodes: 32000, directory: 4 * MiB,
  name: 512, depth: 24, packed: 8 * MiB, entry: 8 * MiB, total: 128 * MiB,
  ratio: 200, milliseconds: 1500, list: 64, text: 12000
});
function check(ok, code) {
  if (!ok) throw Object.assign(new Error(code), {code});
}
function bound(n, key) {
  check(Number.isSafeInteger(n) && n >= 0 && n <= limits[key], 'limit_' + key);
}
function sha(data) {
  return createHash('sha256').update(data).digest('hex');
}
function decode(data) {
  try {
    return new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(data);
  } catch {
    check(false, 'invalid_utf8');
  }
}

// Private host interface. The caller has authorized and pinned every input.
// A manifest is opaque here. Its adapter supplies ordered, individually pinned parts.
function snapshot(source, tick) {
  const {origin, size, sha256, bytes, parts, manifestSha256} = source;
  const digest = s => typeof s === 'string' && s.length === 64 && /^[a-f0-9]+$/.test(s);
  check(typeof origin === 'string' && origin.length > 0 && origin.length <= 1024 &&
    !/[\p{Cc}\p{Cf}\p{Cs}]/u.test(origin) && digest(sha256), 'invalid_source');
  bound(size, 'archive');
  const info = {origin, size, sha256};
  let data;
  if (parts === undefined) {
    check(manifestSha256 === undefined && Buffer.isBuffer(bytes) && bytes.length === size, 'source_size');
    data = Buffer.from(bytes);
  } else {
    check(bytes === undefined && Array.isArray(parts) && parts.length && digest(manifestSha256), 'invalid_parts');
    bound(parts.length, 'parts');
    info.manifestSha256 = manifestSha256;
    let length = 0;
    for (let i = 0; i < parts.length; i++) {
      tick();
      const p = parts[i];
      check(p && p.index === i && Buffer.isBuffer(p.bytes) && p.size === p.bytes.length &&
        p.size > 0 && digest(p.sha256), 'invalid_part');
      length += p.size;
      check(length <= size, 'parts_size');
    }
    check(length === size, 'parts_size');
    data = Buffer.alloc(size);
    let at = 0;
    for (const p of parts) {
      tick();
      data.set(p.bytes, at);
      check(sha(data.subarray(at, at + p.size)) === p.sha256, 'part_sha256');
      at += p.size;
    }
  }
  tick();
  check(sha(data) === sha256, 'source_sha256');
  tick();
  return {data, info};
}

function names() {
  const root = new Map();
  let nodes = 0;
  return (raw, flags) => {
    check((flags & 2048) || !raw.some(x => x >= 128), 'unsupported_encoding');
    const name = decode(raw);
    const dir = name.endsWith('/');
    const path = (dir ? name.slice(0, -1) : name).split('/');
    bound(path.length, 'depth');
    check(name === name.normalize('NFKC') && !/[\p{C}\\:*?"<>|\u2044\u2215]/u.test(name), 'unsafe_name');
    let seen = root;
    for (const [i, part] of path.entries()) {
      check(part && part === part.trim() && !part.endsWith('.') &&
        !/^(?:con|prn|aux|nul|conin\$|conout\$|com\d|lpt\d) *(?:\.|$)/i.test(part), 'unsafe_name');
      const key = part.toLowerCase().toUpperCase().toLowerCase().normalize('NFKC');
      const last = i === path.length - 1;
      const old = seen.get(key);
      check(!old || (old.part === part && old.dir && (!last || (dir && !old.explicit))), 'ambiguous_name');
      if (!old) {
        bound(++nodes, 'nodes');
        seen.set(key, {part, dir:!last || dir, explicit:last, children:new Map()});
      } else if (last) old.explicit = true;
      seen = seen.get(key).children;
    }
    return {name, dir};
  };
}

function directory(data, tick) {
  const u16 = at => data.readUInt16LE(at);
  const u32 = at => data.readUInt32LE(at);
  function extras(start, end) {
    const ids = new Set();
    while (start < end) {
      check(start + 4 <= end, 'extra_bounds');
      const id = u16(start), n = u16(start + 2);
      check(!ids.has(id) && ((id === 0xcafe && !n) || id === 0x5455 || id === 0x000a ||
        id === 0x7875), 'unsupported_extra');
      ids.add(id);
      start += 4 + n;
      check(start <= end, 'extra_bounds');
    }
  }
  // Strict profile: exactly one terminal EOCD, no comments, prefixes or gaps.
  const end = data.length - 22;
  check(end >= 0 && u32(end) === 0x06054b50 && !u16(end + 20), 'unsupported_eocd');
  const count = u16(end + 10), length = u32(end + 12), start = u32(end + 16);
  check(count !== 65535 && length !== 0xffffffff && start !== 0xffffffff, 'unsupported_zip64');
  check(!u32(end + 4) && u16(end + 8) === count, 'unsupported_multidisk');
  bound(count, 'entries');
  bound(length, 'directory');
  check(start + length === end, 'directory_bounds');
  const rows = [], register = names();
  let at = start, total = 0;
  for (let i = 0; i < count; i++) {
    tick();
    check(at + 46 <= end && u32(at) === 0x02014b50, 'central_header');
    const version = u16(at + 6), flags = u16(at + 8), method = u16(at + 10);
    const crc = u32(at + 16), packed = u32(at + 20), size = u32(at + 24);
    const n = u16(at + 28), extra = u16(at + 30), local = u32(at + 42);
    const next = at + 46 + n + extra;
    check(next <= end && n > 0, 'central_bounds');
    check(!u16(at + 32) && !u16(at + 34), 'unsupported_comment_or_disk');
    check(version <= 20 && (method === 0 || method === 8), 'unsupported_method_or_version');
    check(!(flags & ~(method ? 0x80e : 0x800)), 'unsupported_flags');
    bound(n, 'name');
    bound(packed, 'packed');
    bound(size, 'entry');
    total += size;
    bound(total, 'total');
    check(size <= packed * limits.ratio, 'limit_ratio');
    check(method ? packed > 0 : size === packed, 'bad_size');
    const raw = data.subarray(at + 46, at + 46 + n);
    const {name, dir} = register(raw, flags);
    const kind = u16(at + 40) & 0xf000;
    check((!kind || kind === (dir ? 0x4000 : 0x8000)) && !(u16(at + 38) & 0x408) &&
      (!(u16(at + 38) & 16) || dir) && (!dir || (!size && !crc)), 'unsupported_type');
    extras(next - extra, next);
    rows.push({name, dir, size, packed, method, flags, crc, local, central:at, raw});
    at = next;
  }
  check(at === end, 'directory_count');
  let pos = 0;
  for (const row of rows.slice().sort((a,b) => a.local - b.local)) {
    tick();
    const {local, central, raw, flags, packed, size, crc} = row;
    check(pos === local && local + 30 <= start && u32(local) === 0x04034b50, 'local_bounds');
    const extra = u16(local + 28);
    row.offset = local + 30 + raw.length + extra;
    pos = row.offset + packed;
    check(pos <= start && u16(local + 26) === raw.length &&
      data.subarray(local + 30, local + 30 + raw.length).equals(raw) &&
      data.subarray(local + 4, local + 14).equals(data.subarray(central + 6, central + 16)), 'local_mismatch');
    extras(row.offset - extra, row.offset);
    const matches = off => u32(off) === crc && u32(off + 4) === packed && u32(off + 8) === size;
    if (flags & 8) {
      check(!u32(local + 14) && !u32(local + 18) && !u32(local + 22) &&
        pos + 16 <= start && u32(pos) === 0x08074b50 && matches(pos + 4), 'unsupported_descriptor');
      pos += 16;
    } else check(matches(local + 14), 'local_sizes');
  }
  check(pos === start, 'local_layout');
  return rows;
}

function selected(data, row, tick, raw=false) {
  check(row && !row.dir, 'missing_file');
  const {offset, packed, size, crc, method} = row;
  let bytes = data.subarray(offset, offset + packed);
  tick();
  if (method) {
    let result;
    try {
      result = inflateRawSync(bytes, {info:true, maxOutputLength:Math.max(1, size)});
    } catch (e) {
      check(false, e.code === 'ERR_BUFFER_TOO_LARGE' ? 'limit_actual_output' : 'invalid_deflate');
    }
    tick();
    check(result.engine.bytesWritten === packed, 'trailing_deflate');
    bytes = result.buffer;
  }
  check(bytes.length === size, 'actual_size');
  let value = -1;
  for (let i = 0; i < size; i++) {
    if (!(i & 65535)) tick();
    value ^= bytes[i];
    for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  }
  check((~value >>> 0) === crc, 'entry_crc');
  tick();
  if(raw)return bytes;
  const text = decode(bytes);
  check(!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/.test(text), 'binary_text');
  return {text, sha256:sha(bytes)};
}

// Cursor offsets count records or UTF-16 code units. Recompute the binding
// from this snapshot and request, never interpret cursor fields as paths.
// The host enforces hard cancellation outside this synchronous reader.
function readArchive(source, args = {}) {
  const deadline = performance.now() + limits.milliseconds;
  const tick = () => check(performance.now() < deadline, 'limit_milliseconds');
  try {
    return readPage(source, args, tick);
  } finally {
    // Deadline takes precedence even when a synchronous operation throws.
    tick();
  }
}

function readPage(source, {mode, name, cursor, limit = limits[mode]}, tick) {
  check(mode === 'list' || mode === 'text', 'invalid_mode');
  check(mode === 'list' ? name === undefined : typeof name === 'string' && name.length <= limits.name, 'invalid_name');
  bound(limit, mode);
  check(limit >= (mode === 'text' ? 2 : 1), 'invalid_limit');
  const {data, info} = snapshot(source, tick);
  const binding = sha(JSON.stringify([info, mode, name]));
  const offset = cursor === undefined ? 0 : cursor?.offset;
  check(cursor === undefined || (cursor?.binding === binding && Number.isSafeInteger(offset) &&
    offset > 0), 'stale_cursor');
  const rows = directory(data, tick);
  const page = {source:info, mode, offset, binding};
  let end;
  if (mode === 'list') {
    page.total = rows.length;
    check(!offset || offset < page.total, 'invalid_offset');
    end = Math.min(offset + limit, page.total);
    page.entries = rows.slice(offset, end).map(({name, dir, size, packed, method, crc}) =>
      ({name, dir, size, packed, method, crc32:crc}));
  } else {
    const row = rows.find(r => r.name === name);
    const {text, sha256} = selected(data, row, tick);
    page.entry = {name, size:row.size, sha256};
    page.total = text.length;
    const split = i => /[\uDC00-\uDFFF]/.test(text.charAt(i));
    check(!offset || (offset < page.total && !split(offset)), 'invalid_offset');
    end = Math.min(offset + limit, page.total);
    if (split(end)) end--;
    page.text = text.slice(offset, end);
  }
  page.next = end < page.total ? {offset:end, binding} : null;
  return page;
}

module.exports = {readArchive, limits, directory, member:selected};
