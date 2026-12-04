'use strict';
// NOT RUN in T0; fault tests need disposable write permission.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {withLock}=require('../lib/artifact-copy-lock.cjs');
const {bytes,sha}=require('../lib/artifact-copy-commit.cjs');
const {artifactCopy}=require('../lib/artifact-copy.cjs');
const sandbox=process.env.PD_COPY_TEST_ROOT||path.resolve(__dirname,'../.work/t0-copy-tests');
fs.mkdirSync(sandbox,{recursive:true});
if(!sandbox||!path.isAbsolute(sandbox))throw Error('Approved sandbox required');
function make(t){
  const root=fs.mkdtempSync(path.join(sandbox,'fault-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const worker=path.join(root,'w');fs.mkdirSync(path.join(worker,'files/in'),{recursive:true});
  const data=Buffer.from('abc');fs.writeFileSync(path.join(worker,'files/in/a'),data);
  const a={sourcePath:'files/in/a',path:'files/out/a',expectedSourceHash:sha(data),expectedSize:3,expectedHash:null};
  const ctx={originalRoot:root,workerRoot:worker,workerId:'w',workId:'work',mappingId:'map',active:true,approved:true,
    readPaths:['files/in'],writePaths:['files/out'],goalPaths:['files'],resolveMapped:p=>path.join(worker,p)};
  return {root,worker,a,ctx,target:path.join(worker,a.path),call:()=>artifactCopy(a,a,()=>ctx)};
}
test('legacy PID lock namespace, contention and stale fail closed',t=>{
  const f=make(t);fs.mkdirSync(path.join(f.root,'.history'));
  const lock=path.join(f.root,'.history/write.lock');fs.writeFileSync(lock,String(process.pid));
  assert.throws(()=>withLock(f.root,()=>assert.fail('entered'),0),/lock_busy/);
  assert.equal(fs.readFileSync(lock,'utf8'),String(process.pid));fs.unlinkSync(lock);
  withLock(f.root,()=>{assert.equal(fs.readFileSync(lock,'utf8'),String(process.pid));
    assert.throws(()=>withLock(f.root,()=>assert.fail('nested'),0),/lock_busy/);});
  assert(!fs.existsSync(lock));
});
test('source modified through open handle cannot be accepted',t=>{
  const f=make(t),original=fs.readSync;let changed=false;
  fs.readSync=(...a)=>{if(!changed){changed=true;fs.writeFileSync(path.join(f.worker,'files/in/a'),'longer');}return original(...a);};
  try{assert.throws(()=>f.call(),/file_changed/);}finally{fs.readSync=original;}
  assert(!fs.existsSync(f.target));
});
test('mapping change immediately before commit is refused',t=>{
  const f=make(t);let n=0;
  assert.throws(()=>artifactCopy(f.a,f.a,()=>{if(++n===3)return {...f.ctx,mappingId:'changed'};return f.ctx;}),/stale_mapping/);
  assert(!fs.existsSync(f.target));
});
test('post-publish corrupt readback produces reconciliation_required',t=>{
  const f=make(t),unlink=fs.unlinkSync;
  fs.unlinkSync=p=>{const r=unlink(p);if(path.basename(p).startsWith('.artifact-copy-'))fs.writeFileSync(f.target,'bad');return r;};
  try{assert.equal(f.call().status,'reconciliation_required');}finally{fs.unlinkSync=unlink;}
  assert.equal(fs.readFileSync(f.target,'utf8'),'bad'); // Never silently remove published target.
});
test('parent swapped to junction before commit cannot reach outside',t=>{
  assert.equal(process.platform,'win32');
  const f=make(t),outside=path.join(f.root,'outside');fs.mkdirSync(outside);
  let calls=0;
  assert.throws(()=>artifactCopy(f.a,f.a,()=>{
    if(++calls===3){fs.mkdirSync(path.dirname(f.target),{recursive:true});fs.rmdirSync(path.dirname(f.target));
      fs.symlinkSync(outside,path.dirname(f.target),'junction');}
    return f.ctx;
  }));
  assert.deepEqual(fs.readdirSync(outside),[]);
});
