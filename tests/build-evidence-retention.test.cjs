'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {Diagnostics,verify,budget,applies,requireStageQuota}=require('../lib/build-evidence-store.cjs');
const {RunnerReceipts,hash,manifest}=require('../lib/runner-receipts.cjs');
const MiB=1024**2;
// Synthetic OS boundary only. No real disks, profile or PowerShell invocation.
function volumeFixture(t,root,receipts){
  const unit=1024**2;
  const b={version:1,disk:'disk',cap:8192*unit,file:path.join(root,'bound.vhdx'),
    stage:{root:path.join(root,'stage'),size:1792*unit,volume:'s',partition:'p1'},
    evidence:{root:path.join(root,'vault'),size:6300*unit,volume:'e',partition:'p2'}};
  fs.writeFileSync(b.file,'fixture');
  fs.mkdirSync(b.stage.root);fs.mkdirSync(b.evidence.root);
  const save=()=>fs.writeFileSync(path.join(receipts.root,'work17-volume.json'),JSON.stringify(b));
  save();
  t.mock.method(require('node:os'),'platform',()=>'win32');
  const host=t.mock.method(require('node:child_process'),'execFileSync',(_file,args,options)=>{
    assert.match(args.at(-1),/Get-VHD/);
    assert.deepEqual(JSON.parse(options.env.PD_CHECK),b);
    return 'bound';
  });
  const free=new Map([[b.stage.root,1792],[b.evidence.root,6300],[root,9000]]);
  const statfs=fs.statfsSync;
  t.mock.method(fs,'statfsSync',(file,...args)=>{
    if(!free.has(file))return statfs(file,...args);
    const blocks=free.get(file);
    return {bsize:unit,blocks,bavail:blocks,bfree:blocks};
  });
  return {b,save,host,free};
}
function fixture(t){
  const base=path.resolve(__dirname,'../.work');
  fs.mkdirSync(base,{recursive:true});
  const root=fs.realpathSync.native(fs.mkdtempSync(path.join(base,'retention-')));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const receipts=new RunnerReceipts(path.join(root,'receipts'));
  const recipe={id:'fixture',source:'files/work17-readonly-source/checkout',output:'dist',outputMB:64,outputFiles:40};
  const source=[],environment='fixture';
  const volume=volumeFixture(t,root,receipts);
  function start(){
    const job={writerProtocol:'W1',id:randomUUID(),projectId:randomUUID(),workId:randomUUID(),log:'',createdAt:new Date().toISOString()};
    const q=requireStageQuota(receipts,recipe);
    const d=new Diagnostics(receipts,recipe,job,source,environment,q);
    const stage=path.join(d.root,job.id);
    fs.mkdirSync(path.join(stage,'dist'),{recursive:true});
    fs.writeFileSync(path.join(stage,'dist','report.txt'),'original');
    d.stage(stage);
    return {d,job,stage};
  }
  return {start,receipts,recipe,source,environment,volume,root};
}
test('admission checks host, geometry, budgets and backing without writing a slot',t=>{
  const {receipts,recipe,volume:{b,save,host,free},root}=fixture(t);
  const admit=()=>requireStageQuota(receipts,recipe);
  for(const output of ['.work','.WORK/Desk-Writer','.work/desk-writer/a.log']){
    assert.throws(()=>requireStageQuota(receipts,{...recipe,output}),/reserved journal output/);
  }
  assert.throws(()=>requireStageQuota(receipts,{...recipe,local:true}),/isolated/);
  for(const workspaceMB of [-1,NaN,1153])assert.throws(()=>requireStageQuota(receipts,{...recipe,workspaceMB}),/stage budget/);
  assert.equal(admit().bytes,1088*MiB);
  b.cap++;save();assert.throws(admit,/geometry/);b.cap--;save();
  b.evidence.volume='s';save();assert.throws(admit,/geometry/);b.evidence.volume='e';save();
  for(const [dir,limit] of [[b.stage.root,1152],[b.evidence.root,1152],[root,8320]]){
    const original=free.get(dir);
    free.set(dir,limit-1);assert.throws(admit,/budget|backing/);
    free.set(dir,limit);assert.equal(admit().index,0);free.set(dir,original);
  }
  host.mock.mockImplementation(()=> 'wrong');
  assert.throws(admit,/host binding/);
  assert.deepEqual(fs.readdirSync(b.stage.root),[]);
  assert.deepEqual(fs.readdirSync(b.evidence.root),[]);
});
test('same paths with a different NTFS partition cannot consume a stale admission',t=>{
  const {receipts,recipe,source,environment,volume:{b,save}}=fixture(t);
  const q=requireStageQuota(receipts,recipe);
  b.stage.partition='replacement';save();
  assert.throws(()=>new Diagnostics(receipts,recipe,{writerProtocol:'W1'},source,environment,q),/admission changed/);
  assert.ok(!fs.existsSync(q.stage)&&!fs.existsSync(q.vault));
});
const delta=(stream,text,sequence)=>({stream,deltaBase64:Buffer.from(text).toString('base64'),sequence});
test('Work17 scope and inclusive size, count and log boundaries',()=>{
  const recipe={outputMB:64,outputFiles:33};
  assert.equal(applies({source:'files'}),false);
  assert.equal(applies({source:'files/work17-readonly-source/checkout'}),true);
  budget(recipe,[{size:16*MiB}],32*MiB);
  assert.throws(()=>budget(recipe,[{size:16*MiB+1}],32*MiB),/reserve/);
  assert.throws(()=>budget(recipe,[{size:0},{size:0}],0),/reserve/);
  assert.throws(()=>budget(recipe,[],32*MiB+1),/reserve/);
});
test('split UTF-8 bytes, both streams, no duplicate final stdout, durable offsets',t=>{
  const {d}=fixture(t).start(),b=Buffer.from('ёж');
  d.delta({stream:'stdout',deltaBase64:b.subarray(0,1).toString('base64'),sequence:0});
  d.delta(delta('stderr','warning',1));
  d.delta({stream:'stdout',deltaBase64:b.subarray(1).toString('base64'),sequence:2});
  d.finishStreams({stdout:'ёж',stderr:'warning',chunkCount:3},()=>assert.fail('duplicate'));
  assert.deepEqual(fs.readFileSync(path.join(d.dir,'stdout')),b);
  assert.equal(fs.readFileSync(path.join(d.dir,'stderr'),'utf8'),'warning');
  const checkpoint=JSON.parse(fs.readFileSync(path.join(d.dir,'checkpoint1.json')));
  assert.equal(checkpoint.sequence,3);assert.deepEqual(checkpoint.streams,d.state());
});
test('gaps, invalid bytes, caps and inconsistent final responses are incomplete',t=>{
  const {d}=fixture(t).start();
  d.delta(delta('stdout','abc',0));
  assert.throws(()=>d.delta({...delta('stderr','last',1),capReached:true}),/cap/);
  assert.equal(fs.readFileSync(path.join(d.dir,'stderr'),'utf8'),'last');
});
test('a gap cannot be repaired by a later matching sequence or final response',t=>{
  const {d,job,stage}=fixture(t).start();
  d.delta(delta('stdout','abc',0));
  assert.throws(()=>d.delta(delta('stdout','x',2)),/gap/);
  assert.throws(()=>d.delta({stream:'stderr',deltaBase64:'!!!'}),/base64/);
  assert.throws(()=>d.finishStreams({stdout:'ab',stderr:'',chunkCount:1}),/mismatch/);
  assert.throws(()=>d.finishStreams({stdout:'',stderr:'',chunkCount:2}),/missing chunk/);
  assert.throws(()=>d.finishStreams({stdout:'',stderr:''}),/missing chunk/);
  assert.throws(()=>d.finishStreams({stdout:'',stderr:'',chunkCount:1}),/stream mismatch/);
  assert.throws(()=>d.finishStreams({stdout:'abc',stderr:'lost',chunkCount:1}),/stream mismatch/);
  assert.throws(()=>d.delta(delta('stdout','no sequence')),/gap/);
  assert.throws(()=>d.delta(delta('stderr','late',1)),/gap/);
  assert.equal(d.seq,1);
  assert.equal(fs.readFileSync(path.join(d.dir,'stderr'),'utf8'),'');
  d.capture(stage,true);
  Object.assign(job,{terminal:true,exitCode:0,reason:'terminal'});
  assert.throws(()=>d.seal(job,true),/nonterminal/);
});
for(const fault of ['partial write','fsync']){
  test('failed stdout '+fault+' cannot spend the shared 32 MiB twice',t=>{
    const {start}=fixture(t),{d}=start();
    const limit=32*MiB,write=fs.writeSync,sync=fs.fsyncSync;
    const result={chunkCount:0,stdout:'a'.repeat(limit),stderr:''};
    let failed=false;
    const fail=()=>{
      failed=true;
      throw Object.assign(Error('fixture EIO'),{code:'EIO'});
    };
    // Inject the failure during the primary stdout append, then preserve the final response.
    if(fault==='partial write'){
      let written=0;
      t.mock.method(fs,'writeSync',(fd,b,offset,length,...rest)=>{
        if(failed)return write(fd,b,offset,length,...rest);
        if(written===MiB)fail();
        const n=write(fd,b,offset,Math.min(length,MiB-written),...rest);
        written+=n;
        return n;
      });
    }else{
      t.mock.method(fs,'fsyncSync',fd=>{
        if(!failed)fail();
        return sync(fd);
      });
    }
    assert.throws(()=>{
      try{d.append('stdout',Buffer.from(result.stdout));}
      catch(error){d.finishStreams(result,undefined,error);}
    },/fixture EIO/);
    const size=name=>fs.statSync(path.join(d.dir,name)).size;
    assert.equal(size('stdout'),fault==='partial write'?MiB:limit);
    assert.equal(d.state().stdout.bytes,0);
    assert.equal(d.seq,0);
    assert.equal(d.remaining(),0);
    assert.equal(d.bytes,limit);
    assert.ok(size('stdout')+size('stderr')+size('final-stdout')+size('final-stderr')<=limit);
    assert.equal(d.finalStreams.stdout.truncated,true);
    assert.equal(d.streamsFinished,false);
    assert.equal(d.exportFailed,true);
  });
}

test('unverified headers and payload share the quota with verified and final bytes',t=>{
  const {start,recipe}=fixture(t);recipe.outputMB=17;
  const {d}=start();
  d.delta(delta('stdout','a'.repeat(MiB-128),0));
  assert.throws(()=>d.delta(delta('stderr','b'.repeat(256),2)),/gap/);
  assert.throws(()=>d.delta(delta('stdout','c',3)),/gap/);
  d.preserveFinal({stdout:'extra',stderr:'more'});
  const size=name=>fs.statSync(path.join(d.dir,name)).size;
  assert.equal(d.unverified.chunks,1);assert.equal(d.unverified.truncated,true);
  assert.equal(size('stdout')+size('unverified')+size('final-stdout')+size('final-stderr'),d.bytes);
  assert.ok(d.bytes<=MiB&&d.exportFailed);
});
test('active accounting uses the admitted volume and fails closed on invalid geometry',t=>{
  const {start,volume:{b}}=fixture(t),{d}=start();
  const statfs=fs.statfsSync;
  let bfree=1792-d.stageLimit/MiB;
  t.mock.method(fs,'statfsSync',file=>{
    assert.equal(file,b.stage.root);
    return {...statfs(file),bfree};
  });
  assert.equal(d.checkVolume(),d.stageLimit);
  bfree--;assert.throws(()=>d.checkVolume(),/stage limit/);
  bfree=-1;assert.throws(()=>d.checkVolume(),/geometry/);
  d.volumeIdentity='replaced';assert.throws(()=>d.checkVolume(),/changed/);
});
test('Work17 rejects missing protocol before slot reservation',t=>{
  const {receipts,recipe,source,environment}=fixture(t);
  const q=requireStageQuota(receipts,recipe);
  assert.throws(()=>new Diagnostics(receipts,recipe,{},source,environment,q),/W1/);
});
test('signed log binds seal, terminal job, host copy and exact output',t=>{
  const {start,receipts,recipe,source,environment}=fixture(t);
  const {d,stage,job}=start();
  const stdout='final',frame=delta('stdout',stdout,0),attempt='a'.repeat(64),pid='123';
  const sha=value=>createHash('sha256').update(value).digest('base64');
  const digest=sha(`W1 ${attempt} ${pid}\nD 0 stdout ${frame.deltaBase64}\nZ ${attempt} ${pid} 0 1 5 ${sha(stdout)} 0 ${sha('')} 0 0`);
  Object.assign(job,{terminal:true,reason:'terminal',exitCode:0,signal:null,commandFinishedAt:new Date().toISOString(),
    writer:{terminal:true,jobId:job.id,pin:require('../lib/writer-guard.cjs').pin,attempt,pid,digest,chunkCount:1}});
  job.log+=d.delta(frame).toString();
  d.exit(job);
  d.finishStreams({stdout,stderr:'',chunkCount:1});
  const badProofs=[
    {pid:undefined},{pid:123},{pid:'0123'},{pid:'12345678901'},
    {digest:undefined},{digest:digest.slice(0,-1)},
    {digest:Buffer.alloc(31).toString('base64')},
    {digest:'A'.repeat(42)+'B='},
    {chunkCount:undefined},{chunkCount:-1},{chunkCount:0},{chunkCount:2},
    {chunkCount:'1'},{chunkCount:1.5},{chunkCount:Number.MAX_SAFE_INTEGER+1}
  ];
  const out=d.capture(stage,true);
  assert.throws(()=>d.seal({...job,writer:undefined},true),/writer proof/);
  assert.throws(()=>d.seal({...job,writerProtocol:undefined},true),/writer proof/);
  assert.throws(()=>d.seal({...job,commandFinishedAt:'2000-01-01T00:00:00.000Z'},true),/exit record/);
  for(const change of badProofs){
    assert.throws(()=>d.seal({...job,writer:{...job.writer,...change}},true),/writer proof/);
  }
  d.confirmedChunks=0;
  assert.throws(()=>d.seal(job,true),/writer proof/);
  d.confirmedChunks=1;
  d.seq=0;
  assert.throws(()=>d.seal(job,true),/writer proof/);
  d.confirmedChunks=0;
  assert.throws(()=>d.seal({...job,writer:{...job.writer,chunkCount:0}},true),/unframed streams/);
  d.confirmedChunks=1;
  d.seq=1;
  assert.equal(fs.existsSync(path.join(d.dir,'seal.json')),false);
  assert.equal(job.receiptId,undefined);
  d.seal(job,true);
  const args={projectId:job.projectId,recipe,source,environment,log:job.log,
    artifacts:{path:'files/builds/'+job.id,manifestHash:hash(manifest(out))}};
  const r=receipts.issue({...args,jobId:job.id,exitCode:0});
  Object.assign(job,{receiptId:r.id,status:'completed',finishedAt:new Date().toISOString()});
  assert.throws(()=>verify(receipts,job,r)); // restart before end
  d.end(job);
  verify(receipts,job,receipts.verify(r.id,args));
  assert.throws(()=>verify(receipts,{...job,terminal:false},r),/seal/);
  assert.throws(()=>verify(receipts,{...job,writerProtocol:undefined},r),/W1/);
  assert.throws(()=>verify(receipts,{...job,writer:undefined},r),/writer proof/);
  assert.throws(()=>verify(receipts,{...job,signal:'SIGTERM'},r),/exit record/);
  const sealFile=path.join(d.dir,'seal.json'),originalSeal=fs.readFileSync(sealFile);
  const seal=JSON.parse(originalSeal);
  for(const change of badProofs){
    const writer={...job.writer,...change};
    fs.writeFileSync(sealFile,JSON.stringify({...seal,writer}));
    assert.throws(()=>verify(receipts,{...job,writer},r),/writer proof/);
  }
  const emptyWriter={...job.writer,chunkCount:0};
  fs.writeFileSync(sealFile,JSON.stringify({...seal,writer:emptyWriter,confirmedChunks:0}));
  assert.throws(()=>verify(receipts,{...job,writer:emptyWriter},r),/writer proof/);
  fs.writeFileSync(sealFile,JSON.stringify({...seal,writer:emptyWriter,confirmedChunks:0,sequence:0}));
  assert.throws(()=>verify(receipts,{...job,writer:emptyWriter},r),/unframed streams/);
  fs.writeFileSync(sealFile,originalSeal);
  for(const [name,changes,pattern] of [
    ['start.json',[{writerProtocol:undefined}],/foreign binding/],
    ['seal.json',[{writerProtocol:undefined},{writer:undefined},{confirmedChunks:0},{sequence:0},
      {confirmedChunks:'1'},{sequence:'1'}],/writer proof/],
    ['seal.json',[{commandFinishedAt:undefined},{signal:'SIGTERM'}],/exit record/],
    ['exit.json',[{writer:undefined},{writer:{...job.writer,attempt:'b'.repeat(64)}},
      {exitCode:1},{signal:'SIGTERM'},{signal:undefined},{at:'2000-01-01T00:00:00.000Z'},{extra:true}],/exit record/]
  ]){
    const file=path.join(d.dir,name),original=fs.readFileSync(file);
    for(const delta of changes){
      fs.writeFileSync(file,JSON.stringify({...JSON.parse(original),...delta}));
      assert.throws(()=>verify(receipts,job,r),pattern);
    }
    fs.writeFileSync(file,original);
  }
  verify(receipts,job,r);
  assert.throws(()=>verify(receipts,{...job,log:''},r),/seal/);
  fs.writeFileSync(path.join(out,'report.txt'),'tampered');
  assert.throws(()=>verify(receipts,job,r),/output/);
  fs.writeFileSync(path.join(out,'report.txt'),'original');
  fs.writeFileSync(path.join(d.dir,'stdout'),'other');
  assert.throws(()=>verify(receipts,job,r),/log readback/);
});
for(const [reason,exitCode] of [['cancelled',0],['timeout',124],['nonzero',7]]){
  test(reason+' retains partial evidence and raw exit without certification',t=>{
    const {d,job,stage}=fixture(t).start();
    d.delta(delta('stderr','partial',0));
    Object.assign(job,{terminal:true,reason,exitCode,status:reason==='cancelled'?'cancelled':'failed'});
    d.exit(job);const out=d.capture(stage,true);
    d.seal(job,false);d.end(job);
    const seal=JSON.parse(fs.readFileSync(path.join(d.dir,'seal.json')));
    assert.equal(seal.exitCode,exitCode);assert.equal(seal.complete,false);
    assert.equal(seal.reason,reason);assert.equal(job.receiptId,undefined);
    assert.equal(fs.readFileSync(path.join(out,'report.txt'),'utf8'),'original');
  });
}
test('disconnect and unresolved writers retain stage and block next job',t=>{
  const {start}=fixture(t),{d,stage,job}=start();
  assert.throws(()=>d.capture(stage,false),/writers/);
  d.seal({...job,reason:'disconnect'},false);d.end(job);
  assert.throws(start,/quarantine/);
  assert.equal(fs.readFileSync(path.join(stage,'dist','report.txt'),'utf8'),'original');
});
test('a concurrent stage or an orphaned slot blocks reuse of a preflight',t=>{
  const {receipts,recipe,source,environment}=fixture(t);
  const q=requireStageQuota(receipts,recipe);
  const reserve=()=>new Diagnostics(receipts,recipe,{writerProtocol:'W1'},source,environment,q);
  fs.mkdirSync(q.stage);
  assert.throws(reserve,/active writer/);
  assert.ok(!fs.existsSync(q.vault));
  fs.rmdirSync(q.stage);
  fs.mkdirSync(path.join(q.vault,'0'),{recursive:true});
  assert.throws(reserve,/end.json/);
  assert.ok(!fs.existsSync(q.stage));
});
test('a damaged export after seal cannot authorize removal of the sole stage',t=>{
  const {start}=fixture(t),{d,stage,job}=start();
  const out=d.capture(stage,true);
  d.seal(job,false);
  fs.writeFileSync(path.join(out,'report.txt'),'changed');
  assert.throws(()=>d.cleanup(),/output readback/);
  d.end(job);
  assert.equal(fs.readFileSync(path.join(stage,'dist','report.txt'),'utf8'),'original');
  assert.throws(start,/quarantine/);
});
test('crash before seal is never resumed as success',t=>{
  const {start}=fixture(t),{d,stage}=start();
  d.capture(stage,true);
  assert.throws(start,/end.json/);
  assert.equal(fs.existsSync(path.join(d.dir,'seal.json')),false);
});
test('export link rejection preserves sole stage and fails closed',t=>{
  const {start}=fixture(t),{d,stage,job}=start();
  const file=path.join(stage,'dist','report.txt');
  fs.linkSync(file,path.join(stage,'alias'));
  assert.throws(()=>d.capture(stage,true),/link/);
  d.seal(job,false);d.end(job);
  assert.equal(fs.readFileSync(file,'utf8'),'original');assert.throws(start,/quarantine/);
});
test('ten retained jobs block the next job without evicting the first',t=>{
  const {start}=fixture(t);let first;
  for(let n=0;n<10;n++){
    const {d,job,stage}=start();
    const out=d.capture(stage,true);first??=out;d.seal(job,false);d.cleanup();d.end(job);
  }
  assert.throws(start,/quota/);
  assert.equal(fs.readFileSync(path.join(first,'report.txt'),'utf8'),'original');
});
test('raw zero with incomplete stream cannot seal a success',t=>{
  const {d,job,stage}=fixture(t).start();
  Object.assign(job,{terminal:true,exitCode:0,reason:'terminal'});
  d.capture(stage,true);
  assert.throws(()=>d.seal(job,true),/nonterminal/);
  assert.equal(job.exitCode,0);assert.equal(job.diagnostics.complete,false);
});
test('disk full on seal keeps the sole stage and prevents reuse',t=>{
  const {start}=fixture(t),{d,job,stage}=start();
  d.capture(stage,true);
  const open=fs.openSync;
  const fault=t.mock.method(fs,'openSync',function(file,...args){
    if(file===path.join(d.dir,'seal.json'))throw Object.assign(Error('disk full'),{code:'ENOSPC'});
    return open.call(fs,file,...args);
  });
  try{assert.throws(()=>d.seal(job,false),{code:'ENOSPC'});}finally{fault.mock.restore();}
  d.end(job);
  assert.equal(fs.existsSync(path.join(stage,'dist','report.txt')),true);
  assert.throws(start,/quarantine/);
});

test('unknown tree status never confirms writer termination',()=>{
  const {treeStopped}=require('../lib/build-evidence-store.cjs');
  for(const closed of [undefined,null,false,{}, {terminal:undefined},{terminal:false}])
    assert.equal(treeStopped(closed),false);
  assert.equal(treeStopped({terminal:true}),true);
});
test('equivalent checkout names cannot bypass retention',t=>{
  const {recipe,start}=fixture(t);
  for(const source of [recipe.source+'/',recipe.source.toUpperCase()])
    assert.throws(()=>applies({source}),/alias/);
  const {stage}=start();
  const sameDirectory={resolve:()=>stage};
  assert.throws(()=>applies({source:'files/alias'},sameDirectory),/alias/);
});
test('a remaining stage blocks allocation even after a successful export',t=>{
  const {start}=fixture(t),{d,job,stage}=start();
  d.capture(stage,true);d.seal(job,false);d.end(job);
  const end=JSON.parse(fs.readFileSync(path.join(d.dir,'end.json'),'utf8'));
  assert.equal(end.copied,true);assert.equal(end.cleaned,false);
  assert.equal(job.diagnostics.quarantined,true);
  assert.throws(start,/quarantine/);
});

test('unverified final output is separate from deltas and never certified',t=>{
 for(const lost of [false,true]){
  const {d,job,stage}=fixture(t).start();
  if(lost)d.delta(delta('stdout','part',0));
  const result={stdout:'part end',stderr:'diagnostic',...(lost?{chunkCount:2}:{})};
  assert.throws(()=>d.finishStreams(result),/missing chunk/);
  assert.equal(fs.readFileSync(path.join(d.dir,'stdout'),'utf8'),lost?'part':'');
  for(const name of ['stdout','stderr'])
   assert.equal(fs.readFileSync(path.join(d.dir,'final-'+name),'utf8'),
     result[name].slice(lost&&name==='stdout'?4:0));
  d.capture(stage,true);
  Object.assign(job,{terminal:true,exitCode:0,reason:'terminal'});
  assert.throws(()=>d.seal(job,true),/nonterminal/);
  d.seal(job,false);
  const seal=JSON.parse(fs.readFileSync(path.join(d.dir,'seal.json')));
  assert.equal(seal.complete,false);assert.equal(seal.finalStreams.stderr.bytes,10);
 }
});
for(const failed of ['stdout','stderr']){
 test('one-shot '+failed+' prefix EIO preserves both final streams without certification',t=>{
  const {d,job,stage}=fixture(t).start();
  const other=failed==='stdout'?'stderr':'stdout';
  d.delta(delta(failed,'part',0));
  const result={chunkCount:2,[failed]:'part end',[other]:'diagnostic'};
  const read=fs.readFileSync;
  let injected=false;
  const fault=t.mock.method(fs,'readFileSync',function(file,...args){
    if(!injected&&file===path.join(d.dir,failed)){
      injected=true;
      throw Object.assign(Error('prefix read failed'),{code:'EIO'});
    }
    return read.call(fs,file,...args);
  });
  try{assert.throws(()=>d.finishStreams(result),{code:'EIO'});}finally{fault.mock.restore();}
  assert.equal(injected,true);
  assert.equal(d.exportFailed,true);
  assert.equal(d.bytes,4+Buffer.byteLength(result.stdout)+Buffer.byteLength(result.stderr));
  assert.equal(read(path.join(d.dir,failed),'utf8'),'part');
  for(const name of ['stdout','stderr'])
    assert.equal(read(path.join(d.dir,'final-'+name),'utf8'),result[name]);
  d.capture(stage,true);
  Object.assign(job,{terminal:true,exitCode:0,reason:'terminal'});
  assert.throws(()=>d.seal(job,true),/nonterminal/);
  d.seal(job,false);
  const seal=JSON.parse(read(path.join(d.dir,'seal.json')));
  assert.equal(seal.complete,false);
  assert.equal(seal.finalStreams[failed].offset,0);
  assert.equal(seal.finalStreams[failed].prefixSha256,null);
  assert.equal(seal.finalStreams[failed].prefixError,'EIO');
  assert.equal(seal.finalStreams[other].prefixError,undefined);
 });
}
test('lost last delta reconstructs both byte streams at the shared 32 MiB cap',t=>{
 const {start,recipe}=fixture(t);recipe.outputMB=512;
 const {d,job,stage}=start();
 const result={chunkCount:31,stdout:'a'.repeat(20*MiB)+'X'.repeat(MiB),
   stderr:'b'.repeat(10*MiB)+'Y'.repeat(MiB)};
 for(const [name,count] of [['stdout',20],['stderr',10]])
   for(let i=0;i<count;i++)d.delta(delta(name,result[name].slice(0,MiB),d.seq));
 assert.throws(()=>d.finishStreams(result),/missing chunk/);
 d.capture(stage,true);d.seal(job,false);
 const seal=JSON.parse(fs.readFileSync(path.join(d.dir,'seal.json')));
 assert.equal(seal.complete,false);assert.equal(d.bytes,32*MiB);
 for(const name of ['stdout','stderr']){
   const row=seal.finalStreams[name],prefix=fs.readFileSync(path.join(d.dir,name));
   assert.equal(row.offset,prefix.length);assert.equal(row.prefixSha256,seal.streams[name].sha256);
   assert.equal(row.bytes,MiB);assert.equal(row.truncated,false);
   assert.ok(Buffer.concat([prefix,fs.readFileSync(path.join(d.dir,'final-'+name))]).equals(Buffer.from(result[name])));
 }
});
test('nine occupied slots charge quarantine, publication and export before admission',t=>{
 const {start,recipe}=fixture(t);
 for(let i=0;i<9;i++){
  const {d,stage,job}=start();
  d.capture(stage,true);d.seal(job,false);d.cleanup();d.end(job);
 }
 recipe.outputMB=512;
 // 512 MiB input + workspace + 512 MiB output + 64 MiB free.
 for(const workspace of [8192,897,705]){
  recipe.workspaceMB=workspace;
  assert.throws(start,/stage budget/);
 }
 recipe.workspaceMB=704;
 const {d,stage,job}=start();
 assert.equal(d.stageLimit,1728*MiB);
 // A post-factum observation cannot prevent an overshoot. Simulate the size
 // only, without allocating a large file or running a writer.
 const stat=fs.lstatSync,report=path.join(stage,'dist/report.txt');
 const burst=t.mock.method(fs,'lstatSync',(file,...args)=>{
   const s=stat(file,...args);
   if(file===report)s.size=4000*MiB;
   return s;
 });
 assert.throws(()=>d.checkStage(),/stage limit/);
 assert.throws(()=>d.capture(stage,false),/writers/);
 burst.mock.restore();
 d.stageLimit=7;assert.throws(()=>d.checkStage(),/stage limit/);
 d.stageLimit=8;assert.equal(d.checkStage(),8);
 job.reason='disconnect';d.seal(job,false);d.end(job);
 assert.equal(d.copied,false);
 assert.equal(job.diagnostics.quarantined,true);
 assert.throws(start,/job quota/);
 assert.equal(JSON.parse(fs.readFileSync(path.join(d.dir,'end.json'))).cleaned,false);
 assert.equal(fs.readFileSync(path.join(stage,'dist/report.txt'),'utf8'),'original');
});
