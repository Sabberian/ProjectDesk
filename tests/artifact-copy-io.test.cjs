'use strict';
// NOT RUN in T0. Run only in an approved disposable sandbox.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {artifactCopy}=require('../lib/artifact-copy.cjs');
const {sha,tempPath}=require('../lib/artifact-copy-commit.cjs');
const testRoot=process.env.PD_COPY_TEST_ROOT||path.resolve(__dirname,'../.work/t0-copy-tests');
fs.mkdirSync(testRoot,{recursive:true});
if(!testRoot||!path.isAbsolute(testRoot))throw Error('PD_COPY_TEST_ROOT must name an approved disposable sandbox');
function fixture(t,data=Buffer.from('binary\0\r\n'+ 'x'.repeat(21000))){
  const root=fs.mkdtempSync(path.join(testRoot,'copy-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const worker=path.join(root,'worker');fs.mkdirSync(path.join(worker,'files/in'),{recursive:true});
  fs.writeFileSync(path.join(worker,'files/in/a'),data);
  const a={sourcePath:'files/in/a',path:'files/out/a',expectedSourceHash:sha(data),expectedSize:data.length,expectedHash:null};
  const ctx={originalRoot:root,workerRoot:worker,workerId:'worker',workId:'work',mappingId:'map',
    active:true,approved:true,readPaths:['files/in'],writePaths:['files/out'],goalPaths:['files/in','files/out'],
    resolveMapped:p=>path.join(worker,p)};
  return {root,worker,data,a,ctx,call:(v=a,c=ctx)=>artifactCopy(v,v,()=>c),target:path.join(worker,a.path)};
}
test('large binary/CRLF and empty create, physical no-op, no overwrite',t=>{
  for(const data of [Buffer.alloc(0),Buffer.from('x\0\r\n'+ 'x'.repeat(21000))]){
    const f=fixture(t,data);assert.equal(f.call().status,'created');
    assert.deepEqual(fs.readFileSync(f.target),data);assert.throws(()=>f.call(),/conflict/);
    assert.equal(f.call({...f.a,expectedHash:f.a.expectedSourceHash}).status,'verified_noop');
    fs.writeFileSync(f.target,'foreign');assert.throws(()=>f.call({...f.a,expectedHash:sha('foreign')}));
    assert.equal(fs.readFileSync(f.target,'utf8'),'foreign');
  }
});
test('authorization/hash failures leave target absent',t=>{
  const f=fixture(t);
  for(const c of [null,{...f.ctx,readPaths:[]},{...f.ctx,writePaths:[]},{...f.ctx,goalPaths:[]},
    {...f.ctx,active:false},{...f.ctx,approved:false},{...f.ctx,reviewId:'r'},{...f.ctx,followUp:true},
    {...f.ctx,workerRoot:f.root},{...f.ctx,resolveMapped:p=>path.join(f.root,p)}]){
    assert.throws(()=>f.call(f.a,c));assert(!fs.existsSync(f.target));
  }
  assert.throws(()=>f.call({...f.a,expectedSourceHash:'0'.repeat(64)}));
  assert.throws(()=>f.call({...f.a,expectedSize:1}));assert(!fs.existsSync(f.target));
});
test('hardlinks rejected and unknown crash temp retained for explicit review',t=>{
  const f=fixture(t);fs.linkSync(path.join(f.worker,'files/in/a'),path.join(f.worker,'files/in/b'));
  assert.throws(()=>f.call());fs.unlinkSync(path.join(f.worker,'files/in/b'));
  fs.mkdirSync(path.dirname(f.target),{recursive:true});const tmp=tempPath(f.target,f.a);
  fs.writeFileSync(tmp,f.data);fs.linkSync(tmp,f.target);
  assert.throws(()=>f.call(),/conflict/);
  assert.equal(f.call({...f.a,expectedHash:f.a.expectedSourceHash}).status,'reconciliation_required');
  assert(fs.existsSync(tmp));fs.unlinkSync(tmp); // Test-owned fixture recovery, NOT product auto-cleanup.
  assert.equal(f.call({...f.a,expectedHash:f.a.expectedSourceHash}).status,'verified_noop');
  assert(!fs.existsSync(tmp));assert.equal(fs.statSync(f.target).nlink,1);
});
test('Windows junction and source symlink denied; privilege failure is not PASS',t=>{
  assert.equal(process.platform,'win32','This case must run on Windows');
  const f=fixture(t),outside=path.join(f.root,'outside');fs.mkdirSync(outside);
  fs.symlinkSync(outside,path.join(f.worker,'files/out'),'junction');
  assert.throws(()=>f.call());assert.deepEqual(fs.readdirSync(outside),[]);
});
test('faults before publication leave target absent',t=>{
  for(const method of ['writeSync','fsyncSync','linkSync']){
    const f=fixture(t),original=fs[method];let triggered=false;
    fs[method]=function(...args){
      // Do not fail the lock's PID write/flush; fail temp IO or publication.
      if(method==='linkSync'||(method==='writeSync'&&Buffer.isBuffer(args[1])&&fs.existsSync(tempPath(f.target,f.a))&&
          fs.fstatSync(args[0]).ino===fs.statSync(tempPath(f.target,f.a)).ino)||
        (method==='fsyncSync'&&fs.fstatSync(args[0]).size===f.data.length)){
        triggered=true;throw Object.assign(Error('injected'),{code:method==='linkSync'?'EPERM':'ENOSPC'});
      }
      return original.apply(this,args);
    };
    try{assert.throws(()=>f.call());}finally{fs[method]=original;}
    assert(triggered);assert(!fs.existsSync(f.target));
  }
});
test('concurrent target is preserved; cleanup failure returns unknown, never success',t=>{
  const f=fixture(t),link=fs.linkSync;
  fs.linkSync=(from,to)=>{fs.writeFileSync(to,'competitor',{flag:'wx'});return link(from,to);};
  try{assert.throws(()=>f.call());}finally{fs.linkSync=link;}
  assert.equal(fs.readFileSync(f.target,'utf8'),'competitor');
  const g=fixture(t),unlink=fs.unlinkSync;
  fs.unlinkSync=p=>{if(path.basename(p).startsWith('.artifact-copy-'))throw Object.assign(Error('cleanup'),{code:'EPERM'});return unlink(p);};
  try{assert.equal(g.call().status,'reconciliation_required');}finally{fs.unlinkSync=unlink;}
  assert.deepEqual(fs.readFileSync(g.target),g.data);
  assert.equal(g.call({...g.a,expectedHash:g.a.expectedSourceHash}).status,'verified_noop');
});
