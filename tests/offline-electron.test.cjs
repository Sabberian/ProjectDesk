'use strict';
// Pure fixtures: no native IO, archive read, network, third-party import or pack.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../scripts/offline-electron.cjs'), 'utf8');
const real = require('../scripts/offline-electron.cjs');
const { PIN } = real;
let passed = 0;
async function test(name, fn) { await fn(); passed++; console.log('PASS ' + name); }
const root = 'D:\\Immutable\\electron';
const request = () => ({ inputRoot: root, zipPath: root + '\\' + PIN.file, version: PIN.version, platform: 'win32', arch: 'x64' });
const options = () => ({
  dir: 'D:\\Stage', name: 'ProjectDesk', platform: 'win32', arch: 'x64',
  icon: 'D:\\Stage\\assets\\app.ico', out: 'D:\\Stage\\dist\\v3.0.2',
  win32metadata: { FileDescription: 'Project Desk', ProductName: 'Project Desk' },
  overwrite: true, asar: false, ignore: () => false
});
const block = Buffer.alloc(65536);
async function* zeros() {
  let left = PIN.size;
  while (left) { const n = Math.min(left, block.length); yield block.subarray(0,n); left -= n; }
}
function fixture() {
  const calls = { inspect: 0, stream: 0, load: 0, pack: 0, network: 0 };
  return {
    calls,
    io: {
      async inspect(p) {
        calls.inspect++;
        const file = p.endsWith('.zip');
        return { reparse: false, symlink: false, realPath: p, file, directory: !file, links: 1, size: PIN.size };
      },
      chunks() { calls.stream++; return zeros(); }
    },
    async load() {
      calls.load++;
      return { packager: async o => {
        calls.pack++;
        // Model the saved getElectronZipPath branch; no production package imported.
        if (!o.electronZipDir) { calls.network++; throw new Error('network forbidden'); }
        assert.equal(o.electronZipDir, root);
        assert.equal(o.electronVersion, PIN.version);
        assert.equal(o.download, undefined);
        return ['fixture-result'];
      } };
    }
  };
}
async function rejectsBeforeLoad(change, expected) {
  const f = fixture(), r = request(), o = options();
  change({ f, r, o });
  await assert.rejects(() => real.packOffline(r, o, f.io, f.load), expected);
  assert.equal(f.calls.load, 0); assert.equal(f.calls.pack, 0); assert.equal(f.calls.network, 0);
}
// Explicit synthetic digest seam ONLY in VM: production PIN is unchanged.
// Hash every synthetic byte with real SHA256, then remap the independently
// computed all-zero fixture digest to PIN. This does not claim a matching ZIP.
async function successModule() {
  const h = crypto.createHash('sha256'); for await (const b of zeros()) h.update(b);
  const fixtureDigest = h.digest('hex');
  const box = { module: { exports: {} }, Buffer, require(id) {
    if (id === 'node:path') return path;
    assert.equal(id, 'node:crypto');
    return { createHash(algorithm) {
      assert.equal(algorithm, 'sha256');
      const hash = crypto.createHash(algorithm);
      return { update(b) { hash.update(b); }, digest(format) {
        assert.equal(format, 'hex');
        const got = hash.digest(format);
        assert.equal(got, fixtureDigest);
        return PIN.sha256;
      } };
    } };
  } };
  vm.runInNewContext(source, box, { filename: 'offline-electron.cjs' });
  // VM Object.prototype differs: create options inside the same realm.
  return { api: box.module.exports, makeOptions(o) {
    box.fixtureOptions = o;
    return vm.runInNewContext('({...fixtureOptions})', box);
  } };
}
(async () => {
  for (const [key, value] of [['version','42.11.17'],['platform','linux'],['arch','arm64']]) {
    await test('reject target ' + key, () => rejectsBeforeLoad(({r}) => { r[key] = value; }, /target mismatch/));
  }
  for (const bad of [undefined, '', 'relative', 'D:electron', '\\\\server\\share', '\\\\?\\D:\\a', 'd:\\input',
    'D:\\a\\..\\b', 'D:\\a\\.\\b', 'D:\\a\\b.', 'D:\\a\\b ', 'D:\\a:ads', 'D:\\NUL', 'D:\\a\\CON.txt',
    'D:/input', 'D:\\a\\', 'D:\\a\\x~1', "D:\\a\\quote'"]) {
    await test('reject root ' + JSON.stringify(bad), () => rejectsBeforeLoad(({r}) => { r.inputRoot = bad; }, /OFFLINE_ELECTRON/));
  }
  for (const zip of ['D:\\Other\\' + PIN.file, root + '\\..\\' + PIN.file, root + '\\electron-v42.11.18-win32-arm64.zip']) {
    await test('reject ZIP ' + zip, () => rejectsBeforeLoad(({r}) => { r.zipPath = zip; }, /OFFLINE_ELECTRON/));
  }
  await test('reject unknown request keys', () => rejectsBeforeLoad(({r}) => { r.fallback = true; }, /request keys/));
  for (const key of ['download','electronZipDir','electronVersion','prebuiltAsar','afterExtract','skipChecksum','all']) {
    await test('reject option ' + key, () => rejectsBeforeLoad(({o}) => { o[key] = true; }, /unsupported pack option/));
  }
  for (const key of ['arch','platform']) await test('reject pack ' + key, () => rejectsBeforeLoad(({o}) => { o[key]='all'; }, /pack target mismatch/));
  await test('missing file', () => rejectsBeforeLoad(({f}) => { f.io.inspect=async()=>{throw new Error('ENOENT');}; }, /ENOENT/));
  const ancestors = ['D:\\','D:\\Immutable',root,root+'\\'+PIN.file];
  for (const target of ancestors) {
    await test('reparse at ' + target, () => rejectsBeforeLoad(({f}) => {
      const prior=f.io.inspect; f.io.inspect=async p=>({...await prior(p), reparse:p===target});
    }, /reparse/));
  }
  for (const delta of [{reparse:undefined},{symlink:true},{realPath:'D:\\Outside'},{links:2},{file:false},{size:PIN.size-1}]) {
    await test('reject metadata ' + JSON.stringify(delta), () => rejectsBeforeLoad(({f}) => {
      const prior=f.io.inspect; f.io.inspect=async p=>({...await prior(p), ...(p.endsWith('.zip')?delta:{})});
    }, /OFFLINE_ELECTRON/));
  }
  await test('stream IO error', () => rejectsBeforeLoad(({f}) => { f.io.chunks=async function*(){throw new Error('EIO');}; }, /EIO/));
  await test('short stream', () => rejectsBeforeLoad(({f}) => { f.io.chunks=async function*(){yield Buffer.from('abc');}; }, /stream size/));
  await test('non-buffer stream', () => rejectsBeforeLoad(({f}) => { f.io.chunks=async function*(){yield 'abc';}; }, /invalid byte/));
  await test('oversize stream', () => rejectsBeforeLoad(({f}) => { f.io.chunks=async function*(){yield* zeros();yield Buffer.from('x');}; }, /stream too large/));
  await test('correct size WRONG real SHA', () => rejectsBeforeLoad(()=>{}, /SHA256 mismatch/));
  const sim = await successModule();
  await test('synthetic valid digest -> exact local options once', async () => {
    const f=fixture(); const result=await sim.api.packOffline(request(),sim.makeOptions(options()),f.io,f.load);
    assert.deepEqual(result,['fixture-result']); assert.equal(f.calls.load,1); assert.equal(f.calls.pack,1);
    assert.equal(f.calls.network,0); assert.equal(f.calls.inspect,8);
  });
  await test('post-hash reparse -> no import', async () => {
    const f=fixture(); const prior=f.io.inspect;
    f.io.inspect=async p=>{const m=await prior(p);return {...m,reparse:f.calls.inspect>4};};
    await assert.rejects(()=>sim.api.packOffline(request(),sim.makeOptions(options()),f.io,f.load),/reparse/);
    assert.equal(f.calls.load,0);
  });
  await test('pack failure propagates once; no network retry', async () => {
    const f=fixture(); f.load=async()=>{f.calls.load++;return {packager:async()=>{f.calls.pack++;throw new Error('PACK_FAILED');}};};
    await assert.rejects(()=>sim.api.packOffline(request(),sim.makeOptions(options()),f.io,f.load),/PACK_FAILED/);
    assert.equal(f.calls.load,1);assert.equal(f.calls.pack,1);assert.equal(f.calls.network,0);
  });
  console.log(JSON.stringify({passed, failed:0, scope:'PURE_FIXTURES', productionArchiveRead:false, nativeIOExecuted:false, thirdPartyImported:false}));
})().catch(error=>{console.error(error);process.exitCode=1;});
