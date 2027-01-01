'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {assertProfileSpace} = require('../lib/profile-space.cjs');

const MiB = 1024 ** 2;
const C = __dirname, D = path.resolve(C, '../lib'), source = path.join(C, 'cached.jar');
const entry = (dir, bytes, name) => ({path: path.join(dir, name), bytes});
function plan() {
  return {
    profile: [entry(C, 100 * MiB, 'profile')],
    worlds: [entry(C, 25 * MiB, 'world1'), entry(C, 25 * MiB, 'world2')],
    temporary: [entry(D, 161 * MiB, 'temp')],
    artifacts: [entry(D, 40 * MiB, 'final')], jars: []
  };
}
function disk(c = 500, d = 500, same = false) {
  return {
    stat: p => p === source ? {dev: 1, isFile: () => true, size: MiB}
      : {dev: same || p === C ? 1 : 2},
    statfs(p, opts) {
      assert.equal(opts.bigint, true);
      return {bavail: BigInt(p === C ? c : d), bsize: BigInt(MiB), bfree: 99999n};
    }
  };
}
test('one device: peak includes both copies, both worlds and one reserve', () => {
  const {volumes} = assertProfileSpace(plan(), disk(415, 500, true));
  assert.equal(volumes.length, 1);
  assert.equal(volumes[0].required, 415 * MiB);
  assert.equal(volumes[0].allocations.length, 5);
  assert.throws(() => assertProfileSpace(plan(), disk(500, 414, true)), /Недостаточно/);
});
test('selected temp volume and final volume are charged separately when different', () => {
  const p = plan();
  p.artifacts[0] = entry(C, 40 * MiB, 'final');
  const {volumes} = assertProfileSpace(p, disk(254, 225));
  assert.deepEqual(volumes.map(v => v.required), [254 * MiB, 225 * MiB]);
  assert.throws(() => assertProfileSpace(p, disk(999, 224)), /Недостаточно/);
});
test('238 vs 375 on C cannot borrow from D, no writer reached', () => {
  const p = plan();
  p.temporary[0] = entry(C, 161 * MiB, 'temp');
  let writes = 0;
  const run = opts => { assertProfileSpace(p, opts); writes++; };
  assert.throws(() => run(disk(238, 9999)), /375 МБ.*238 МБ/);
  for (const key of ['stat', 'statfs'])
    assert.throws(() => run({...disk(), [key]() { throw Error('offline'); }}), /offline/);
  assert.equal(writes, 0);
});
test('invalid measurements fail closed', () => {
  for (const info of [{}, {bavail: -1, bsize: -1}, {bavail: 1, bsize: 0},
    {bavail: '999999999', bsize: 1}, {bavail: 2n ** 60n, bsize: 1}])
    assert.throws(() => assertProfileSpace(plan(), {...disk(), statfs: () => info}), RangeError);
  assert.throws(() => assertProfileSpace(plan(), {...disk(), stat: () => ({})}), RangeError);
});
test('invalid reserves, sizes and plan entries are rejected', () => {
  for (const n of [-1, 0.1, NaN, 2 ** 53]) {
    assert.throws(() => assertProfileSpace(plan(), {...disk(), reserve: n}), RangeError);
    assert.throws(() => assertProfileSpace({...plan(), worlds: [entry(C, n, 'w')]}, disk()), RangeError);
  }
  assert.throws(() => assertProfileSpace({...plan(), temporary: undefined}, disk()), /temporary/);
  assert.throws(() => assertProfileSpace({...plan(), profile: [{path: '', bytes: 1}]}, disk()), /absolute/);
});
test('unsafe free space is rejected before budgeting', () => {
  const statfs = () => ({bavail: 2n ** 54n, bsize: 1n});
  assert.throws(() => assertProfileSpace(plan(), {...disk(), statfs}), RangeError);
});
test('one volume accepts MAX_SAFE_INTEGER bytes but rejects one extra byte for lack of space', () => {
  const max = Number.MAX_SAFE_INTEGER;
  const opts = {
    reserve: 0,
    stat: () => ({dev: 1}),
    statfs: () => ({bavail: BigInt(max), bsize: 1n})
  };
  const p = {
    profile: [entry(C, max - 1, 'profile')], worlds: [entry(C, 1, 'world')],
    temporary: [], artifacts: [], jars: []
  };
  const {volumes} = assertProfileSpace(p, opts);
  assert.equal(volumes.length, 1);
  assert.equal(volumes[0].available, max);
  assert.equal(volumes[0].required, max);
  p.artifacts.push(entry(C, 1, 'final'));
  assert.throws(() => assertProfileSpace(p, opts), /Недостаточно места для профиля/);
});
const sha256 = 'a'.repeat(64);
const jar = (dir, i) => ({...entry(dir, MiB, i + '.jar'), sha256, immutable: true});
const proof = ({target}) => ({source, target, immutable: true, pinned: true,
  canLink: true, verifiedSha256: sha256, verifiedBytes: MiB});
test('142 JARs need evidence per destination, frozen worlds always cost two copies', () => {
  const p = plan();
  p.worlds = Object.freeze(p.worlds.map(w => Object.freeze({...w, sha256, immutable: true})));
  p.jars = Array.from({length: 142}, (_, i) => jar(C, i));
  assert.equal(assertProfileSpace(p, disk()).volumes[0].required, 356 * MiB);
  assert.throws(() => assertProfileSpace(p, disk(238)), /Недостаточно/);
  const result = assertProfileSpace(p, {...disk(214), verifyLink: proof});
  assert.equal(result.volumes[0].required, 214 * MiB);
  assert.deepEqual(result.links.map(l => l.target), p.jars.map(j => j.path));
});
test('incomplete proof, untrusted flags, unavailable source or other device cost full size', () => {
  const p = {...plan(), jars: [jar(C, 1), jar(D, 2)]};
  for (const change of [{immutable: false}, {pinned: false}, {canLink: false},
    {verifiedSha256: 'b'.repeat(64)}, {verifiedBytes: 0}, {target: D}, {source: D}, null]) {
    const verifyLink = request => {
      if (!change) throw Error('unavailable');
      return {...proof(request), ...change};
    };
    assert.deepEqual(assertProfileSpace(p, {...disk(), verifyLink}).volumes.map(v => v.required),
      [215 * MiB, 266 * MiB]);
  }
  assert.deepEqual(assertProfileSpace(p, {...disk(), verifyLink: proof}).volumes.map(v => v.required),
    [214 * MiB, 266 * MiB]);
});
test('malformed hash never qualifies and destination device changes abort', () => {
  const p = {...plan(), jars: [jar(C, 1)]};
  const invalid = {...p, jars: [{...p.jars[0], sha256: 'bad'}]};
  const result = assertProfileSpace(invalid, {...disk(), verifyLink: r => ({...proof(r), verifiedSha256: r.sha256})});
  assert.equal(result.volumes[0].required, 215 * MiB);
  const opts = disk(), original = opts.stat;
  let observed = false;
  opts.stat = target => {
    if (target !== C) return original(target);
    if (observed) return {dev: 3};
    observed = true;
    return {dev: 1};
  };
  assert.throws(() => assertProfileSpace(p, {...opts, verifyLink: proof}), /volume changed/);
});
test('Windows destinations require a drive root or complete UNC share', {
  skip: path.sep !== '\\'
}, () => {
  for (const target of ['/profiles/p', '\\profiles\\p', '\\\\', '\\\\server',
    '\\\\server\\', '///profiles/p', 'C:profiles\\p', '\\\\?\\C:\\p', '\\\\.\\share']) {
    const p = plan();
    p.profile[0].path = target;
    assert.throws(() => assertProfileSpace(p, disk()), /absolute destination/);
  }
  const p = {...plan(), jars: [jar(C, 1)]};
  p.jars[0].path = '/profiles/p.jar';
  assert.throws(() => assertProfileSpace(p, {...disk(), verifyLink: proof}), /absolute destination/);
});
test('Windows link sources must also identify a volume', {skip: path.sep !== '\\'}, () => {
  const p = {...plan(), jars: [jar(C, 1)]};
  for (const [candidate, valid] of [['/cache/a.jar', false], ['\\cache\\a.jar', false],
    ['\\\\server', false], ['\\\\server\\share\\a.jar', true], ['Z:/cache/a.jar', true]]) {
    const opts = disk(), original = opts.stat;
    let inspected = false;
    opts.stat = value => {
      if (value !== candidate) return original(value);
      inspected = true;
      return original(source);
    };
    opts.verifyLink = r => ({...proof(r), source: candidate});
    const result = assertProfileSpace(p, opts);
    assert.equal(inspected, valid);
    assert.equal(result.links.length, valid ? 1 : 0);
    assert.equal(result.volumes[0].required, (valid ? 214 : 215) * MiB);
  }
});
test('a smaller reading on the same device cannot hide an unsafe product', () => {
  for (const args of [[500, 2n ** 40n], [2n ** 40n, 500]])
    assert.throws(() => assertProfileSpace(plan(), disk(...args, true)), RangeError);
  const max = BigInt(Number.MAX_SAFE_INTEGER);
  const opts = {...disk(), statfs: () => ({bavail: max, bsize: 1n})};
  assert.equal(assertProfileSpace(plan(), opts).volumes[0].available, Number.MAX_SAFE_INTEGER);
});
test('unsafe free space on the initial JAR probe aborts immediately', () => {
  const p = {...plan(), jars: [jar(C, 1)]};
  let calls = 0;
  const statfs = () => ({bavail: ++calls === 1 ? 2n ** 40n : 500n, bsize: BigInt(MiB)});
  assert.throws(() => assertProfileSpace(p, {...disk(), verifyLink: proof, statfs}), RangeError);
  assert.equal(calls, 1);
});
