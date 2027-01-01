'use strict';
const { randomUUID, createHash } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const paths = require('./readonly-source-paths.cjs');
const { fail } = paths;
const LIMITS = Object.freeze({
  maxBytes: 1024 * 1024, readRequestBytes: 4096, configureRequestBytes: 16384,
  bridgeBodyChars: 20000, maxSessionReads: 1, maxHostReads: 4,
  aggregatePayloadBytes: 4 * 1024 * 1024, maxBase64Chars: 1398104,
  maxEnvelopeBytes: 1572864, deadlineMs: 10000,
  // Reserve payload + UTF-16 base64 + UTF-16 JSON separately, per active read.
  aggregateBase64Chars: 4 * 1398104, aggregateEnvelopeBytes: 4 * 1572864,
  // Compatibility names: logical SQLite audit segments and their UTF-8 limits.
  auditFiles: 4, auditFileBytes: 5 * 1024 * 1024,
  auditEntryBytes: 4096, registryBytes: 65536,
});
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HASH = /^[0-9a-f]{64}$/;
function uuid(value) { if (typeof value !== 'string' || !UUID.test(value)) fail('INVALID_ARGUMENT'); return value; }
function hash(value) { if (typeof value !== 'string' || !HASH.test(value)) fail('INVALID_ARGUMENT'); return value; }
function revision(value, min = 0) {
  if (!Number.isSafeInteger(value) || value < min || value >= Number.MAX_SAFE_INTEGER) fail('INVALID_ARGUMENT');
  return value;
}
function object(value, required, optional = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      ![Object.prototype, null].includes(Object.getPrototypeOf(value)) ||
      required.some(key => !Object.hasOwn(value, key)) ||
      Object.keys(value).some(key => !required.includes(key) && !optional.includes(key))) fail('INVALID_ARGUMENT');
}
function iso(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) ||
      !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) fail('INVALID_ARGUMENT');
  return value;
}
function approval(value) {
  object(value, ['projectId', 'workId', 'specHash', 'planHash']);
  return { projectId: uuid(value.projectId), workId: uuid(value.workId),
    specHash: hash(value.specHash), planHash: hash(value.planHash) };
}
function identity(value) {
  object(value, ['canonicalBase', 'volumeId', 'rootId']);
  paths.canonicalBase(value.canonicalBase);
  for (const key of ['volumeId', 'rootId']) {
    if (typeof value[key] !== 'string' || !/^[0-9a-f]{1,64}$/.test(value[key])) fail('UNSAFE_PATH');
  }
  return { canonicalBase: value.canonicalBase, volumeId: value.volumeId, rootId: value.rootId };
}
function boundedObject(value, maxBytes) {
  let text;
  try { text = JSON.stringify(value); } catch { fail('INVALID_ARGUMENT'); }
  if (typeof text !== 'string' || text.length > LIMITS.bridgeBodyChars ||
      Buffer.byteLength(text, 'utf8') > maxBytes) fail('INVALID_ARGUMENT');
}
function configureInput(value) {
  boundedObject(value, LIMITS.configureRequestBytes);
  object(value, ['recipientProjectId', 'workerId', 'taskId', 'basePath', 'paths', 'approval', 'expectedRevision'], ['sourceId']);
  const result = {
    recipientProjectId: uuid(value.recipientProjectId), workerId: uuid(value.workerId),
    taskId: uuid(value.taskId), basePath: paths.canonicalBase(value.basePath),
    paths: paths.exactPaths(value.paths), approval: approval(value.approval),
    expectedRevision: revision(value.expectedRevision),
  };
  if (Object.hasOwn(value, 'sourceId')) {
    result.sourceId = uuid(value.sourceId);
    revision(result.expectedRevision, 1);
  } else if (result.expectedRevision !== 0) fail('INVALID_ARGUMENT');
  return result;
}
function revokeInput(value) {
  boundedObject(value, LIMITS.readRequestBytes);
  object(value, ['sourceId', 'expectedRevision']);
  return { sourceId: uuid(value.sourceId), expectedRevision: revision(value.expectedRevision, 1) };
}
function readInput(value) {
  boundedObject(value, LIMITS.readRequestBytes);
  object(value, ['sourceId', 'path']);
  return { sourceId: uuid(value.sourceId), path: paths.allowedPath(value.path) };
}
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const clone = value => JSON.parse(JSON.stringify(value));
function configuration(record) {
  return {
    recipientProjectId: record.recipientProjectId, workerId: record.workerId, taskId: record.taskId,
    basePath: record.canonicalBase, paths: record.paths, approval: record.approval,
    volumeId: record.volumeId, rootId: record.rootId,
  };
}
function validateRegistry(value) {
  object(value, ['schema', 'sources']);
  if (value.schema !== 1 || !Array.isArray(value.sources) || value.sources.length > 1) fail('SOURCE_UNAVAILABLE');
  for (const r of value.sources) {
    object(r, ['sourceId', 'revision', 'enabled', 'recipientProjectId', 'workerId', 'taskId',
      'canonicalBase', 'volumeId', 'rootId', 'paths', 'maxBytes', 'approval', 'configuredAt', 'lastMutation']);
    uuid(r.sourceId); uuid(r.recipientProjectId); uuid(r.workerId); uuid(r.taskId);
    revision(r.revision, 1);
    if (typeof r.enabled !== 'boolean' || r.maxBytes !== LIMITS.maxBytes) fail('SOURCE_UNAVAILABLE');
    identity({ canonicalBase: r.canonicalBase, volumeId: r.volumeId, rootId: r.rootId });
    if (JSON.stringify(r.paths) !== JSON.stringify(paths.exactPaths(r.paths))) fail('SOURCE_UNAVAILABLE');
    approval(r.approval); iso(r.configuredAt);
    object(r.lastMutation, ['kind', 'expectedRevision', 'fingerprint']);
    const m = r.lastMutation;
    revision(m.expectedRevision);
    hash(m.fingerprint);
    if (!['configure', 'revoke'].includes(m.kind) || r.revision !== m.expectedRevision + 1 ||
        r.enabled !== (m.kind === 'configure')) fail('SOURCE_UNAVAILABLE');
    if (m.kind === 'configure' && m.fingerprint !== digest(configuration(r))) fail('SOURCE_UNAVAILABLE');
    if (m.kind === 'revoke' && m.fingerprint !== digest({ sourceId: r.sourceId, expectedRevision: m.expectedRevision })) fail('SOURCE_UNAVAILABLE');
  }
  return value;
}
function response(r) {
  return { sourceId: r.sourceId, revision: r.revision, enabled: r.enabled,
    ...(r.enabled ? { paths: [...r.paths], maxBytes: r.maxBytes, method: 'source_read' } : {}) };
}

/*
 * No default disk/profile paths and no default authorization.
 * Host-only adapter contract (P3):
 * storage.withLock(fn): exclusive lock shared by ALL instances/processes using
 * this registry; await fn through completion. Lock covers read/CAS/audit/write.
 * storage.read(maxBytes): bounded UTF-8 string; null ONLY for a new/missing
 * logical registry, never for corrupt/unreadable data. The SQLite host initializes
 * its singleton TEXT payload with the empty schema1 JSON document.
 * storage.writeAtomic(text): durable all-or-nothing replacement of that logical
 * payload before resolve; the host uses version/CAS and BEGIN IMMEDIATE/COMMIT.
 * After an uncertain I/O result re-read, never roll back an already committed revoke.
 * Physical storage is host-owned readonly-sources.sqlite, with verified
 * synchronous=FULL / journal_mode=DELETE and bounded busy handling. Logical
 * schema1 JSON and these adapter APIs do not imply JSON/JSONL files.
 * Registry and audit use independent commits: withLock is not a transaction
 * rolling both back together. A committed revoke survives later audit failure.
 * The adapter lives OUTSIDE agent writable roots/Git. Do not use project Store.
 * Unsafe paths, corrupt storage or commit errors fail closed; legacy JSON/JSONL
 * storage requires explicit verified migration, never automatic import.
 *
 * authorizeAdmin(context) checks the authenticated current coordinator.
 * authorizeConfigure(context, config, nativeIdentity) rechecks saved approval,
 * exact approved mapping/base/recipient/assignment and secret-review policy.
 * verifyBase(basePath) is P2 native identity verification, NOT realpath/lstat.
 * All checks must fail closed. Context is supplied by the host, never MCP args.
 * audit.record accepts only the whitelist below. Configure logs an INTENT before
 * commit (not a false success); revoke commits first so audit failure cannot
 * keep a grant enabled. Reads/list/session lifecycle belong to P3.
 */
function createRegistry({ storage, audit, authorizeAdmin, authorizeConfigure, verifyBase,
  newId = randomUUID, now = () => new Date().toISOString() } = {}) {
  for (const fn of [storage?.withLock, storage?.read, storage?.writeAtomic, audit?.record,
    authorizeAdmin, authorizeConfigure, verifyBase, newId, now]) {
    if (typeof fn !== 'function') throw new TypeError('Readonly source dependencies required');
  }
  async function locked(fn) {
    try { return await storage.withLock(fn); }
    catch (error) {
      // Preserve only public codes, never adapter messages, paths or stacks.
      if(error?.code==='SOURCE_UNAVAILABLE'&&error.reason==='LEGACY_STORAGE_REQUIRES_MIGRATION')
        throw Object.assign(Error('SOURCE_UNAVAILABLE'),{code:'SOURCE_UNAVAILABLE',reason:'LEGACY_STORAGE_REQUIRES_MIGRATION'});
      fail(ERROR_CODES.includes(error?.code) ? error.code : 'SOURCE_UNAVAILABLE');
    }
  }
  async function load() {
    try {
      const raw = await storage.read(LIMITS.registryBytes);
      if (raw === null) return { schema: 1, sources: [] };
      if (typeof raw !== 'string' || Buffer.byteLength(raw, 'utf8') > LIMITS.registryBytes) fail('SOURCE_UNAVAILABLE');
      return validateRegistry(JSON.parse(raw));
    } catch { fail('SOURCE_UNAVAILABLE'); }
  }
  async function save(db) {
    try {
      validateRegistry(db);
      const text = JSON.stringify(db);
      if (Buffer.byteLength(text, 'utf8') > LIMITS.registryBytes) fail('SOURCE_UNAVAILABLE');
      await storage.writeAtomic(text);
    } catch { fail('SOURCE_UNAVAILABLE'); }
  }
  async function admin(context) {
    try { if (await authorizeAdmin(context) !== true) fail('ACCESS_DENIED'); }
    catch { fail('ACCESS_DENIED'); }
  }
  async function approved(context, input, base) {
    try { if (await authorizeConfigure(context, clone(input), clone(base)) !== true) fail('ACCESS_DENIED'); }
    catch { fail('ACCESS_DENIED'); }
  }
  async function log(kind, phase, r) {
    try {
      await audit.record({
        requestId: uuid(newId()), event: kind, phase, at: iso(now()),
        sourceId: r.sourceId, revision: r.revision,
        projectId: r.recipientProjectId, workerId: r.workerId, taskId: r.taskId,
      });
    } catch { fail('AUDIT_UNAVAILABLE'); }
  }
  return Object.freeze({
    // Internal host snapshot, NOT worker source_list. P3 must authorize the
    // session before lookup and recheck approval/revision before returning bytes.
    snapshot: () => locked(async () => clone(await load())),
    configure: (input, context) => {
      const args = configureInput(input); // detached from mutable caller input
      return locked(async () => {
        await admin(context);
        const db = await load();
        let base;
        try { base = identity(await verifyBase(args.basePath)); }
        catch { fail('SOURCE_UNAVAILABLE'); }
        if (base.canonicalBase !== args.basePath) fail('UNSAFE_PATH');
        await approved(context, args, base);
        const candidate = {
          sourceId: args.sourceId || '', revision: 1, enabled: true,
          recipientProjectId: args.recipientProjectId, workerId: args.workerId, taskId: args.taskId,
          ...base, paths: args.paths, maxBytes: LIMITS.maxBytes, approval: args.approval,
          configuredAt: iso(now()), lastMutation: null,
        };
        const fingerprint = digest(configuration(candidate));
        const old = db.sources[0];
        if (args.sourceId && (!old || old.sourceId !== args.sourceId)) fail('ACCESS_DENIED');
        if (old) {
          const m = old.lastMutation;
          // Only replay the immediately preceding identical mutation. In
          // particular, a stale create can NEVER resurrect a revoked source.
          if (old.enabled && m.kind === 'configure' && m.expectedRevision === args.expectedRevision &&
              m.fingerprint === fingerprint && old.revision === args.expectedRevision + 1) {
            await log('configure', 'replay', old);
            await admin(context);
            await approved(context, args, base);
            return response(old);
          }
          if (!args.sourceId || old.revision !== args.expectedRevision) fail('REVISION_CHANGED');
          candidate.sourceId = old.sourceId;
          candidate.revision = old.revision + 1;
        } else {
          if (args.sourceId) fail('REVISION_CHANGED');
          candidate.sourceId = uuid(newId());
        }
        candidate.lastMutation = { kind: 'configure', expectedRevision: args.expectedRevision, fingerprint };
        await log('configure', 'intent', candidate);
        // Async audit/native checks can outlive an admin session/approval.
        await admin(context);
        await approved(context, args, base);
        await save({ schema: 1, sources: [candidate] });
        return response(candidate);
      });
    },
    revoke: (input, context) => {
      const args = revokeInput(input);
      return locked(async () => {
        await admin(context);
        const db = await load(), old = db.sources[0];
        if (!old || old.sourceId !== args.sourceId) fail('ACCESS_DENIED');
        const fingerprint = digest(args);
        if (!old.enabled && old.lastMutation.kind === 'revoke' &&
            old.lastMutation.expectedRevision === args.expectedRevision &&
            old.lastMutation.fingerprint === fingerprint) {
          await log('revoke', 'replay', old);
          return response(old);
        }
        if (old.revision !== args.expectedRevision) fail('REVISION_CHANGED');
        if (!old.enabled) {
          await log('revoke', 'replay', old);
          return response(old);
        }
        const next = { ...old, revision: old.revision + 1, enabled: false,
          lastMutation: { kind: 'revoke', expectedRevision: args.expectedRevision, fingerprint } };
        await admin(context);
        await save({ schema: 1, sources: [next] });
        await log('revoke', 'committed', next);
        return response(next);
      });
    },
  });
}

const ERROR_CODES = Object.freeze(['INVALID_ARGUMENT', 'ACCESS_DENIED', 'SOURCE_REVOKED',
  'REVISION_CHANGED', 'SOURCE_UNAVAILABLE', 'UNSAFE_PATH', 'FILE_TOO_LARGE', 'SOURCE_BUSY',
  'SOURCE_CHANGED', 'READ_TIMEOUT', 'READER_UNAVAILABLE', 'AUDIT_UNAVAILABLE']);
function auditEvent(event) {
  object(event, ['requestId', 'event', 'phase', 'at'], ['sourceId', 'revision', 'projectId',
    'taskId', 'workerId', 'sessionGeneration', 'relativePath', 'byteLength', 'sha256', 'code']);
  uuid(event.requestId); iso(event.at);
  if (!['configure', 'revoke', 'read', 'list'].includes(event.event) ||
      !['intent', 'committed', 'replay', 'success', 'error'].includes(event.phase)) fail('INVALID_ARGUMENT');
  const phases = { configure: ['intent', 'replay', 'error'], revoke: ['committed', 'replay', 'error'],
    read: ['success', 'error'], list: ['success', 'error'] };
  if (!phases[event.event].includes(event.phase)) fail('INVALID_ARGUMENT');
  if (event.event === 'read' && event.phase === 'success') {
    for (const key of ['sourceId', 'revision', 'projectId', 'taskId', 'workerId',
      'sessionGeneration', 'relativePath', 'byteLength', 'sha256']) {
      if (!Object.hasOwn(event, key)) fail('INVALID_ARGUMENT');
    }
  }
  for (const key of ['sourceId', 'projectId', 'taskId', 'workerId']) if (Object.hasOwn(event, key)) uuid(event[key]);
  if (Object.hasOwn(event, 'revision')) revision(event.revision, 1);
  if (Object.hasOwn(event, 'sessionGeneration')) {
    if (typeof event.sessionGeneration === 'string') uuid(event.sessionGeneration);
    else revision(event.sessionGeneration, 1);
  }
  if (Object.hasOwn(event, 'relativePath')) paths.allowedPath(event.relativePath);
  if (Object.hasOwn(event, 'code') && !ERROR_CODES.includes(event.code)) fail('INVALID_ARGUMENT');
  if (event.phase === 'error') {
    if (!Object.hasOwn(event, 'code') || Object.hasOwn(event, 'byteLength') || Object.hasOwn(event, 'sha256')) fail('INVALID_ARGUMENT');
  } else if (Object.hasOwn(event, 'code')) fail('INVALID_ARGUMENT');
  if (Object.hasOwn(event, 'byteLength')) {
    if (!Number.isSafeInteger(event.byteLength) || event.byteLength < 0 || event.byteLength > LIMITS.maxBytes ||
        event.event !== 'read' || event.phase !== 'success') fail('INVALID_ARGUMENT');
    hash(event.sha256);
  } else if (Object.hasOwn(event, 'sha256')) fail('INVALID_ARGUMENT');
  return clone(event);
}
/*
 * Separate logical audit area in the same host-owned SQLite DB, not embedded
 * in the registry payload and not physical JSONL files. Four TEXT segments,
 * each bounded to 5 MiB UTF-8; compatibility LIMITS names remain unchanged.
 * storage.withLock shares a lock for all audit writers; readSizes() returns
 * UTF-8 byte sizes in [current, previous1, previous2, oldest] order, absent=0.
 * rotate(4) atomically drops the oldest segment and shifts the others;
 * append(line) durably appends newline-delimited JSON to the current segment.
 * Host operations use bounded SQLite transactions; audit failure must never
 * undo a registry revoke already committed by storage.writeAtomic.
 * Adapter must reject links/unsafe host storage; never accept an agent path.
 * Any failure is terminal for the current response. Do not log raw exceptions.
 */
function createAudit({ storage } = {}) {
  for (const fn of [storage?.withLock, storage?.readSizes, storage?.rotate, storage?.append]) {
    if (typeof fn !== 'function') throw new TypeError('Audit storage dependencies required');
  }
  return Object.freeze({
    async record(event) {
      try {
        const line = JSON.stringify(auditEvent(event)) + '\n';
        const bytes = Buffer.byteLength(line, 'utf8');
        if (bytes > LIMITS.auditEntryBytes) fail('AUDIT_UNAVAILABLE');
        await storage.withLock(async () => {
          const sizes = await storage.readSizes();
          if (!Array.isArray(sizes) || sizes.length !== LIMITS.auditFiles ||
              sizes.some(n => !Number.isSafeInteger(n) || n < 0 || n > LIMITS.auditFileBytes)) fail('AUDIT_UNAVAILABLE');
          if (sizes[0] + bytes > LIMITS.auditFileBytes) await storage.rotate(LIMITS.auditFiles);
          await storage.append(line);
        });
      } catch { fail('AUDIT_UNAVAILABLE'); }
    },
  });
}

/*
 * One limiter per HOST, shared by every source/session. session is the actual
 * authenticated host session object, not a client key/token. Reserve worst-case
 * payload AND output up front, before spawning a helper. An expired lease still
 * occupies its slot until the host cancels/joins the helper and drops buffers.
 * release() must run in that cleanup finally; never release on timeout alone.
 */
function createReadLimiter({ monotonicNow = () => performance.now() } = {}) {
  const active = new Set();
  return Object.freeze({
    acquire(session) {
      if (!session || typeof session !== 'object') fail('ACCESS_DENIED');
      if (active.has(session) || active.size >= LIMITS.maxHostReads) fail('SOURCE_BUSY');
      const started = monotonicNow();
      if (!Number.isFinite(started)) fail('SOURCE_UNAVAILABLE');
      active.add(session);
      let released = false;
      function check() {
        if (released) fail('ACCESS_DENIED');
        const current = monotonicNow();
        if (!Number.isFinite(current) || current < started || current - started >= LIMITS.deadlineMs) fail('READ_TIMEOUT');
      }
      return Object.freeze({
        maxBytes: LIMITS.maxBytes, deadlineMs: LIMITS.deadlineMs,
        check,
        checkPayload(byteLength) {
          check();
          if (!Number.isSafeInteger(byteLength) || byteLength < 0) fail('INVALID_ARGUMENT');
          if (byteLength > LIMITS.maxBytes) fail('FILE_TOO_LARGE');
        },
        checkOutput(base64Chars, envelopeBytes) {
          check();
          if (!Number.isSafeInteger(base64Chars) || base64Chars < 0 ||
              !Number.isSafeInteger(envelopeBytes) || envelopeBytes < 0) fail('INVALID_ARGUMENT');
          if (base64Chars > LIMITS.maxBase64Chars || envelopeBytes > LIMITS.maxEnvelopeBytes) fail('FILE_TOO_LARGE');
        },
        release() { if (!released) { released = true; active.delete(session); } },
      });
    },
    usage() {
      return { reads: active.size, payloadBytes: active.size * LIMITS.maxBytes,
        base64Chars: active.size * LIMITS.maxBase64Chars,
        envelopeBytes: active.size * LIMITS.maxEnvelopeBytes };
    },
  });
}
module.exports = { LIMITS, ERROR_CODES, configureInput, revokeInput, readInput,
  validateRegistry, createRegistry, createAudit, createReadLimiter };
