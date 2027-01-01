const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const {Store}=require('../lib/store.cjs'),{Builds}=require('../lib/builds.cjs'),{Codex}=require('../lib/codex.cjs'),{RunnerReceipts}=require('../lib/runner-receipts.cjs');
test('build execution persists a runner receipt for copied inputs and invalidates it after edits',async t=>{
 const base=path.resolve(__dirname,'../.work');fs.mkdirSync(base,{recursive:true});const root=fs.mkdtempSync(path.join(base,'build-receipt-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const s=new Store(path.join(root,'project'));s.create('Build receipt fixture');s.writeArtifact('files/code/test.cjs',"const os=require('node:os'),fs=require('node:fs'),path=require('node:path');require('node:assert/strict').equal(path.dirname(os.tmpdir()),process.cwd());fs.mkdtempSync(path.join(os.tmpdir(),'desk-team-'));require('node:fs').mkdirSync('out');require('node:fs').writeFileSync('out/result.txt','OK');console.log('PASS');");
 // Unit transport only: execute a tiny fixture in its disposable stage. Native
 // sandbox confinement is tested separately; this test does not claim it.
 t.mock.method(Codex.prototype,'connect',async()=>({}));t.mock.method(Codex.prototype,'call',async function(method,p){assert.equal(method,'command/exec');assert.equal(this.cwd,p.cwd);const r=spawnSync(p.command[0],p.command.slice(1),{cwd:p.cwd,env:{...process.env,...p.env},encoding:'utf8',windowsHide:true});if(r.error)throw r.error;return {exitCode:r.status,stdout:r.stdout,stderr:r.stderr};});
 const builds=new Builds({binary:()=>process.execPath,nodePath:process.execPath,receipts:new RunnerReceipts(path.join(root,'private'))});t.mock.method(builds,'probe',async()=>true);
 const recipe={id:'test',metricStage:'test',name:'Test',command:'$node',args:['test.cjs'],source:'files/code',output:'out',timeoutSec:30,network:false};
 const result=await builds.start(s,recipe).done;assert.equal(result.status,'completed',result.error);assert.ok(result.receiptId);assert.equal(builds.verifyReceipt(s,recipe,result.receiptId).jobId,result.id);
 assert.equal(s.text(result.artifacts+'/result.txt'),'OK');
 const record=s.resolve('.builds/jobs/'+result.id+'.json'),saved=fs.readFileSync(record);
 for(const delta of [{id:require('node:crypto').randomUUID()},{projectId:'foreign'},{recipeId:'swapped'},{status:'working'},{status:'cancelled'},{exitCode:1}]){
   fs.writeFileSync(record,JSON.stringify({...JSON.parse(saved),...delta}));
   assert.throws(()=>builds.verifyReceipt(s,recipe,result.receiptId));
 }
 fs.writeFileSync(record,saved);
 const {inspect}=require('../lib/receipt-stage.cjs');
 const fresh=()=>new Builds({binary:()=>process.execPath,nodePath:process.execPath,receipts:new RunnerReceipts(path.join(root,'private'))});
 const status=(r=recipe)=>inspect(fresh(),new Store(s.root),r,result.receiptId);
 assert.equal(status().status,'applicable');
 // Verify a fresh host after a UI-only upgrade using an independent module tree.
 const upgrade=path.join(root,'upgrade');
 fs.cpSync(path.resolve(__dirname,'../lib'),upgrade+'/lib',{recursive:true,filter:f=>fs.statSync(f).isDirectory()||f.endsWith('.cjs')});
 fs.writeFileSync(upgrade+'/package.json',JSON.stringify({name:'project-desk',version:'4.0.0'}));
 fs.writeFileSync(upgrade+'/ui.js','// new renderer');
 const newer=require(upgrade+'/lib/receipt-stage.cjs');
 const afterUpgrade=()=>newer.inspect(fresh(),new Store(s.root),recipe,result.receiptId);
 assert.equal(afterUpgrade().status,'applicable');
 fs.appendFileSync(upgrade+'/lib/builds.cjs','\n// changed runtime');
 assert.equal(afterUpgrade().status,'recheck');
 assert.ok(afterUpgrade().reasons.includes('engine'));
 fs.appendFileSync(upgrade+'/lib/runner-receipts.cjs','\n// changed core');
 assert.ok(afterUpgrade().reasons.includes('core'));
 t.mock.method(require(upgrade+'/lib/runner-receipts.cjs'),'environment',()=> '1'.repeat(64));
 assert.ok(afterUpgrade().reasons.includes('tools.environment'));
 assert.equal(status({...recipe,network:true}).status,'history');
 assert.ok(status({...recipe,args:['changed.cjs']}).reasons.includes('recipeHash'));
 const receiptFile=path.join(root,'private',result.receiptId+'.json'),original=fs.readFileSync(receiptFile),copy=JSON.parse(original);
 copy.receipt.observedStage.engine='0'.repeat(64);
 fs.writeFileSync(receiptFile,JSON.stringify(copy));assert.equal(status().status,'history');
 fs.writeFileSync(receiptFile,original);assert.equal(status().status,'applicable');
 fs.writeFileSync(s.resolve(result.artifacts+'/result.txt'),'modified after execution');assert.equal(status().status,'history');assert.throws(()=>builds.verifyReceipt(s,recipe,result.receiptId),/устарел/);
 fs.writeFileSync(s.resolve(result.artifacts+'/result.txt'),'OK');assert.equal(builds.verifyReceipt(s,recipe,result.receiptId).id,result.receiptId);
 const jobFile=s.resolve('.builds/jobs/'+result.id+'.json'),originalJob=fs.readFileSync(jobFile,'utf8'),changedJob=JSON.parse(originalJob);changedJob.log='fabricated log';fs.writeFileSync(jobFile,JSON.stringify(changedJob));assert.throws(()=>builds.verifyReceipt(s,recipe,result.receiptId),/устарел/);fs.writeFileSync(jobFile,originalJob);
 fs.writeFileSync(s.resolve(result.artifacts+'/extra.txt'),'unexpected output');assert.throws(()=>builds.verifyReceipt(s,recipe,result.receiptId),/устарел/);fs.unlinkSync(s.resolve(result.artifacts+'/extra.txt'));
 s.writeArtifact('files/code/lock.json','changed dependency');assert.equal(status().status,'recheck');assert.ok(status().reasons.includes('sourceHash'));assert.throws(()=>builds.verifyReceipt(s,recipe,result.receiptId),/устарел/);
});
test('invalid inputs fail before any sandbox or command is launched',async t=>{
 const base=path.resolve(__dirname,'../.work'),root=fs.mkdtempSync(path.join(base,'build-preflight-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const s=new Store(path.join(root,'p'));s.create('Preflight');let probes=0;
 const builds=new Builds({binary:()=>process.execPath,nodePath:process.execPath});t.mock.method(builds,'probe',async()=>{probes++;throw Error('must not launch');});
 const recipe={id:'test',name:'Test',command:'$node',source:'files/missing'};const missing=await builds.start(s,recipe).done;assert.equal(missing.status,'failed');assert.match(missing.error,/исходников/);assert.equal(probes,0);
 s.writeArtifact('files/code/input.txt','test');const noCommand=await builds.start(s,{...recipe,source:'files/code',command:path.join(root,'not-installed.exe')}).done;assert.equal(noCommand.status,'failed');assert.match(noCommand.error,/исполняемый/);assert.equal(probes,0);
});
test('artifact failures cannot issue a successful runner receipt',async t=>{
 const base=path.resolve(__dirname,'../.work'),root=fs.mkdtempSync(path.join(base,'build-artifact-failure-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const s=new Store(path.join(root,'p'));s.create('Artifact failure');s.writeArtifact('files/code/test.txt','input');
 t.mock.method(Codex.prototype,'connect',async()=>({}));t.mock.method(Codex.prototype,'call',async(method,p)=>{assert.equal(path.isAbsolute(p.command[0]),true);fs.mkdirSync(path.join(p.cwd,'out'));fs.writeFileSync(path.join(p.cwd,'out/result.txt'),'result');return {exitCode:0};});
 const receipts=new RunnerReceipts(path.join(root,'private')),builds=new Builds({binary:()=>process.execPath,nodePath:process.execPath,receipts});t.mock.method(builds,'probe',async()=>true);const resolve=s.resolve.bind(s);t.mock.method(s,'resolve',relative=>{if(relative?.startsWith('files/builds/'))throw Error('artifact destination failed');return resolve(relative);});
 const result=await builds.start(s,{id:'test',name:'Test',command:'$node',source:'files/code',output:'out'}).done;assert.equal(result.status,'failed');assert.match(result.error,/artifact destination/);assert.equal(result.receiptId,undefined);assert.deepEqual(fs.readdirSync(receipts.root),['key']);
});
test('full workspace and publication budgets reject before probe and recheck before command',async t=>{
 const root=fs.mkdtempSync(path.resolve(__dirname,'../.work/build-budget-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const s=new Store(path.join(root,'p'));s.create('Budget');s.writeArtifact('files/src/input.txt','x');
 const builds=new Builds({binary:()=>process.execPath,nodePath:process.execPath}),recipe={id:'budget',name:'Budget',command:'$node',source:'files/src',workspaceMB:4096};let probes=0,checks=0;
 t.mock.method(builds,'probe',async()=>{probes++;});
 t.mock.method(require('../lib/disk-space.cjs'),'assertAllocations',rows=>{checks++;assert.equal(rows.length,2);assert.ok(rows[0].bytes>=4096*1024**2);throw Error('insufficient workspace budget');});
 let result=await builds.start(s,recipe).done;assert.equal(result.status,'failed');assert.match(result.error,/workspace budget/);assert.equal(probes,0);
 t.mock.restoreAll();checks=0;t.mock.method(builds,'probe',async()=>{probes++;});t.mock.method(Codex.prototype,'connect',async()=>{throw Error('command connection must not happen');});
 t.mock.method(require('../lib/disk-space.cjs'),'assertAllocations',()=>{if(++checks===2)throw Error('space changed');return [];});
 result=await builds.start(s,recipe).done;assert.equal(probes,1);assert.equal(checks,2);assert.match(result.error,/space changed/);assert.equal(result.startedAt,undefined);
});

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
test('Work17 refuses an unbound host before any stage writer',async t=>{
 const base=path.resolve(__dirname,'../.work');fs.mkdirSync(base,{recursive:true});
 const root=fs.mkdtempSync(path.join(base,'quota-refusal-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const s=new Store(path.join(root,'project'));s.create('quota refusal');
 const source='files/work17-readonly-source/checkout';
 s.writeArtifact(source+'/test.cjs','fixture');
 const receipts=new RunnerReceipts(path.join(root,'private'));
 const builds=new Builds({binary:()=>process.execPath,nodePath:process.execPath,receipts});
 t.mock.method(require('node:os'),'tmpdir',()=>root);
 const probe=t.mock.method(builds,'probe',async()=>true);
 const writer=t.mock.method(Codex.prototype,'call',async()=>{throw Error('disconnect after burst');});
 const result=await builds.start(s,{id:'burst',name:'Burst',command:'$node',args:['test.cjs'],
   source,output:'out',workspaceMB:512,outputMB:512}).done;
 assert.equal(result.status,'failed');assert.match(result.error,/hard stage quota unavailable/);
 assert.equal(result.startedAt,undefined);assert.equal(result.receiptId,undefined);
 assert.equal(probe.mock.callCount(),0);assert.equal(writer.mock.callCount(),0);
 assert.equal(fs.existsSync(path.join(root,'ProjectDeskBuilds')),false);
 assert.equal(fs.existsSync(path.join(receipts.root,'work17-evidence')),false);
});
for(const [mode,title] of [
 ['success','Work17 binds one slot, verifies its receipt and releases only the owned stage'],
 ['empty','Work17 verifies an empty W1 transcript with zero chunks'],
 ['unframed','Work17 saves zero-chunk final output as diagnostics and refuses a receipt'],
 ['changed','Work17 rechecks the full binding after probe before first write'],
 ['malformed','Work17 retains valid bytes after invalid base64 through disconnect without a result'],
 ['gap','Work17 saves unverified deltas through disconnect without a result'],
 ['barrier','Work17 timer never enumerates a mutable directory or its junction target'],
 ['disconnect','Work17 keeps the sole stage on disconnect'],
 ['lateClose','Work17 keeps the sole stage after disconnect even with a late close acknowledgement'],
 ['unknown','Work17 rejects equivalent recipe sources and quarantines unconfirmed writers'],
 ['busy','Work17 preserves quota quarantine after stage removal fails'],
 ['missing','Work17 preserves final diagnostics without chunkCount and refuses a receipt'],
 ['disk','Work17 quarantines the sole stage on final diagnostic export failure'],
])test(title,async t=>{
 const malformed=mode==='malformed';
 const disconnected=malformed||mode==='gap'||mode==='disconnect'||mode==='lateClose';
 const cleanupFailure=mode==='busy',missing=mode==='missing'||mode==='disk';
 const success=mode==='success'||mode==='empty',unframed=mode==='unframed';
 const base=path.resolve(__dirname,'../.work');fs.mkdirSync(base,{recursive:true});
 const root=fs.realpathSync.native(fs.mkdtempSync(path.join(base,'build-stop-')));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const s=new Store(path.join(root,'project'));s.create('Work17 stop');
 const source='files/work17-readonly-source/checkout';
 s.writeArtifact(source+'/test.cjs','fixture');
 const receipts=new RunnerReceipts(path.join(root,'private'));
 const builds=new Builds({binary:()=>process.execPath,nodePath:process.execPath,receipts});
 const {b,save}=volumeFixture(t,root,receipts);
 const recipe={id:'stop',name:'Stop',command:'$node',args:['test.cjs'],source,output:'out'};
 t.mock.method(require('node:os'),'tmpdir',()=>root);
 t.mock.method(builds,'probe',async()=>{
   if(mode==='changed'){b.evidence.volume='different';save();}
   return true;
 });
 t.mock.method(Codex.prototype,'connect',async()=>({}));
 let writer;
 t.mock.method(Codex.prototype,'closeTree',()=>['unknown','disconnect','gap','malformed','barrier'].includes(mode)?undefined:writer);
 let stage,tick,swap,reads=0,samples=0;
 if(mode==='barrier'){
   const interval=global.setInterval;
   t.mock.method(global,'setInterval',(fn,ms,...args)=>{
     if(ms!==250)return interval(fn,ms,...args);
     tick=fn;
     return interval(()=>{},60000);
   });
 }
 if(mode==='disk'){
  const open=fs.openSync;
  t.mock.method(fs,'openSync',(file,...args)=>{
   if(typeof file==='string'&&path.basename(file)==='final-stderr')throw Object.assign(Error('disk full'),{code:'ENOSPC'});
   return open(file,...args);
  });
 }
 const remove=fs.rmSync;
 if(cleanupFailure)t.mock.method(fs,'rmSync',(file,options)=>{
  if(file===stage)throw Object.assign(Error('fixture stage busy'),{code:'EBUSY'});
  return remove(file,options);
 });
 t.mock.method(Codex.prototype,'call',async function(method,p){
  const stdout=mode==='success'?'framed':'',chunkCount=stdout?1:0;
  const attempt='a'.repeat(64),pid='123',deltaBase64=Buffer.from(stdout).toString('base64');
  const sha=value=>require('node:crypto').createHash('sha256').update(value).digest('base64');
  const frame=chunkCount?`D 0 stdout ${deltaBase64}\n`:'';
  const digest=sha(`W1 ${attempt} ${pid}\n${frame}Z ${attempt} ${pid} 0 ${chunkCount} ${stdout.length} ${sha(stdout)} 0 ${sha('')} 0 0`);
  writer={terminal:true,jobId:p.processId,pin:require('../lib/writer-guard.cjs').pin,attempt,pid,digest,chunkCount};
  stage=p.cwd;fs.mkdirSync(path.join(stage,'out'));fs.writeFileSync(path.join(stage,'out','proof'),'test');
  assert.equal(path.dirname(stage),path.join(b.stage.root,'ProjectDeskBuilds'));
  assert.deepEqual(p.sandboxPolicy.writableRoots,[stage]);
  for(const key of ['TEMP','TMP','TMPDIR'])assert.equal(path.dirname(p.env[key]),stage);
  if(mode==='gap'||malformed){
    const send=(stream,seq,text)=>this.emit('notification',{method:'command/exec/outputDelta',
      params:{processId:p.processId,stream,seq,deltaBase64:Buffer.from(text).toString('base64')}});
    send('stdout',0,'abc');
    if(malformed)this.emit('notification',{method:'command/exec/outputDelta',
      params:{processId:p.processId,stream:'stderr',seq:1,deltaBase64:'!!!'}});
    send('stderr',2,'x');
    if(!malformed)send('stdout',1,'z');
  }
  if(mode==='barrier'){
    const outside=path.join(root,'outside'),dir=path.join(stage,'mutable');
    fs.mkdirSync(outside);fs.mkdirSync(dir);
    fs.writeFileSync(path.join(outside,'sentinel'),'private');
    const stat=fs.lstatSync,list=fs.readdirSync,space=fs.statfsSync;
    swap=()=>{
      fs.renameSync(dir,dir+'-old');
      fs.symlinkSync(outside,dir,'junction');
      swap=null;
    };
    // Release the writer after the old lstat or at the volume-only sampling barrier.
    t.mock.method(fs,'lstatSync',(file,...args)=>{
      const s=stat(file,...args);
      if(file===dir&&swap)swap();
      if(file===path.join(dir,'sentinel')){reads++;s.size=2048*1024**2;}
      return s;
    });
    t.mock.method(fs,'readdirSync',(file,...args)=>{
      if(file===stage||file===dir||file===outside)reads++;
      return list(file,...args);
    });
    t.mock.method(fs,'statfsSync',(file,...args)=>{
      if(file===b.stage.root){samples++;if(swap)swap();}
      return space(file,...args);
    });
    tick();tick();
  }
  if(disconnected)throw Error('lost connection');
  if(missing)return {writer,exitCode:1,stdout:'available',stderr:'explanation',terminal:true};
  if(chunkCount)this.emit('notification',{method:'command/exec/outputDelta',
    params:{processId:p.processId,stream:'stdout',sequence:0,deltaBase64}});
  return {writer,exitCode:0,stdout:unframed?'available':stdout,stderr:'',chunkCount,terminal:true};
 });
 const alias=await builds.start(s,{...recipe,source:source+'/'}).done;
 assert.match(alias.error,/source alias/);assert.equal(stage,undefined);
 const result=await builds.start(s,recipe).done;
 if(mode==='changed'){
   assert.match(result.error,/admission changed/);assert.equal(stage,undefined);
   assert.deepEqual(fs.readdirSync(b.stage.root),[]);
   assert.deepEqual(fs.readdirSync(b.evidence.root),[]);
   return;
 }
 assert.equal(result.diagnostics.slot,'0');
 const dir=path.join(b.evidence.root,'work17-evidence',result.diagnostics.slot);
 assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'start.json'))).jobId,result.id);
 assert.equal(fs.existsSync(path.join(receipts.root,'work17-evidence')),false);
 const end=JSON.parse(fs.readFileSync(path.join(dir,'end.json'),'utf8'));
 if(mode==='barrier'){
   assert.equal(samples,2);assert.equal(swap,null);assert.equal(reads,0);
   assert.equal(fs.readFileSync(path.join(root,'outside','sentinel'),'utf8'),'private');
 }
 if(mode==='gap'||malformed){
   assert.equal(result.diagnostics.complete,false);
   assert.equal(fs.readFileSync(path.join(dir,'stdout'),'utf8'),'abc');
   assert.equal(fs.readFileSync(path.join(dir,'stderr'),'utf8'),'');
   const log=fs.readFileSync(path.join(dir,'unverified'),'utf8');
   assert.equal(log,'{"stream":"stderr","seq":2,"received":1,"bytes":1}\nx'+
     (malformed?'':'{"stream":"stdout","seq":1,"received":1,"bytes":1}\nz'));
   const seal=JSON.parse(fs.readFileSync(path.join(dir,'seal.json')));
   assert.equal(seal.sequence,1);assert.equal(seal.complete,false);
   assert.equal(seal.unverified.chunks,malformed?1:2);assert.equal(seal.unverified.bytes,Buffer.byteLength(log));
 }
 if(success){
   assert.equal(result.status,'completed',result.error);
   assert.equal(fs.readFileSync(path.join(dir,'stdout'),'utf8'),mode==='empty'?'':'framed');
   const seal=JSON.parse(fs.readFileSync(path.join(dir,'seal.json')));
   assert.equal(seal.sequence,mode==='empty'?0:1);
   assert.equal(seal.confirmedChunks,seal.sequence);
   assert.equal(result.writer.chunkCount,seal.sequence);
   assert.ok(end.cleaned&&end.copied&&!fs.existsSync(path.dirname(stage)));
   assert.equal(builds.verifyReceipt(s,recipe,result.receiptId).id,result.receiptId);
   const exitPath=path.join(dir,'exit.json'),original=fs.readFileSync(exitPath);
   assert.equal(result.writerProtocol,'W1');
   assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'start.json'))).writerProtocol,'W1');
   assert.deepEqual(JSON.parse(original),{writer:result.writer,exitCode:0,signal:null,at:result.commandFinishedAt});
   fs.writeFileSync(exitPath,JSON.stringify({...JSON.parse(original),exitCode:1}));
   assert.throws(()=>builds.verifyReceipt(s,recipe,result.receiptId),/exit record/);
   fs.writeFileSync(exitPath,original);
   b.disk='replacement';save();
   assert.throws(()=>builds.verifyReceipt(s,recipe,result.receiptId),/foreign binding/);
   return;
 }
 if(unframed){
  assert.equal(result.status,'failed');assert.equal(result.exitCode,0);
  assert.match(result.error,/unframed streams/);
  assert.equal(result.receiptId,undefined);assert.equal(result.diagnostics.complete,false);
  assert.equal(fs.readFileSync(path.join(dir,'stdout'),'utf8'),'');
  assert.equal(fs.readFileSync(path.join(dir,'final-stdout'),'utf8'),'available');
  const seal=JSON.parse(fs.readFileSync(path.join(dir,'seal.json')));
  assert.equal(seal.sequence,0);assert.equal(seal.complete,false);
  return;
 }
 if(missing){
  assert.equal(result.status,'failed');assert.equal(result.exitCode,1);assert.equal(result.receiptId,undefined);
  assert.equal(result.diagnostics.complete,false);
  assert.equal(fs.readFileSync(path.join(dir,'final-stdout'),'utf8'),'available');
  assert.equal(fs.readFileSync(path.join(dir,'stdout'),'utf8'),'');
  assert.equal(end.cleaned,mode==='missing');assert.equal(end.copied,mode==='missing');
  if(mode==='missing'){
   assert.match(result.error,/missing chunk/);
   assert.equal(fs.readFileSync(path.join(dir,'final-stderr'),'utf8'),'explanation');
   assert.equal(fs.existsSync(stage),false);
  }else{
   assert.match(result.error,/disk full/);assert.equal(result.diagnostics.quarantined,true);
   assert.equal(fs.readFileSync(path.join(stage,'out','proof'),'utf8'),'test');
   assert.match((await builds.start(s,recipe).done).error,/quarantine/);
  }
  return;
 }
 assert.equal(end.cleaned,false);assert.equal(end.copied,cleanupFailure);
 if(cleanupFailure){
  assert.match(result.cleanupWarning,/Windows/);
  assert.equal(fs.readFileSync(path.join(dir,'output','proof'),'utf8'),'test');
 }else{
  assert.equal(result.status,'failed');assert.match(result.error,malformed?/invalid base64/:mode==='gap'?/sequence gap/:disconnected?/lost connection/:/nonterminal/);
  if(disconnected)assert.equal(result.reason,'disconnect');
  assert.equal(result.receiptId,undefined);assert.equal(result.artifacts,null);
  assert.equal(fs.existsSync(path.join(dir,'output')),false);
 }
 assert.equal(result.diagnostics.quarantined,true);
 assert.equal(fs.existsSync(path.join(stage,'out','proof')),true);
 assert.match((await builds.start(s,recipe).done).error,/quarantine/);
});
