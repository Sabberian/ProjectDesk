'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const { createHash } = require('node:crypto');
const { spawn } = require('node:child_process');
const { EventEmitter, once } = require('node:events');
const { PassThrough } = require('node:stream');
const root = path.resolve(__dirname, '..');
const wrapperPath = path.join(root, 'lib/readonly-source-reader.cjs');
const source = fs.readFileSync(wrapperPath, 'utf8');
const VERSION = 'pdr-1.0.0';
const good = { protocol: 1, version: VERSION, ok: true, volumeId: '0123456789abcdef', rootId: 'ab'.repeat(16) };
const base = { canonicalBase: 'C:/Fixture', volumeId: good.volumeId, rootId: good.rootId };
const relative = 'work/moex_archive.py';
const payload = Buffer.from([0xef, 0xbb, 0xbf, 65, 13, 10, 0, 0xff]);
function success(bytes = payload) {
  return { ...good, byteLength: bytes.length, mtimeTicks: '133000000000000000', content: bytes.toString('base64') };
}
function loadWrapper({ reply = success(), scenario = 'success', validation = 'passed', hash = null } = {}) {
  const executable = Buffer.from('mock binary, not native evidence');
  const manifest = Buffer.from(JSON.stringify({
    schema: 1, version: VERSION, protocol: 1,
    sha256: hash || createHash('sha256').update(executable).digest('hex'),
    windowsValidation: { status: validation, receiptSha256: validation === 'passed' ? '1'.repeat(64) : null },
  }));
  const observed = { spawns: 0, kills: 0, closed: false };
  const fakeFs = { async open(name) {
    if(scenario==='absent'&&name.endsWith('.exe'))throw Object.assign(Error('missing'),{code:'ENOENT'});
    const data = name.endsWith('.json') ? manifest : executable;
    return {
      async stat() { return { isFile: () => true, nlink: 1, size: data.length, mtimeMs: 1, ctimeMs: 1 }; },
      async read(buffer, offset, length, position) {
        const n = Math.min(length, Math.max(0, data.length - position));
        data.copy(buffer, offset, position, position + n); return { bytesRead: n };
      },
      async close() {},
    };
  }};
  let instance;
  const spawnFake = (file, args, options) => {
    observed.spawns++; observed.options = options; observed.file = file; observed.args = args;
    const c = new EventEmitter(); instance = c;
    c.stdin = new PassThrough(); c.stdout = new PassThrough(); c.stderr = new PassThrough();
    c.kill = () => {
      observed.kills++;
      setImmediate(() => { observed.closed = true; c.emit('close', null, 'SIGTERM'); });
      return true;
    };
    c.stdin.on('finish', () => setImmediate(() => {
      if (scenario === 'timeout' || scenario === 'cancel') return;
      if (scenario === 'crash') { observed.closed = true; c.emit('close', 3, null); return; }
      if (scenario === 'stderr') c.stderr.write('fixture-only diagnostic');
      else if (scenario === 'oversize') c.stdout.write(Buffer.alloc(1572865, 65));
      else c.stdout.write(scenario === 'truncated' ? '{"protocol":' : JSON.stringify(reply));
      if (!['stderr', 'oversize'].includes(scenario)) {
        observed.closed = true; c.emit('close', 0, null);
      }
    }));
    return c;
  };
  const realRequire = createRequire(wrapperPath);
  const context = {
    module: { exports: {} }, __dirname: path.dirname(wrapperPath), Buffer,
    process: { platform: 'win32', arch: 'x64', env: {
      SystemRoot: 'C:/Windows', PROJECT_DESK_SOURCE_TOKEN: 'never-forward-source',
      PROJECT_DESK_SOURCE_ADMIN_TOKEN: 'never-forward-admin', OTHER_SECRET: 'secret',
      NODE_OPTIONS: '--require attacker', PATH: 'untrusted',
    }},
    require: name => name === 'node:fs/promises' ? fakeFs :
      name === 'node:child_process' ? { spawn: spawnFake } : realRequire(name),
    setTimeout: scenario === 'timeout' ? (fn => setTimeout(fn, 20)) : setTimeout,
    clearTimeout,
  };
  vm.runInNewContext(source + '\nmodule.exports = { ...module.exports, decode, request, environment };', context, { filename: wrapperPath });
  return { api: context.module.exports, observed, child: () => instance };
}
test('wrapper uses exact bytes/BOM/CRLF and trusted fixed executable without inherited capabilities', async () => {
  const { api, observed } = loadWrapper();
  const result = await api.readFile(base, relative);
  assert.equal(result.content, payload.toString('base64'));
  assert.equal(result.sha256, createHash('sha256').update(payload).digest('hex'));
  assert.equal(result.byteLength, payload.length);
  assert.equal(result.originalPath, base.canonicalBase + '/' + relative);
  assert.match(result.readCompletedAt, /Z$/);
  assert.equal(observed.spawns, 1);
  assert.equal(observed.options.shell, false);
  assert.equal(observed.options.windowsHide, true);
  assert.deepEqual(Object.keys(observed.options.env), ['SystemRoot']);
  assert.equal(observed.args.length, 0);
  assert.equal(observed.file, path.join(root, 'assets/native/win32-x64/readonly-source.exe'));
});
test('verifyBase returns the P1 identity contract', async () => {
  const { api } = loadWrapper({ reply: good });
  const result = await api.verifyBase(base.canonicalBase);
  assert.equal(JSON.stringify(result), JSON.stringify(base));
});
for (const options of [{ validation: 'pending' }, { hash: '0'.repeat(64) }]) {
  test('unvalidated or mismatched installation cannot start a helper ' + JSON.stringify(options), async () => {
    const { api, observed } = loadWrapper(options);
    await assert.rejects(api.readFile(base, relative), { code: 'READER_UNAVAILABLE' });
    assert.equal(observed.spawns, 0);
  });
}
for (const scenario of ['crash', 'truncated', 'oversize', 'stderr', 'timeout']) {
  test('wrapper fails without partial output: ' + scenario, async () => {
    const { api, observed } = loadWrapper({ scenario });
    await assert.rejects(api.readFile(base, relative), { code: scenario === 'timeout' ? 'READ_TIMEOUT' : 'READER_UNAVAILABLE' });
    assert.equal(observed.closed, true);
    assert.equal(observed.spawns, 1);
    if (['oversize', 'stderr', 'timeout'].includes(scenario)) assert.ok(observed.kills >= 1);
  });
}
test('missing helper denies reads before spawn',async()=>{
  const {api,observed}=loadWrapper({scenario:'absent'});
  await assert.rejects(api.readFile(base,relative),{code:'READER_UNAVAILABLE'});
  assert.equal(observed.spawns,0);
});
test('abort terminates only its child and settles after close', async () => {
  const { api, observed } = loadWrapper({ scenario: 'cancel' });
  const controller = new AbortController();
  const result = api.readFile(base, relative, { signal: controller.signal });
  while (!observed.spawns) await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  await assert.rejects(result, { code: 'SOURCE_REVOKED' });
  assert.equal(observed.kills, 1);
  assert.equal(observed.closed, true);
});
for (const change of [
  { byteLength: 1048577 }, { byteLength: 1 }, { content: '!!!!' }, { content: 'Zh==' },
  { mtimeTicks: '-1' }, { mtimeTicks: '9999999999999999999' },
  { rootId: 'cd'.repeat(16) }, { protocol: 2 }, { version: 'other' }, { extra: 'unexpected' },
]) {
  test('strict native response rejects ' + Object.keys(change).join(','), () => {
    const { api } = loadWrapper();
    assert.throws(() => api.decode(Buffer.from(JSON.stringify({ ...success(), ...change })), true,
      { ...base, relativePath: relative }));
  });
}
test('malformed error response never forwards content or native diagnostics', () => {
  const { api } = loadWrapper();
  assert.throws(() => api.decode(Buffer.from(JSON.stringify({
    protocol: 1, version: VERSION, ok: false, code: 'SOURCE_BUSY', content: 'private',
  })), true, base), { code: 'READER_UNAVAILABLE' });
});
test('lexical denial precedes process creation', async () => {
  const { api, observed } = loadWrapper();
  for (const p of ['../secret', 'work/moex_archive.py:stream', 'WORK/moex_archive.py', 'work/MOEX_A~1.PY']) {
    await assert.rejects(api.readFile(base, p));
  }
  assert.equal(observed.spawns, 0);
});

// Real Windows fixtures are opt-in only to the P5 approved isolated recipe.
// A skipped suite is NOT native validation; PD_NATIVE_READER_TESTS=1 must be
// present in its receipt. No symlink-privilege failures are silently skipped.
const nativeEnabled = process.platform === 'win32' && process.env.PD_NATIVE_READER_TESTS === '1';
const native = path.join(root, '.work/work17-readonly-source/build/Release/readonly-source.exe');
const driver = path.join(root, '.work/work17-readonly-source/build/Release/readonly-source-fixture.exe');
const slash = p => p.replace(/\\/g, '/');
const wire = (dir, rel, id) => ['PDR1', rel ? 'READ' : 'VERIFY', Buffer.from(slash(dir)).toString('hex'),
  rel ? Buffer.from(rel).toString('hex') : '-', id?.volumeId || '-', id?.rootId || '-'].join('\n') + '\n';
// Fixture framing only: preserve every character except one CR before LF.
function fixtureLines(onLine) {
  let pending = '';
  return {
    push(chunk) {
      pending += chunk;
      for (;;) {
        const n = pending.indexOf('\n');
        if (n < 0) return;
        const end = n > 0 && pending[n - 1] === '\r' ? n - 1 : n;
        const line = pending.slice(0, end);
        pending = pending.slice(n + 1);
        onLine(line);
      }
    },
    finish() { assert.equal(pending, '', 'unterminated fixture line'); },
  };
}
function barrierPhase(line) {
  assert.match(line, /^BARRIER (base-open|parents-open|locked|read)$/);
  return line.slice(8);
}
function readyLine(line) { assert.equal(line, 'READY'); }
test('fixture framing accepts LF/CRLF and split chunks without relaxing line grammar', () => {
  for (const ending of ['\n', '\r\n']) {
    const input = ['base-open', 'parents-open', 'locked', 'read']
      .map(phase => 'BARRIER ' + phase + ending).join('');
    for (let split = 0; split <= input.length; split++) {
      const phases = [], parser = fixtureLines(line => phases.push(barrierPhase(line)));
      parser.push(input.slice(0, split)); parser.push(input.slice(split)); parser.finish();
      assert.deepEqual(phases, ['base-open', 'parents-open', 'locked', 'read']);
    }
    const inputReady = 'READY' + ending;
    for (let split = 0; split <= inputReady.length; split++) {
      let count = 0;
      const parser = fixtureLines(line => { readyLine(line); count++; });
      parser.push(inputReady.slice(0, split)); parser.push(inputReady.slice(split)); parser.finish();
      assert.equal(count, 1);
    }
  }
  for (const bad of ['BARRIER unknown\n', ' BARRIER read\n', 'BARRIER read \r\n',
    'BARRIER re\rad\n', 'BARRIER read\r\r\n', '\n']) {
    assert.throws(() => fixtureLines(barrierPhase).push(bad));
  }
  for (const bad of ['NOT READY\n', 'READY \n', 'READY\r\r\n']) {
    assert.throws(() => fixtureLines(readyLine).push(bad));
  }
  const partial = fixtureLines(barrierPhase);
  partial.push('BARRIER read\r');
  assert.throws(() => partial.finish());
});
// Node maps Windows sharing/lock violations to EBUSY. Only accept that
// specific rename outcome; ACL, missing-path and other errors remain failures.
function renameBlocked(error) {
  assert.equal(error.code, 'EBUSY', 'unexpected fixture rename error: ' + error.message);
  assert.equal(error.syscall, 'rename');
}
function runNative(data, exe = native, args = [], onPhase) {
  return new Promise((resolve, reject) => {
    const c = spawn(exe, args, { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = '', failure;
    const phases = onPhase && fixtureLines(line => {
      const command = onPhase(barrierPhase(line));
      c.stdin.write(command || 'C');
    });
    const timer = setTimeout(() => { failure = new Error('fixture deadline'); c.kill(); }, 10000);
    c.on('error', e => { failure = e; });
    c.stdin.on('error', e => { failure ||= e; });
    c.stdout.on('data', b => { out += b; if (out.length > 1572864) { failure = new Error('unbounded output'); c.kill(); } });
    c.stderr.on('data', b => {
      err += b;
      if (!onPhase) return;
      if (failure) return;
      try { phases.push(b); }
      catch (e) { failure = e; c.kill(); }
    });
    c.on('close', (code, signal) => {
      clearTimeout(timer);
      if (failure) return reject(failure);
      try {
        assert.equal(code, 0, 'native process failure: ' + err);
        assert.equal(signal, null);
        if (!onPhase) assert.equal(err, '');
        else phases.finish();
        resolve(JSON.parse(out));
      } catch (e) { reject(e); }
    });
    if (onPhase) c.stdin.write(data); else c.stdin.end(data);
  });
}
async function held(mode, file) {
  const c = spawn(driver, [mode, file], { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
  c.stdin.on('error', () => {});
  const closed = new Promise((resolve, reject) => {
    c.on('error', reject); c.on('close', code => resolve(code));
  });
  let readyFailure;
  const ready = new Promise((resolve, reject) => {
    let count = 0;
    const lines = fixtureLines(line => {
      readyLine(line); assert.equal(++count, 1, 'duplicate READY'); resolve();
    });
    c.stdout.on('data', b => {
      try { lines.push(b); }
      catch (e) { readyFailure = e; reject(e); c.kill(); }
    });
    c.stdout.on('end', () => {
      try { lines.finish(); }
      catch (e) { readyFailure = e; reject(e); c.kill(); }
    });
    c.on('error', reject);
    c.on('close', () => reject(new Error('fixture failed before READY')));
  });
  const timer = setTimeout(() => c.kill(), 10000);
  try { await ready; }
  catch (e) { clearTimeout(timer); await closed.catch(() => {}); throw e; }
  return async () => { c.stdin.end('C'); const code = await closed; clearTimeout(timer); assert.equal(code, 0); if (readyFailure) throw readyFailure; };
}
test('real Windows handle-based fixture suite (P5 receipt required)', { skip: !nativeEnabled, timeout: 120000 }, async t => {
  assert.ok(fs.statSync(native).isFile()); assert.ok(fs.statSync(driver).isFile());
  const parent = path.join(root, '.work/work17-readonly-source/runs');
  fs.mkdirSync(parent, { recursive: true });
  const run = fs.mkdtempSync(path.join(parent, 'native-'));
  const junctions = [];
  function linkDirectory(target,link) {
    for(const entry of [link,target]){
      assert.ok(path.resolve(entry).startsWith(run+path.sep));
      assert.equal(fs.realpathSync.native(path.dirname(entry)),path.dirname(entry));
    }
    fs.symlinkSync(target,link,'junction');
    junctions.push(link);
  }
  t.after(() => {
    assert.equal(path.dirname(run),parent);
    assert.equal(fs.realpathSync.native(run),run);
    // Remove only links created by this run, before removing their targets.
    for(const link of junctions.reverse()){
      assert.equal(fs.realpathSync.native(path.dirname(link)),path.dirname(link));
      assert.ok(fs.lstatSync(link).isSymbolicLink());
      fs.unlinkSync(link);
    }
    fs.rmSync(run,{recursive:true,maxRetries:5,retryDelay:100});
    assert.equal(fs.existsSync(run),false);
  });
  function make(name, bytes = payload) {
    const dir = path.join(run, name);
    fs.mkdirSync(path.join(dir, 'work'), { recursive: true });
    fs.writeFileSync(path.join(dir, relative), bytes);
    return dir;
  }
  const verify = dir => runNative(wire(dir));
  const read = (dir, id, rel = relative) => runNative(wire(dir, rel, id));
  function rejected(result, codes) {
    assert.equal(result.ok, false, 'unsafe case returned bytes');
    assert.ok(codes.includes(result.code), result.code);
    assert.equal(Object.hasOwn(result, 'content'), false);
  }
  const sha = bytes => createHash('sha256').update(bytes).digest('hex');
  const helperHash = sha(fs.readFileSync(native));
  await t.test('packaged pending candidate denies the exact native helper', async t => {
    const smoke = require('../scripts/smoke-readonly-source.cjs');
    const report = await smoke.inspectCandidate({ profile: 'pending-candidate' });
    assert.equal(report.validation, 'pending');
    assert.equal(report.readerEnabled, false);
    const [exe, manifest] = report.nativeResources;
    assert.equal(exe.sha256, helperHash);
    const packaged = require(path.join(smoke.candidatePath(), 'resources/app/lib/readonly-source-reader.cjs'));
    const dir = make('pending'), id = await verify(dir);
    assert.equal(id.ok, true);
    await assert.rejects(packaged.readFile({canonicalBase:slash(dir),volumeId:id.volumeId,rootId:id.rootId},relative),
      {code:'READER_UNAVAILABLE'});
    t.diagnostic('W17 PENDING '+helperHash+' '+manifest.sha256+' '+report.imageHash);
  });

  // Exercise the production child/close/decoder code against H directly in the
  // isolated fixture. No passed manifest is created or installed.
  const begin = source.indexOf('  const raw = await new Promise', source.indexOf('async function invoke('));
  const end = source.indexOf('async function verifyBase(', begin);
  assert.ok(begin > 0 && end > begin);
  const transport = vm.compileFunction(
    source.slice(0,source.indexOf('async function invoke(')) +
    '\nreturn async function fixtureRead(HELPER,spawn,data,expected,signal){' +
    'const read=true,started=performance.now(),readStartedAt=new Date().toISOString(),' +
    'remaining=LIMITS.deadlineMs,aborted=()=>signal.aborted;\n'+source.slice(begin,end),
    ['require','__dirname'])(createRequire(wrapperPath),path.dirname(wrapperPath));
  for (const [mode,title] of [
    ['timeout','real helper timeout retains slot until close without bytes'],
    ['cancel','real helper cancellation waits for close'],
    ['crash','real helper abnormal termination discards output'],
    ['truncate','real helper truncated response yields no bytes'],
  ]) await t.test(title, async t => {
    const dir=make(mode), id=await verify(dir);
    assert.equal(id.ok,true);
    const controller=new AbortController();
    const limiter=require('../lib/readonly-sources.cjs').createReadLimiter();
    const lease=limiter.acquire({}),start=performance.now();
    let atClose,killTime;
    let closed=false,started=false,cut=false,exit,signal,killed=false;
    const launch=(file,args,options)=>{
      assert.equal(file,native);
      const child=spawn(file,args,options);
      if(mode==='timeout'){
        const kill=child.kill.bind(child);
        child.kill=(...args)=>{
          killTime=performance.now()-start;
          killed=kill(...args);
          return killed;
        };
      }
      child.once('close',(code,sig)=>{atClose=limiter.usage().reads;closed=true;exit=code;signal=sig;});
      // Hold the final input byte until the real process has started.
      if(mode!=='truncate'){
        const finish=child.stdin.end.bind(child.stdin);
        child.stdin.end=data=>{
          child.stdin.write(data.slice(0,-2));
          child.once('spawn',()=>{
            started=true;
            if(mode==='timeout')return; // No EOF or abort. Only the production deadline can stop H.
            if(mode==='cancel')controller.abort();
            else killed=child.kill();
            finish();
          });
        };
      }else{
        child.once('spawn',()=>{started=true;});
        const push=child.stdout.push.bind(child.stdout);
        child.stdout.push=(chunk,...rest)=>{
          if(chunk?.length&&!cut){cut=true;return push(chunk.subarray(1),...rest);}
          return push(chunk,...rest);
        };
      }
      return child;
    };
    const expected={canonicalBase:slash(dir),relativePath:relative,volumeId:id.volumeId,rootId:id.rootId};
    try{
      await assert.rejects(transport(native,launch,wire(dir,relative,id),expected,controller.signal),error=>{
        assert.equal(error.code,mode==='timeout'?'READ_TIMEOUT':mode==='cancel'?'SOURCE_REVOKED':'READER_UNAVAILABLE');
        assert.equal(error.message,error.code);
        assert.deepEqual(Object.keys(error),['code']);
        assert.ok(started&&closed);
        assert.equal(atClose,1);
        assert.equal(limiter.usage().reads,1);
        return true;
      });
      if(mode==='timeout'){
        assert.equal(controller.signal.aborted,false);
        assert.ok(killTime>=lease.deadlineMs-10);
      }
    }finally{lease.release();}
    assert.equal(limiter.usage().reads,0);
    if(mode==='truncate'){assert.ok(cut);assert.equal(exit,0);assert.equal(signal,null);}
    else {assert.ok(signal||exit!==0);assert.ok(mode==='cancel'?controller.signal.aborted:killed);}
    assert.equal(sha(fs.readFileSync(native)),helperHash);
    t.diagnostic('W17 '+mode+' '+helperHash);
  });

  await t.test('fresh bytes, empty, BOM/CRLF, max and max+1', async () => {
    const dir = make('bytes'), id = await verify(dir); assert.equal(id.ok, true);
    for (const bytes of [payload, Buffer.from('проба'), Buffer.alloc(0), Buffer.alloc(1048576, 65), Buffer.from('new\r\n')]) {
      fs.writeFileSync(path.join(dir, relative), bytes);
      const result = await read(dir, id);
      assert.equal(result.ok, true); assert.equal(result.byteLength, bytes.length);
      assert.equal(result.content, bytes.toString('base64'));
    }
    fs.writeFileSync(path.join(dir, relative), Buffer.alloc(1048577, 65));
    rejected(await read(dir, id), ['FILE_TOO_LARGE']);
    fs.unlinkSync(path.join(dir, relative));
    rejected(await read(dir, id), ['SOURCE_UNAVAILABLE']);
  });
  await t.test('hardlinks rejected on final handle', async () => {
    const dir = make('hardlink'), id = await verify(dir);
    fs.linkSync(path.join(dir, relative), path.join(dir, 'second-link'));
    rejected(await read(dir, id), ['UNSAFE_PATH']);
  });
  await t.test('base identity replacement rejected', async () => {
    const dir = make('replace'), id = await verify(dir);
    fs.renameSync(dir, dir + '-old'); make('replace');
    rejected(await read(dir, id), ['SOURCE_CHANGED']);
  });
  await t.test('base junction, intermediate junction and final symlink rejected', async () => {
    const outside = make('outside'), sentinel = Buffer.from('isolated-outside-sentinel');
    fs.writeFileSync(path.join(outside, relative), sentinel);
    const alias = path.join(run, 'base-junction'); linkDirectory(outside, alias);
    rejected(await verify(alias), ['UNSAFE_PATH', 'SOURCE_UNAVAILABLE']);
    const dir = make('junction'), id = await verify(dir);
    fs.renameSync(path.join(dir, 'work'), path.join(dir, 'saved-work'));
    linkDirectory(path.join(outside, 'work'), path.join(dir, 'work'));
    rejected(await read(dir, id), ['UNSAFE_PATH', 'SOURCE_UNAVAILABLE']);
    // A real, operator-created file symlink on the isolated test volume.
    // The test account never needs permission to create links.
    const fixture = path.join(path.parse(root).root, 'PD17-fixture-101');
    const linkDir = path.join(fixture,'base'), link = path.join(linkDir,relative);
    const target = path.join(fixture,'outside',relative);
    for(const dir of [fixture,linkDir,path.dirname(link),path.dirname(target)])
      assert.equal(fs.realpathSync.native(dir),dir);
    assert.ok(fs.lstatSync(target).isFile());
    assert.ok(fs.lstatSync(link).isSymbolicLink());
    assert.equal(fs.readlinkSync(link),target);
    assert.deepEqual(fs.readFileSync(link),sentinel);
    const linkId = await verify(linkDir);
    assert.equal(linkId.ok,true);
    rejected(await read(linkDir, linkId), ['UNSAFE_PATH', 'SOURCE_UNAVAILABLE']);
    assert.ok(fs.lstatSync(link).isSymbolicLink());
  });
  await t.test('each nested allowlist directory rejects a junction', async () => {
    const rel = 'outputs/quantsmith-sandbox/monthly-demo/health.json';
    const parts = rel.split('/').slice(0, -1);
    for (let index = 0; index < parts.length; index++) {
      const dir = make('nested-' + index), id = await verify(dir);
      fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
      fs.writeFileSync(path.join(dir, rel), payload);
      const component = path.join(dir, ...parts.slice(0, index + 1));
      fs.renameSync(component, component + '-saved');
      linkDirectory(component + '-saved', component);
      rejected(await read(dir, id, rel), ['UNSAFE_PATH', 'SOURCE_UNAVAILABLE']);
    }
  });
  await t.test('canonical base aliases and nested base junction denied', async () => {
    const dir = make('base-policy');
    for (const bad of [dir[0].toLowerCase() + dir.slice(1), slash(dir) + '/.',
      slash(dir) + '/..', slash(dir) + ' ', '\\\\server\\share', '\\\\?\\' + dir,
      'C:relative', 'C:/PROGRA~1']) {
      rejected(await verify(bad), ['UNSAFE_PATH', 'SOURCE_UNAVAILABLE']);
    }
    const original = path.join(run, 'base-nested');
    fs.mkdirSync(path.join(original, 'inner'), { recursive: true });
    const alias = path.join(run, 'base-nested-link');
    linkDirectory(original, alias);
    rejected(await verify(path.join(alias, 'inner')), ['UNSAFE_PATH', 'SOURCE_UNAVAILABLE']);
  });
  await t.test('mapped section survives original handle: read must refuse', async () => {
    const dir = make('mapping'), id = await verify(dir);
    const release = await held('--mapped', path.join(dir, relative));
    try { rejected(await read(dir, id), ['SOURCE_BUSY', 'SOURCE_CHANGED']); }
    finally { await release(); }
  });
  await t.test('live write handle conflicts', async () => {
    const dir = make('writer'), id = await verify(dir);
    const release = await held('--writer', path.join(dir, relative));
    try { rejected(await read(dir, id), ['SOURCE_BUSY']); }
    finally { await release(); }
  });
  await t.test('barrier replacement before child open cannot escape', async t => {
    const sentinel = Buffer.from('work17-swap-outside-sentinel-c02b8408\r\n');
    const dir = make('swap'), outside = make('swap-outside', sentinel), id = await verify(dir);
    let attempts = 0, swap;
    const result = await runNative(wire(dir, relative, id), driver, ['--barrier', dir], phase => {
      if (phase !== 'base-open') return;
      assert.equal(++attempts, 1, 'duplicate base-open barrier');
      try {
        fs.renameSync(path.join(dir, 'work'), path.join(dir, 'old-work'));
      } catch (e) {
        renameBlocked(e);
        swap = 'blocked';
        return;
      }
      // A failure to create the junction is not a blocked rename or a PASS.
      linkDirectory(path.join(outside, 'work'), path.join(dir, 'work'));
      swap = 'succeeded';
    });
    assert.equal(attempts, 1, 'base-open rename attempt did not occur');
    assert.ok(['succeeded', 'blocked'].includes(swap));
    t.diagnostic('swap ' + swap);
    if (Object.hasOwn(result, 'content')) {
      assert.equal(typeof result.content, 'string');
      assert.equal(result.content.includes(sentinel.toString('base64')), false);
      assert.equal(Buffer.from(result.content, 'base64').includes(sentinel), false);
    }
    if (swap === 'succeeded') rejected(result, ['UNSAFE_PATH', 'SOURCE_UNAVAILABLE']);
    else if (!result.ok) rejected(result, ['SOURCE_CHANGED', 'SOURCE_BUSY']);
    else {
      assert.equal(result.ok, true);
      assert.equal(result.byteLength, payload.length);
      assert.equal(result.content, payload.toString('base64'));
      assert.deepEqual(Buffer.from(result.content, 'base64'), payload);
    }
  });
  await t.test('retained directory handles prevent rename swaps', async t => {
    const dir = make('retained'), id = await verify(dir);
    let checked = 0;
    const result = await runNative(wire(dir, relative, id), driver, ['--barrier', dir], phase => {
      if (phase === 'parents-open') {
        checked++;
        assert.throws(() => fs.renameSync(path.join(dir, 'work'), path.join(dir, 'moved')),
          e => { renameBlocked(e); return true; });
      }
    });
    assert.equal(checked, 1);
    t.diagnostic('retained directory rename blocked (EBUSY)');
    // A rename open can itself break RH; safe refusal is also expected.
    if (!result.ok) rejected(result, ['SOURCE_CHANGED']);
    else {
      assert.equal(result.ok, true);
      assert.equal(result.byteLength, payload.length);
      assert.equal(result.content, payload.toString('base64'));
    }
  });
  await t.test('final rename attempt breaks RH without returning bytes', async t => {
    const dir = make('rename-final'), id = await verify(dir);
    let rename, attempts = 0, outcome;
    const result = await runNative(wire(dir, relative, id), driver, ['--barrier', dir], phase => {
      if (phase !== 'locked') return;
      assert.equal(++attempts, 1, 'duplicate locked barrier');
      // Never use renameSync here: RH break can wait for the reader to close.
      // Capture rejection immediately, then assert it after the reader closes.
      rename = fs.promises.rename(path.join(dir, relative), path.join(dir, 'moved.py'))
        .then(() => { outcome = { status: 'succeeded' }; },
          error => { outcome = { status: 'blocked', error }; });
      return 'B';
    });
    assert.equal(attempts, 1, 'locked rename attempt did not occur');
    await rename;
    assert.ok(outcome);
    if (outcome.status === 'blocked') renameBlocked(outcome.error);
    t.diagnostic('final rename ' + outcome.status);
    rejected(result, ['SOURCE_CHANGED']);
  });
  await t.test('real RH break while reader is paused discards all bytes', async () => {
    const dir = make('break'), id = await verify(dir);
    let writer, writerClosed;
    try {
      const result = await runNative(wire(dir, relative, id), driver, ['--barrier', dir], phase => {
        if (phase !== 'locked') return;
        writer = spawn(driver, ['--writer', path.join(dir, relative)],
          { shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
        writerClosed = once(writer, 'close');
        writer.stdin.on('error', () => {});
        writer.stdin.end('C');
        return 'B'; // Native barrier waits for the actual oplock event, not a sleep.
      });
      rejected(result, ['SOURCE_CHANGED']);
    } finally {
      if (writer) { writer.kill(); await writerClosed; }
    }
  });
  await t.test('native independently rejects malformed/alias paths and oversized protocol', async () => {
    const dir = make('invalid'), id = await verify(dir);
    for (const rel of ['../secret', 'work//moex_archive.py', 'work/moex_archive.py:stream',
      'work/MOEX_A~1.PY', 'work/moex_archive.py.', '/work/moex_archive.py',
      'work/COM¹', '\\\\server\\share', 'C:work/moex_archive.py', 'WORK/moex_archive.py']) {
      rejected(await read(dir, id, rel), ['UNSAFE_PATH', 'ACCESS_DENIED']);
    }
    rejected(await runNative(wire(dir) + 'trailing'), ['INVALID_ARGUMENT']);
    rejected(await runNative('A'.repeat(16385)), ['INVALID_ARGUMENT']);
    rejected(await runNative('PDR1\nVERIFY\n'), ['INVALID_ARGUMENT']);
  });
});
