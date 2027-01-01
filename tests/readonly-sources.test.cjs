'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EXACT_PATHS } = require('../lib/readonly-source-paths.cjs');
const { LIMITS, configureInput, revokeInput, readInput, createRegistry,
  createAudit, createReadLimiter } = require('../lib/readonly-sources.cjs');

const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const AT = '2026-01-01T00:00:00.000Z';
const ADMIN = Object.freeze({ fixtureAdmin: true });
const copy = v => JSON.parse(JSON.stringify(v));
function input(extra = {}) {
  return { recipientProjectId: id(1), workerId: id(2), taskId: id(3),
    basePath: 'C:/fixture/source', paths: [...EXACT_PATHS],
    approval: { projectId: id(4), workId: id(5), specHash: 'a'.repeat(64), planHash: 'b'.repeat(64) },
    expectedRevision: 0, ...extra };
}
function lock() {
  let tail = Promise.resolve();
  return fn => {
    const next = tail.then(fn);
    tail = next.catch(() => {});
    return next;
  };
}
function fixture() {
  const state = { raw: null, reads: 0, writes: 0, audit: [], auditFail: false,
    writeFail: false, failAfterCommit: false, planHash: 'b'.repeat(64), admin: true,
    baseId: '0123', nativeFail: false };
  let sequence = 100;
  const storage = {
    withLock: lock(),
    async read(maxBytes) { assert.equal(maxBytes, LIMITS.registryBytes); state.reads++; return state.raw; },
    async writeAtomic(text) {
      if (state.writeFail) throw Error('private storage diagnostic');
      state.raw = text; state.writes++;
      if (state.failAfterCommit) throw Error('uncertain durable commit');
    },
  };
  const deps = {
    storage, audit: { async record(event) {
      if (state.auditFail) throw Error('private audit diagnostic');
      state.audit.push(copy(event));
    } },
    authorizeAdmin: async context => state.admin && context === ADMIN,
    authorizeConfigure: async (_context, args, base) =>
      args.approval.planHash === state.planHash &&
      args.approval.specHash === 'a'.repeat(64) &&
      args.approval.projectId === id(4) && args.approval.workId === id(5) &&
      args.recipientProjectId === id(1) && args.workerId === id(2) &&
      args.taskId === id(3) && args.basePath === 'C:/fixture/source' &&
      base.canonicalBase === args.basePath,
    verifyBase: async canonicalBase => {
      if (state.nativeFail) throw Error('native private path');
      return { canonicalBase, volumeId: '00aa', rootId: state.baseId };
    },
    newId: () => id(sequence++), now: () => AT,
  };
  return { state, storage, deps, registry: createRegistry(deps) };
}
const rejectsCode = (promise, code) => assert.rejects(promise, { code, message: code });

test('strict request schemas and fixed five-file policy', () => {
  assert.deepEqual(configureInput(input()).paths, EXACT_PATHS);
  for (const extra of [{ root: 'C:/other' }, { role: 'coordinator' },
    { maxBytes: 2 * LIMITS.maxBytes }, { expectedRevision: -1 },
    { expectedRevision: 1 }, { sourceId: null }, { workerId: 'not-uuid' },
    { paths: [...EXACT_PATHS, 'cache.json'] },
    { approval: { ...input().approval, token: 'secret' } },
    { approval: { ...input().approval, specHash: 'a'.repeat(63) } }]) {
    assert.throws(() => configureInput(input(extra)));
  }
  assert.throws(() => configureInput(input({ basePath: 'C:relative' })));
  assert.throws(() => configureInput(input({ basePath: 'C:/' + 'x'.repeat(17000) })), { code: 'INVALID_ARGUMENT' });
  assert.throws(() => revokeInput({ sourceId: id(10), expectedRevision: 0 }));
  assert.throws(() => revokeInput({ sourceId: id(10), expectedRevision: 1, role: 'admin' }));
  assert.deepEqual(readInput({ sourceId: id(10), path: EXACT_PATHS[0] }),
    { sourceId: id(10), path: EXACT_PATHS[0] });
  for (const extra of [{ root: 'C:/fixture/source' }, { offset: 1 }, { maxBytes: 1 }, { role: 'worker' }]) {
    assert.throws(() => readInput({ sourceId: id(10), path: EXACT_PATHS[0], ...extra }));
  }
  assert.throws(() => readInput({ sourceId: id(10), path: 'work/cache.json' }), { code: 'ACCESS_DENIED' });
  assert.throws(() => readInput({ sourceId: id(10), path: 'x'.repeat(5000) }));
});

test('dependencies mandatory; no implicit profile, permissive auth or native fallback', () => {
  assert.throws(() => createRegistry(), TypeError);
  const f = fixture();
  for (const key of ['storage', 'audit', 'authorizeAdmin', 'authorizeConfigure', 'verifyBase']) {
    assert.throws(() => createRegistry({ ...f.deps, [key]: undefined }), TypeError);
  }
  assert.throws(() => createAudit(), TypeError);
});

test('schema1 creation and restart preserve identity and approval, never tokens', async () => {
  const f = fixture();
  const result = await f.registry.configure(input(), ADMIN);
  assert.equal(result.revision, 1);
  assert.equal(result.enabled, true);
  assert.equal(result.method, 'source_read');
  assert.equal(result.maxBytes, 1048576);
  assert.deepEqual(result.paths, EXACT_PATHS);
  const saved = (await createRegistry(f.deps).snapshot()).sources[0];
  assert.equal(saved.sourceId, result.sourceId);
  assert.equal(saved.volumeId, '00aa');
  assert.equal(saved.rootId, '0123');
  assert.deepEqual(saved.approval, input().approval);
  assert.equal(saved.configuredAt, AT);
  assert.equal(f.state.raw.includes('token'), false);
  assert.equal(f.state.raw.includes('content'), false);
  result.paths.pop();
  saved.approval.planHash = 'c'.repeat(64);
  assert.equal((await f.registry.snapshot()).sources[0].paths.length, 5);
  assert.equal((await f.registry.snapshot()).sources[0].approval.planHash, 'b'.repeat(64));
});

test('identical create retry and ordering changes do not create another source', async () => {
  const f = fixture();
  const first = await f.registry.configure(input(), ADMIN);
  const again = await createRegistry(f.deps).configure(input({ paths: [...EXACT_PATHS].reverse() }), ADMIN);
  assert.deepEqual(again, first);
  assert.equal(f.state.writes, 1);
  assert.equal(f.state.audit[0].phase, 'intent');
  assert.equal(f.state.audit[1].phase, 'replay');
  f.state.baseId = '4567';
  await rejectsCode(f.registry.configure(input(), ADMIN), 'REVISION_CHANGED');
  assert.equal(f.state.writes, 1);
});

test('CAS update, identical update replay and stale conflicts', async () => {
  const f = fixture();
  const first = await f.registry.configure(input(), ADMIN);
  f.state.planHash = 'c'.repeat(64);
  const update = input({ sourceId: first.sourceId, expectedRevision: 1,
    approval: { ...input().approval, planHash: f.state.planHash } });
  const second = await f.registry.configure(update, ADMIN);
  assert.equal(second.revision, 2);
  assert.equal(second.sourceId, first.sourceId);
  assert.deepEqual(await f.registry.configure(update, ADMIN), second);
  f.state.baseId = '4567';
  await rejectsCode(f.registry.configure(update, ADMIN), 'REVISION_CHANGED');
  await rejectsCode(f.registry.configure(input({ sourceId: id(999), expectedRevision: 2 }), ADMIN), 'ACCESS_DENIED');
  assert.equal(f.state.writes, 2);
});

test('shared storage lock serializes concurrent creates across registry instances', async () => {
  const f = fixture(), other = createRegistry(f.deps);
  const results = await Promise.all([f.registry.configure(input(), ADMIN), other.configure(input(), ADMIN)]);
  assert.deepEqual(results[0], results[1]);
  assert.equal(f.state.writes, 1);
});

test('parallel revoke and configure against same revision have exactly one winner', async () => {
  const f = fixture(), other = createRegistry(f.deps);
  const first = await f.registry.configure(input(), ADMIN);
  const results = await Promise.allSettled([
    f.registry.revoke({ sourceId: first.sourceId, expectedRevision: 1 }, ADMIN),
    other.configure(input({ sourceId: first.sourceId, expectedRevision: 1 }), ADMIN),
  ]);
  assert.equal(results[0].status, 'fulfilled');
  assert.equal(results[1].status, 'rejected');
  assert.equal(results[1].reason.code, 'REVISION_CHANGED');
  assert.equal((await f.registry.snapshot()).sources[0].enabled, false);
});

test('revoke retry is idempotent and stale create cannot resurrect grant', async () => {
  const f = fixture();
  const first = await f.registry.configure(input(), ADMIN);
  const request = { sourceId: first.sourceId, expectedRevision: 1 };
  const revoked = await f.registry.revoke(request, ADMIN);
  assert.deepEqual(revoked, { sourceId: first.sourceId, revision: 2, enabled: false });
  assert.deepEqual(await f.registry.revoke(request, ADMIN), revoked);
  assert.deepEqual(await f.registry.revoke({ ...request, expectedRevision: 2 }, ADMIN), revoked);
  await rejectsCode(f.registry.revoke({ ...request, expectedRevision: 3 }, ADMIN), 'REVISION_CHANGED');
  await rejectsCode(f.registry.configure(input(), ADMIN), 'REVISION_CHANGED');
  const enabled = await f.registry.configure(input({ sourceId: first.sourceId, expectedRevision: 2 }), ADMIN);
  assert.equal(enabled.revision, 3);
  assert.equal(enabled.enabled, true);
  await rejectsCode(f.registry.revoke(request, ADMIN), 'REVISION_CHANGED');
});

test('revoke does not require the former approval to remain valid', async () => {
  const f = fixture();
  const first = await f.registry.configure(input(), ADMIN);
  f.state.planHash = 'c'.repeat(64);
  const revoked = await f.registry.revoke({ sourceId: first.sourceId, expectedRevision: 1 }, ADMIN);
  assert.equal(revoked.enabled, false);
  await rejectsCode(f.registry.configure(input({ sourceId: first.sourceId, expectedRevision: 2 }), ADMIN), 'ACCESS_DENIED');
});

test('unauthenticated admin denied before storage lookup; claimed role has no power', async () => {
  const f = fixture();
  for (const ctx of [null, {}, { role: 'coordinator' }, { fixtureAdmin: true }]) {
    await rejectsCode(f.registry.configure(input(), ctx), 'ACCESS_DENIED');
    await rejectsCode(f.registry.revoke({ sourceId: id(100), expectedRevision: 1 }, ctx), 'ACCESS_DENIED');
  }
  assert.equal(f.state.reads, 0);
  assert.equal(f.state.audit.length, 0);
});

test('saved approval/mapping/native failures cannot configure or replay', async () => {
  const f = fixture();
  for (const extra of [{ workerId: id(999) }, { taskId: id(999) }, { recipientProjectId: id(999) },
    { basePath: 'C:/fixture/other' }, { approval: { ...input().approval, planHash: 'c'.repeat(64) } }]) {
    await rejectsCode(f.registry.configure(input(extra), ADMIN), 'ACCESS_DENIED');
  }
  f.state.nativeFail = true;
  await rejectsCode(f.registry.configure(input(), ADMIN), 'SOURCE_UNAVAILABLE');
  assert.equal(f.state.writes, 0);
  f.state.nativeFail = false;
  await f.registry.configure(input(), ADMIN);
  f.state.planHash = 'c'.repeat(64);
  await rejectsCode(f.registry.configure(input(), ADMIN), 'ACCESS_DENIED');
  assert.equal(f.state.writes, 1);
});

test('approval/admin rechecked after awaited audit before granting', async () => {
  for (const invalidate of [f => { f.state.admin = false; }, f => { f.state.planHash = 'c'.repeat(64); }]) {
    const f = fixture();
    const registry = createRegistry({ ...f.deps, audit: { async record() { invalidate(f); } } });
    await rejectsCode(registry.configure(input(), ADMIN), 'ACCESS_DENIED');
    assert.equal(f.state.raw, null);
  }
});

test('caller mutation while queued cannot change configured input', async () => {
  const f = fixture();
  const args = input();
  const pending = f.registry.configure(args, ADMIN);
  args.paths.pop(); args.approval.planHash = 'c'.repeat(64); args.workerId = id(999);
  await pending;
  const record = (await f.registry.snapshot()).sources[0];
  assert.equal(record.paths.length, 5);
  assert.equal(record.workerId, id(2));
  assert.equal(record.approval.planHash, 'b'.repeat(64));
});

test('corrupt and unknown schema fail closed without overwriting bytes', async () => {
  const f = fixture();
  await f.registry.configure(input(), ADMIN);
  const good = f.state.raw;
  const variants = ['{', '', 'null', '{"schema":2,"sources":[]}', '{"schema":1}',
    JSON.stringify({ schema: 1, sources: [], token: 'secret' }), ' '.repeat(LIMITS.registryBytes + 1)];
  for (const change of [
    r => { r.maxBytes++; }, r => { r.paths.push('work/cache.json'); },
    r => { r.paths.reverse(); }, r => { r.revision = 0; },
    r => { r.approval.specHash = 'bad'; }, r => { r.enabled = 'true'; },
    r => { r.volumeId = '../private'; }, r => { r.content = 'secret'; },
    r => { r.lastMutation.fingerprint = '0'.repeat(64); },
    r => { r.lastMutation.expectedRevision = 12; },
  ]) {
    const db = JSON.parse(good); change(db.sources[0]); variants.push(JSON.stringify(db));
  }
  const duplicate = JSON.parse(good); duplicate.sources.push(copy(duplicate.sources[0])); variants.push(JSON.stringify(duplicate));
  for (const raw of variants) {
    f.state.raw = raw;
    await rejectsCode(f.registry.snapshot(), 'SOURCE_UNAVAILABLE');
    await rejectsCode(f.registry.configure(input(), ADMIN), 'SOURCE_UNAVAILABLE');
    assert.equal(f.state.raw, raw);
  }
});

test('storage read errors are not mistaken for an empty registry', async () => {
  const f = fixture();
  const r = createRegistry({ ...f.deps, storage: { ...f.storage, async read() { throw Error('EACCES private'); } } });
  await rejectsCode(r.configure(input(), ADMIN), 'SOURCE_UNAVAILABLE');
  assert.equal(f.state.writes, 0);
});

test('configure audit failure never grants; write failure never reports success', async () => {
  const f = fixture();
  f.state.auditFail = true;
  await rejectsCode(f.registry.configure(input(), ADMIN), 'AUDIT_UNAVAILABLE');
  assert.equal(f.state.raw, null);
  f.state.auditFail = false; f.state.writeFail = true;
  await rejectsCode(f.registry.configure(input(), ADMIN), 'SOURCE_UNAVAILABLE');
  assert.equal(f.state.raw, null);
  assert.equal(f.state.audit[0].phase, 'intent');
});

test('revoke remains effective when its audit append fails, retry records revocation', async () => {
  const f = fixture();
  const first = await f.registry.configure(input(), ADMIN);
  f.state.auditFail = true;
  const args = { sourceId: first.sourceId, expectedRevision: 1 };
  await rejectsCode(f.registry.revoke(args, ADMIN), 'AUDIT_UNAVAILABLE');
  const saved = (await f.registry.snapshot()).sources[0];
  assert.equal(saved.enabled, false); assert.equal(saved.revision, 2);
  f.state.auditFail = false;
  assert.equal((await f.registry.revoke(args, ADMIN)).revision, 2);
  assert.equal(f.state.writes, 2);
});

test('uncertain post-commit failure converges on retry, no duplicate grant or rollback', async () => {
  const f = fixture(); f.state.failAfterCommit = true;
  await rejectsCode(f.registry.configure(input(), ADMIN), 'SOURCE_UNAVAILABLE');
  f.state.failAfterCommit = false;
  const first = await createRegistry(f.deps).configure(input(), ADMIN);
  assert.equal(first.revision, 1); assert.equal(f.state.writes, 1);
  f.state.failAfterCommit = true;
  const args = { sourceId: first.sourceId, expectedRevision: 1 };
  await rejectsCode(f.registry.revoke(args, ADMIN), 'SOURCE_UNAVAILABLE');
  assert.equal((await f.registry.snapshot()).sources[0].enabled, false);
  f.state.failAfterCommit = false;
  assert.equal((await f.registry.revoke(args, ADMIN)).revision, 2);
  assert.equal(f.state.writes, 2);
});

function auditFixture() {
  const state = { sizes: [0, 0, 0, 0], lines: [], rotations: 0, appendFail: false, rotateFail: false };
  const storage = {
    withLock: lock(),
    async readSizes() { return [...state.sizes]; },
    async rotate(count) {
      assert.equal(count, 4);
      if (state.rotateFail) throw Error('private rotate detail');
      state.sizes = [0, ...state.sizes.slice(0, 3)]; state.rotations++;
    },
    async append(line) {
      if (state.appendFail) throw Error('private disk detail');
      state.sizes[0] += Buffer.byteLength(line); state.lines.push(line);
    },
  };
  const audit = createAudit({ storage });
  return { state, audit };
}
function event(extra = {}) {
  return { requestId: id(20), event: 'read', phase: 'success', at: AT, sourceId: id(100),
    revision: 1, projectId: id(1), workerId: id(2), taskId: id(3),
    sessionGeneration: 1, relativePath: EXACT_PATHS[0], byteLength: 0, sha256: 'a'.repeat(64), ...extra };
}

test('audit records bounded metadata only; rejects tokens/content/raw diagnostics', async () => {
  const f = auditFixture();
  await f.audit.record(event());
  assert.deepEqual(JSON.parse(f.state.lines[0]), event());
  for (const extra of [{ token: 'secret' }, { content: 'private' }, { stack: 'private' },
    { originalPath: 'C:/fixture/source' }, { requestId: 'secret' },
    { sessionGeneration: 'secret' }, { code: 'EACCES private' }, { byteLength: LIMITS.maxBytes + 1 }]) {
    await rejectsCode(f.audit.record(event(extra)), 'AUDIT_UNAVAILABLE');
  }
  const error = event({ phase: 'error', code: 'READ_TIMEOUT' });
  delete error.byteLength; delete error.sha256;
  await f.audit.record(error);
  await rejectsCode(f.audit.record({ ...error, sha256: 'a'.repeat(64) }), 'AUDIT_UNAVAILABLE');
  assert.equal(f.state.lines.length, 2);
});

test('audit rotates before overflow; exactly four segments bounded, including concurrent writes', async () => {
  const f = auditFixture();
  const bytes = Buffer.byteLength(JSON.stringify(event()) + '\n');
  f.state.sizes = [LIMITS.auditFileBytes - bytes, LIMITS.auditFileBytes, LIMITS.auditFileBytes, LIMITS.auditFileBytes];
  await f.audit.record(event());
  assert.equal(f.state.sizes[0], LIMITS.auditFileBytes);
  assert.equal(f.state.rotations, 0);
  await Promise.all([f.audit.record(event()), f.audit.record(event({ requestId: id(21) }))]);
  assert.equal(f.state.rotations, 1);
  assert.equal(f.state.sizes.length, 4);
  assert.equal(f.state.sizes[0], bytes * 2);
  assert.ok(f.state.sizes.reduce((a, b) => a + b, 0) <= 4 * LIMITS.auditFileBytes);
});

test('audit storage/rotation/corruption failures are closed and sanitized', async () => {
  const f = auditFixture();
  f.state.appendFail = true;
  await rejectsCode(f.audit.record(event()), 'AUDIT_UNAVAILABLE');
  f.state.appendFail = false; f.state.sizes[0] = LIMITS.auditFileBytes; f.state.rotateFail = true;
  await rejectsCode(f.audit.record(event()), 'AUDIT_UNAVAILABLE');
  f.state.rotateFail = false; f.state.sizes[0]++;
  await rejectsCode(f.audit.record(event()), 'AUDIT_UNAVAILABLE');
  assert.equal(f.state.lines.length, 0);
});

test('limiter reserves payload, base64 and JSON independently for at most four sessions', () => {
  const limiter = createReadLimiter({ monotonicNow: () => 0 });
  const sessions = [{}, {}, {}, {}, {}];
  const leases = sessions.slice(0, 4).map(s => limiter.acquire(s));
  assert.deepEqual(limiter.usage(), { reads: 4, payloadBytes: LIMITS.aggregatePayloadBytes,
    base64Chars: LIMITS.aggregateBase64Chars, envelopeBytes: LIMITS.aggregateEnvelopeBytes });
  assert.throws(() => limiter.acquire(sessions[0]), { code: 'SOURCE_BUSY' });
  assert.throws(() => limiter.acquire(sessions[4]), { code: 'SOURCE_BUSY' });
  leases[0].release(); leases[0].release();
  assert.equal(limiter.usage().reads, 3);
  const next = limiter.acquire(sessions[4]);
  assert.equal(limiter.usage().reads, 4);
  next.release(); leases.forEach(l => l.release());
  assert.equal(limiter.usage().payloadBytes, 0);
  assert.throws(() => limiter.acquire('client-session'), { code: 'ACCESS_DENIED' });
});

test('payload max+1 and encoded/envelope bounds fail without partial results', () => {
  const limiter = createReadLimiter({ monotonicNow: () => 0 });
  const lease = limiter.acquire({});
  lease.checkPayload(0); lease.checkPayload(LIMITS.maxBytes);
  assert.throws(() => lease.checkPayload(LIMITS.maxBytes + 1), { code: 'FILE_TOO_LARGE' });
  assert.throws(() => lease.checkPayload(-1), { code: 'INVALID_ARGUMENT' });
  lease.checkOutput(LIMITS.maxBase64Chars, LIMITS.maxEnvelopeBytes);
  assert.throws(() => lease.checkOutput(LIMITS.maxBase64Chars + 1, 0), { code: 'FILE_TOO_LARGE' });
  assert.throws(() => lease.checkOutput(0, LIMITS.maxEnvelopeBytes + 1), { code: 'FILE_TOO_LARGE' });
  assert.throws(() => lease.checkOutput(NaN, 0), { code: 'INVALID_ARGUMENT' });
  lease.release();
  assert.throws(() => lease.checkPayload(0), { code: 'ACCESS_DENIED' });
});

test('deadline expires at 10s; no auto-release before helper cleanup and buffers dropped', () => {
  let now = 100;
  const limiter = createReadLimiter({ monotonicNow: () => now }), session = {};
  const lease = limiter.acquire(session);
  now = 100 + LIMITS.deadlineMs - 1; lease.check();
  now++;
  assert.throws(() => lease.check(), { code: 'READ_TIMEOUT' });
  assert.throws(() => limiter.acquire(session), { code: 'SOURCE_BUSY' });
  assert.equal(limiter.usage().reads, 1);
  lease.release();
  const next = limiter.acquire(session); next.check(); next.release();
  now = NaN;
  assert.throws(() => limiter.acquire({}), { code: 'SOURCE_UNAVAILABLE' });
  assert.equal(limiter.usage().reads, 0);
});

test('audit read-success requires complete identity and outcome; impossible phases rejected', async () => {
  const f = auditFixture();
  for (const key of ['sourceId', 'revision', 'projectId', 'workerId', 'taskId',
    'sessionGeneration', 'relativePath', 'byteLength', 'sha256']) {
    const incomplete = event(); delete incomplete[key];
    await rejectsCode(f.audit.record(incomplete), 'AUDIT_UNAVAILABLE');
  }
  await rejectsCode(f.audit.record(event({ event: 'configure', phase: 'success' })), 'AUDIT_UNAVAILABLE');
  await rejectsCode(f.audit.record(event({ phase: 'intent' })), 'AUDIT_UNAVAILABLE');
  await f.audit.record(event({ sessionGeneration: id(900) }));
  assert.equal(f.state.lines.length, 1);
});

test('native canonical alias is refused rather than silently normalized', async () => {
  const f = fixture();
  const r = createRegistry({ ...f.deps, verifyBase: async () => ({
    canonicalBase: 'C:/fixture/Source', volumeId: 'aa', rootId: 'bb',
  }) });
  await rejectsCode(r.configure(input(), ADMIN), 'UNSAFE_PATH');
  assert.equal(f.state.raw, null);
});

test('lost admin during registry I/O cannot commit revoke', async () => {
  const f = fixture();
  const first = await f.registry.configure(input(), ADMIN);
  const r = createRegistry({ ...f.deps, storage: { ...f.storage, async read() {
    f.state.admin = false;
    return f.state.raw;
  } } });
  await rejectsCode(r.revoke({ sourceId: first.sourceId, expectedRevision: 1 }, ADMIN), 'ACCESS_DENIED');
  assert.equal(JSON.parse(f.state.raw).sources[0].enabled, true);
});

test('a concurrent identical CAS update commits once, replay does not add a revision', async () => {
  const f = fixture();
  const first = await f.registry.configure(input(), ADMIN);
  f.state.planHash = 'c'.repeat(64);
  const args = input({ sourceId: first.sourceId, expectedRevision: 1,
    approval: { ...input().approval, planHash: f.state.planHash } });
  const result = await Promise.all([f.registry.configure(args, ADMIN), createRegistry(f.deps).configure(args, ADMIN)]);
  assert.deepEqual(result[0], result[1]);
  assert.equal(result[0].revision, 2);
  assert.equal(f.state.writes, 2);
});

test('registry lock acquisition failures never expose adapter diagnostics', async () => {
  const f = fixture();
  const r = createRegistry({ ...f.deps, storage: { ...f.storage, async withLock() {
    throw Error('private lock path');
  } } });
  await rejectsCode(r.snapshot(), 'SOURCE_UNAVAILABLE');
  await rejectsCode(r.configure(input(), ADMIN), 'SOURCE_UNAVAILABLE');
  assert.equal(f.state.writes, 0);
});
