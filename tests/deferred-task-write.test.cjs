'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { deferredTaskWrite } = require('../lib/deferred-task-write.cjs');

const scope = { binding: 'local-1', projectId: 'p', actor: 'agent', principal: 'worker',
  grant: 'assignment-1' };
const request = { key: 'event-1', taskId: 'card', revision: 2, kind: 'comment',
  text: '  Принято\nс квитанцией  ' };

function fixture() {
  const rows = new Map(), receipts = new Map(), writes = [], locks = new Map();
  const state = { revision: 2, frozen: false, allowed: true, calls: 0 };
  const journal = {
    pending(current) {
      return [...rows.values()].filter(r => r.status !== 'delivered' &&
        Object.keys(current).every(k => r.intent[k] === current[k])).map(r => r.intent.key);
    },
    async exclusive(key, fn) {
      const previous = locks.get(key);
      let release;
      locks.set(key, new Promise(resolve => { release = resolve; }));
      await previous;
      try {
        return await fn({
          get: () => rows.has(key) ? structuredClone(rows.get(key)) : null,
          put(row) {
            if (state.fail === row.status) throw Error('journal failure');
            rows.set(key, structuredClone(row));
          }
        });
      } finally { release(); }
    }
  };
  const target = {
    allowed: () => state.allowed,
    inspect(intent) {
      if (state.frozen) return { status: 'blocked' };
      if (state.override) return state.override;
      return receipts.get(intent.key) || { status: 'absent-fenced', revision: state.revision };
    },
    commit(intent, digest) {
      state.calls++;
      assert.equal(rows.get(intent.key).status, 'uncertain');
      if (state.race) return { status: state.race };
      if (state.before) throw Error('before write');
      assert.equal(state.frozen, false);
      assert.equal(state.allowed, true);
      assert.equal(intent.revision, state.revision);
      assert.equal(receipts.has(intent.key), false);
      writes.push(intent);
      state.revision++;
      const proof = { key: intent.key, digest, status: 'applied' };
      receipts.set(intent.key, proof);
      if (state.after) throw Error('after write');
      return proof;
    }
  };
  const restart = () => deferredTaskWrite({ journal, target });
  return { rows, writes, state, journal, target, restart, ...restart() };
}

test('backup, duplicate submission, restart and concurrent drains', async () => {
  const f = fixture();
  f.state.frozen = true;
  assert.deepEqual(await f.enqueue(scope, request), { status: 'queued' });
  assert.equal((await f.enqueue(scope, request)).duplicate, true);
  assert.equal((await f.deliver(scope, request.key)).status, 'blocked');
  assert.equal(f.state.calls, 0);
  assert.equal(f.rows.get(request.key).intent.text, request.text);
  f.state.frozen = false;
  const [a, b] = await Promise.all([f.restart().recover(scope), f.restart().recover(scope)]);
  assert.equal(a[0].status, 'delivered');
  assert.equal(b[0].status, 'delivered');
  assert.equal((await f.restart().enqueue(scope, request)).status, 'delivered');
  assert.deepEqual(await f.restart().recover(scope), []);
  assert.deepEqual(f.writes, [{ ...scope, ...request }]);
});

test('same key never replaces its payload or owner', async () => {
  const f = fixture();
  await f.enqueue(scope, request);
  for (const change of [{ text: 'other' }, { revision: 3 }, { taskId: 'another' }])
    assert.equal((await f.enqueue(scope, { ...request, ...change })).status, 'key-conflict');
  assert.equal((await f.enqueue({ ...scope, principal: 'other' }, request)).status, 'key-conflict');
  assert.equal(f.rows.get(request.key).intent.text, request.text);
});

test('no acknowledgement on journal failure and no unmarked commit', async () => {
  const f = fixture();
  f.state.fail = 'queued';
  await assert.rejects(f.enqueue(scope, request), /journal failure/);
  assert.equal(f.rows.size, 0);
  f.state.fail = 'uncertain';
  await f.enqueue(scope, request);
  await assert.rejects(f.deliver(scope, request.key), /journal failure/);
  assert.equal(f.state.calls, 0);
});

for (const fault of ['after', 'ack']) {
  test('reconcile before revision check after lost ' + fault, async () => {
    const f = fixture();
    await f.enqueue(scope, request);
    if (fault === 'after') f.state.after = true;
    else f.state.fail = 'delivered';
    await assert.rejects(f.deliver(scope, request.key), /after write|journal failure/);
    assert.equal((await f.restart().enqueue(scope, request)).status, 'uncertain');
    f.state.fail = null;
    f.state.override = { status: 'unknown' };
    assert.equal((await f.restart().recover(scope))[0].status, 'uncertain');
    f.state.override = null;
    assert.equal((await f.restart().recover(scope))[0].status, 'delivered');
    assert.equal(f.state.calls, 1);
    assert.equal(f.writes.length, 1);
  });
}

test('failure before write requires definitive negative proof', async () => {
  const f = fixture();
  await f.enqueue(scope, request);
  f.state.before = true;
  assert.equal((await f.recover(scope))[0].status, 'unavailable');
  f.state.before = false;
  f.state.override = { status: 'absent', revision: 2 };
  assert.equal((await f.restart().recover(scope))[0].status, 'uncertain');
  assert.equal(f.state.calls, 1);
  f.state.override = null;
  assert.equal((await f.restart().recover(scope))[0].status, 'delivered');
  assert.equal(f.writes.length, 1);
});

test('revision conflict persists and preserves exact text', async () => {
  const f = fixture();
  await f.enqueue(scope, request);
  f.state.revision++;
  for (let i = 0; i < 2; i++) {
    const [result] = await f.restart().recover(scope);
    assert.equal(result.status, 'conflict');
    assert.equal(result.intent.text, request.text);
  }
  assert.equal(f.state.calls, 0);
});

test('copied project, changed identity or revoked authority cannot replay', async () => {
  const f = fixture();
  await f.enqueue(scope, request);
  for (const field of Object.keys(scope)) {
    const other = { ...scope, [field]: 'changed' };
    assert.deepEqual(await f.restart().deliver(other, request.key), { status: 'denied' });
    assert.deepEqual(await f.restart().recover(other), []);
  }
  f.state.allowed = false;
  assert.deepEqual(await f.deliver(scope, request.key), { status: 'denied' });
  assert.deepEqual(await f.enqueue(scope, request), { status: 'denied' });
  assert.equal(f.state.calls, 0);
});

test('late gate, authority and revision changes are respected', async () => {
  for (const race of ['blocked', 'denied', 'conflict']) {
    const f = fixture();
    await f.enqueue(scope, request);
    f.state.race = race;
    assert.equal((await f.deliver(scope, request.key)).status, race);
    assert.equal(f.writes.length, 0);
    assert.equal(f.rows.get(request.key).intent.text, request.text);
  }
});

test('receipt for another payload cannot confirm delivery', async () => {
  const f = fixture();
  await f.enqueue(scope, request);
  f.state.override = { status: 'applied', key: request.key, digest: 'other' };
  assert.equal((await f.deliver(scope, request.key)).status, 'conflict');
  assert.equal(f.state.calls, 0);
});

test('result reference is retained and unsafe paths rejected', async () => {
  const f = fixture();
  const ref = { ...request, kind: 'result', text: 'files/results/receipt.json' };
  for (const text of ['files/../x', 'files/NUL.txt', 'files/a:b', 'files/a\\b', '/files/x'])
    await assert.rejects(f.enqueue(scope, { ...ref, text }), /Invalid result path/);
  await f.enqueue(scope, ref);
  await f.restart().recover(scope);
  assert.deepEqual(f.writes, [{ ...scope, ...ref }]);
});

test('pending failure preserves conflict and delivery across a retry', async () => {
  const f = fixture();
  const a = { ...request, key: 'A', revision: 1 };
  const b = { ...request, key: 'B', text: 'second' };
  await f.enqueue(scope, a);
  await f.enqueue(scope, b);
  const pending = f.journal.pending;
  f.journal.pending = async function* (current) {
    yield* pending(current);
    throw Error('private journal error');
  };
  const conflict = { key: 'A', status: 'conflict', intent: { ...scope, ...a } };
  const incomplete = { status: 'incomplete' };
  assert.deepEqual(await f.recover(scope), [
    conflict, { key: 'B', status: 'delivered', intent: { ...scope, ...b } }, incomplete
  ]);
  assert.deepEqual(await f.restart().recover(scope), [conflict, incomplete]);
  f.journal.pending = pending;
  assert.deepEqual(await f.restart().recover(scope), [conflict]);
  assert.equal(f.state.calls, 1);
  assert.deepEqual(f.writes, [{ ...scope, ...b }]);
});

test('batch denials and missing rows expose only scoped keys and statuses', async () => {
  const f = fixture();
  for (const key of ['revoked', 'inspect', 'commit', 'gone'])
    await f.enqueue(scope, { ...request, key, taskId: key });
  const pending = f.journal.pending;
  f.journal.pending = current => {
    const keys = pending(current);
    f.rows.delete('gone');
    return keys;
  };
  f.target.allowed = intent => intent.key !== 'revoked';
  const inspect = f.target.inspect;
  f.target.inspect = intent => intent.key === 'inspect' ? { status: 'denied' } : inspect(intent);
  const commits = [];
  const commit = f.target.commit;
  f.target.commit = (intent, digest) => {
    commits.push(intent.key);
    return commit(intent, digest);
  };
  f.state.race = 'denied';
  assert.deepEqual(await f.recover(scope), [
    { key: 'revoked', status: 'denied' },
    { key: 'inspect', status: 'denied' },
    { key: 'commit', status: 'denied' },
    { key: 'gone', status: 'missing' }
  ]);
  assert.deepEqual(commits, ['commit']);
  assert.deepEqual(await f.deliver(scope, 'gone'), { status: 'missing' });
  assert.deepEqual(await f.deliver(scope, 'revoked'), { status: 'denied' });
  assert.deepEqual(await f.enqueue(scope, { ...request, key: 'revoked' }), { status: 'denied' });
  const other = { ...scope, grant: 'other' };
  assert.deepEqual(await f.restart().recover(other), []);
  assert.deepEqual(await f.deliver(other, 'commit'), { status: 'denied' });
  assert.deepEqual(f.writes, []);
});
