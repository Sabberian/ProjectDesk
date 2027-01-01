'use strict';
// Disposable host and synthetic image. No subprocess, native reader or production key.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),{createHash,randomUUID}=require('node:crypto');
const {Store,atomic}=require('../lib/store.cjs'),{Builds,copyTree}=require('../lib/builds.cjs');
const {RunnerReceipts,hash,manifest,environment}=require('../lib/runner-receipts.cjs');
const {cleanRecipe}=require('../lib/tools-config.cjs'),{begin}=require('../lib/native-pack-evidence.cjs');
const {Diagnostics}=require('../lib/build-evidence-store.cjs');
const criteria=require('../lib/native-pack-evidence.cjs').requiredCases();
function volumeFixture(t,root,receipts){
  const unit=1024**2;
  const b={version:1,disk:'disk',cap:8192*unit,file:path.join(root,'bound.vhdx'),
    stage:{root:path.join(root,'quota-stage'),size:1792*unit,volume:'s',partition:'p1'},
    evidence:{root:path.join(root,'vault'),size:6300*unit,volume:'e',partition:'p2'}};
  fs.writeFileSync(b.file,'fixture');
  fs.mkdirSync(b.stage.root);fs.mkdirSync(b.evidence.root);
  const save=()=>fs.writeFileSync(path.join(receipts.root,'work17-volume.json'),JSON.stringify(b));
  save();
  t.mock.method(require('node:os'),'platform',()=>'win32');
  const host=t.mock.method(require('node:child_process'),'execFileSync',(_file,args,options)=>{
    assert.match(args.at(-1),/Get-VHD/);
    const actual=JSON.parse(options.env.PD_CHECK);assert.deepEqual(actual,JSON.parse(fs.readFileSync(path.join(path.dirname(actual.file),'private/work17-volume.json'))));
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
function certify(receipts,recipe,job,rows,env,stage,rel,expected){
  const now=new Date().toISOString(),attempt=hash(job.id),pid='123';
  const frame={sequence:0,stream:'stdout',deltaBase64:Buffer.from('log').toString('base64')};
  const sha64=x=>createHash('sha256').update(x).digest('base64');
  const digest=sha64(['W1 '+attempt+' '+pid,'D 0 stdout '+frame.deltaBase64,
    ['Z',attempt,pid,0,1,3,sha64('log'),0,sha64(''),0,0].join(' ')].join('\n'));
  Object.assign(job,{writerProtocol:"W1",signal:null,writer:{terminal:true,jobId:job.id,pin:require("../lib/writer-guard.cjs").pin,attempt,pid,digest,chunkCount:1},createdAt:now,commandFinishedAt:now,finishedAt:now,terminal:true,
    exitCode:0,log:'log',reason:'terminal',status:'completed',artifacts:rel});
  const quota=require('../lib/build-evidence-store.cjs').requireStageQuota(receipts,recipe);
  const d=new Diagnostics(receipts,recipe,job,rows,env,quota);
  const from=stage;
  stage=path.join(d.root,job.id);
  copyTree(from,stage);
  d.stage(stage);assert.equal(d.delta(frame).toString(),'log');d.exit(job);
  d.finishStreams({stdout:'log',stderr:'',chunkCount:1},()=>{});
  d.capture(stage,true);assert.equal(d.outputHash,expected);
  d.seal(job,true);
  const receipt=receipts.issue({projectId:job.projectId,jobId:job.id,recipe,source:rows,
    environment:env,log:job.log,exitCode:0,artifacts:{path:rel,manifestHash:expected}});
  job.receiptId=receipt.id;
  d.cleanup();d.end(job);
  return receipt;
}
const sha=b=>createHash('sha256').update(b).digest('hex');
const source='files/work17-readonly-source/checkout',native='image/resources/app/assets/native/win32-x64/readonly-source.';
function put(root,rel,b){
  const file=path.join(root,rel);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,b);
}
const registration=['mcp.cjs','lib/role-tools.cjs','engine.cjs','lib/readonly-source-host.cjs',
  'main.cjs','desktop.cjs','ipc-methods.cjs','preload.cjs','lib/tools-config.cjs',
  'lib/builds.cjs','lib/native-pack-evidence.cjs','lib/build-evidence-store.cjs',
  'lib/runner-receipts.cjs','lib/readonly-source-reader.cjs','lib/readonly-source-paths.cjs',
  'lib/readonly-sources.cjs','lib/store.cjs','lib/sqlite-store.cjs','lib/codex.cjs',
  'lib/backups.cjs','lib/disk-space.cjs','lib/reviews.cjs','assets/runtime-sandbox-access.ps1','lib/extra-host.cjs'];
const runtime={name:'fixture',version:'1.0.0',main:'main.cjs',dependencies:{example:'1.0.0'}};
const sourcePackage=JSON.stringify({...runtime,private:true,scripts:{test:'fixture'},devDependencies:{}});
const lock=JSON.stringify({name:runtime.name,lockfileVersion:3});
function fixture(t,change=()=>{},editLog=log=>log,editImage=()=>{}){
  const base=path.resolve(__dirname,'../.work');fs.mkdirSync(base,{recursive:true});
  const dir=fs.mkdtempSync(path.join(base,'pack-host-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const s=new Store(path.join(dir,'project'));s.create('A1 fixture');
  const receipts=new RunnerReceipts(path.join(dir,'private'));
  volumeFixture(t,dir,receipts);
  const builds=new Builds({binary:()=>process.execPath,nodePath:process.execPath,receipts});
  const projectId=s.project().id,workId=randomUUID(),jobId=randomUUID(),rel='files/builds/'+jobId;
  const root=s.resolve(rel),src=s.resolve(source),stage=path.join(dir,'stage');
  put(src,'package.json',sourcePackage);put(src,'package-lock.json',lock);
  for(const name of ['scripts/pack.cjs','scripts/smoke-readonly-source.cjs',
    ...registration,'tests/native.cjs'])put(src,name,'fixture');
  for(const {path:file} of Object.values(criteria))put(src,file,file);
  const rows=manifest(src),rt=cleanRecipe({id:'rt',name:'test',command:'$node',args:['tests/native.cjs'],source,output:'out'});
  const env=environment(process.execPath,process.execPath,rt);
  const bytes=Buffer.alloc(80);bytes.write('MZ');bytes.writeUInt32LE(64,60);bytes.write('PE',64);bytes.writeUInt16LE(0x8664,68);
  const pending=JSON.stringify({schema:1,protocol:1,version:'pdr-1.0.0',sha256:sha(bytes),windowsValidation:{status:'pending',receiptSha256:null}});
  put(root,native+'exe',bytes);put(root,native+'json',pending);
  put(root,'image/ProjectDesk.exe','fixture');
  put(root,'image/resources/app/package.json',JSON.stringify(runtime));
  put(root,'image/resources/app/package-lock.json',lock);
  const pair={helper:sha(bytes),manifest:sha(pending)};
  const required=['native','adversarial','sqlite','mcp','pending-denial','consent-session-ui','role-tools'];
  const inventory=Object.fromEntries(['childEnv','cmake','compiler','linker','sdk'].map(k=>[k,sha(k)]));
  for(const name of registration)put(root,'image/resources/app/'+name,'fixture');
  put(root,'image/resources/app/lib/DeskWriter.exe',fs.readFileSync(path.join(__dirname,'../.work/work17-writer/DeskWriter.exe')));
  for(const name of Object.keys(require('../lib/host-image-inputs.cjs').pins))
    put(root,'image/resources/app/lib/'+name,fs.readFileSync(path.join(__dirname,'../.work/work17-writer',name)));
  editImage(path.join(root,'image/resources/app'));
  const candidate=require('../lib/native-pack-evidence.cjs').tree(path.join(root,'image'));
  const transcript=editLog([
    ...Object.values(criteria).flatMap(x=>x.cases).map((name,i)=>'ok '+(i+1)+' - '+name),
    ...['SDK','revoke','stop','timeout','cancel','crash','truncate'].map(tag=>'# W17 '+tag+' '+pair.helper),
    '# W17 PENDING '+pair.helper+' '+pair.manifest+' '+hash(candidate),
  ].join('\n'));
  const result={schema:1,before:pair,after:{...pair},inventory,imageHash:hash(manifest(root)),logSha256:sha(transcript),
    tests:required.map(id=>({id,path:criteria[id].path,sha256:sha(criteria[id].path),status:'passed',exitCode:0,
      cases:criteria[id].cases.map(name=>({name,status:'passed'}))})),
    counts:{passed:required.length,failed:0,cancelled:0,skipped:0,todo:0}};
  const inventoryHash=hash(inventory);change(result);put(root,'results.json',JSON.stringify(result));put(root,'native.log',transcript);
  const artifacts={path:rel,manifestHash:hash(manifest(root))};
  const tested={id:jobId,workId,projectId,recipeId:rt.id};
  const jobFile=s.resolve('.builds/jobs/'+jobId+'.json'),testStage=path.join(dir,'test-stage');
  copyTree(root,path.join(testStage,rt.output));
  const r=certify(receipts,rt,tested,rows,env,testStage,rel,artifacts.manifestHash);
  atomic(jobFile,tested);
  const {Reviews}=require('../lib/reviews.cjs');
  const work={id:workId,title:'fixture',kind:'code',status:'active',goal:'pack'};
  const reviews=new Reviews({store:()=>s,work:()=>work,jobs:()=>[],changed:()=>{}});
  const extra='files/criteria.txt',scopePath='files/scope.json';
  put(s.root,extra,'original');
  const inputs=[...rows.map(row=>source+'/'+row.path),extra];
  function scopeManifest(paths){
    const entries=paths.map(name=>{const b=fs.readFileSync(s.resolve(name));
      return {path:name,size:b.length,sha256:sha(b)};});
    const bytes=JSON.stringify({schema:1,workId,entries});
    put(s.root,scopePath,bytes);
    return {path:scopePath,sha256:sha(bytes)};
  }
  const configure=(paths,criteria)=>reviews.configure(s.root,{workId,criteria,
    scopeManifest:scopeManifest(paths),roles:['integration'],reasons:{ux:'fixture',domain:'fixture'}});
  const initial=configure(inputs,'native tests');
  const pins={reviewId:randomUUID(),baseline:reviews.fingerprint(s.root,initial),sourceHash:hash(rows),testRecipeHash:hash(rt),
    inventoryHash,hostHash:sha('installed'),required};
  const rp=cleanRecipe({id:'rp',name:'pack',command:'$node',source,output:'.work/work17-release',
    args:['scripts/pack.cjs','--work17-native-pack',JSON.stringify(pins)]});
  const job={id:randomUUID(),projectId,workId,recipeId:rp.id};
  reviews.state(s.root).runs.push({id:pins.reviewId,workId,role:'integration',round:1,
    baseline:pins.baseline,status:'submitted',verdict:'pass',checks:[{status:'pass'}],
    evidence:[{kind:'execution',receiptId:r.id,exitCode:0}]});
  reviews.save(s.root);
  const ctx={projectId,workId,approval:sha('approval'),decisionHash:sha('decision'),selected:s,test:rt,pack:rp};
  const releaseRun={workId};
  const resolve=(policy,release)=>({...ctx,...require('../lib/native-pack-evidence.cjs')
    .reviewProof(reviews,s.root,workId,policy,release,releaseRun)});
  copyTree(src,stage);
  const start=()=>begin(builds,s,rp,job,rows,env,resolve);
  const out=path.join(stage,rp.output),target=s.resolve('files/builds/'+job.id);
  function driver(){
    copyTree(path.join(stage,'.work/work17-input'),out);
  }
  return {reviews,configure,scopeManifest,inputs,extra,pins,resolve,releaseRun,result,transcript,required,start,driver,ctx,jobFile,tested,stage,out,target,root,artifacts,job,receipts,r,rows,rp,s,builds,env};
}
test('real fixture HMAC, separate E1 and R1, immutable E0, review revalidation',t=>{
  const f=fixture(t),pack=f.start();pack.inject(f.stage);f.driver();
  const seal=pack.publish(f.stage,f.target);
  assert.equal(hash(manifest(f.root)),f.artifacts.manifestHash);
  const d=JSON.parse(fs.readFileSync(path.join(f.target,'D1.json')));
  assert.equal(d.receiptSha256,sha(fs.readFileSync(path.join(f.receipts.root,f.r.id+'.json'))));
  assert.equal(d.packJobId,f.job.id);assert.equal(d.complete,false);
  const rel='files/builds/'+f.job.id;
  const r1=certify(f.receipts,f.rp,f.job,f.rows,f.env,f.stage,rel,seal);
  atomic(f.s.resolve('.builds/jobs/'+f.job.id+'.json'),f.job);
  const d1=rel+'/D1.json',paths=[...f.inputs,d1];
  const plan=f.configure(paths,'release checks');
  const refresh=()=>{f.releaseRun.baseline=f.reviews.fingerprint(f.s.root,plan);};
  const verify=()=>f.builds.verifyReceipt(f.s,f.rp,r1.id,f.resolve);
  refresh();
  assert.notEqual(f.releaseRun.baseline,f.pins.baseline);
  f.releaseRun.baseline=sha('stale release');
  assert.throws(verify,/release baseline/);refresh();
  assert.equal(verify().id,r1.id);
  assert.throws(()=>f.builds.verifyReceipt(f.s,f.rp,r1.id),/host required/);
  const approval=f.ctx.approval;
  f.ctx.approval=sha('changed');assert.throws(verify,/delta/);f.ctx.approval=approval;
  const decision=f.ctx.decisionHash;
  f.ctx.decisionHash=sha('replaced');assert.throws(verify,/delta/);f.ctx.decisionHash=decision;
  put(f.s.root,source+'/package.json','changed');
  assert.throws(verify,/Результат проверки устарел/);
  put(f.s.root,source+'/package.json',sourcePackage);
  const jobPath=f.s.resolve('.builds/jobs/'+f.job.id+'.json');
  const forged=structuredClone(f.job);forged.sourceReview.plan.criteria='changed';
  atomic(jobPath,forged);assert.throws(verify,/source review seal/);atomic(jobPath,f.job);
  // Even a fresh B1 cannot bless changed R0 inputs or a narrowed persisted plan.
  const replace=names=>{plan.scopeManifest=f.scopeManifest(names);refresh();};
  put(f.s.root,f.extra,'changed');replace(paths);
  assert.throws(verify,/integration review/);
  put(f.s.root,f.extra,'original');replace(paths.filter(name=>name!==f.extra));
  assert.throws(verify,/missing release input/);
  put(f.s.root,'files/other.json',JSON.stringify(d));
  replace([...f.inputs,'files/other.json']);assert.throws(verify,/release D1/);
  replace(paths);assert.equal(verify().id,r1.id);
  put(f.s.root,d1,JSON.stringify({...d,packJobId:randomUUID()}));replace(paths);
  assert.throws(verify,/Результат проверки устарел/);
});
test('R0 rejects aliases before processing the receipt source manifest',t=>{
  const f=fixture(t);
  for(const alias of [source+'/',source.replace('checkout','CHECKOUT')]){
    assert.throws(()=>f.builds.verifyReceipt(f.s,{...f.ctx.test,source:alias},f.r.id),
      {message:'WORK17_EVIDENCE: source alias'});
  }
});
test('signed E0 rejects package drift present before the first snapshot',t=>{
  for(const [edit,reason] of [
    [app=>fs.unlinkSync(path.join(app,'package-lock.json')),/missing image\/resources\/app\/package-lock\.json/],
    [app=>put(app,'package-lock.json',lock.replace('3','2')),/package-lock\.json mismatch/],
    [app=>put(app,'package.json',JSON.stringify({...runtime,dependencies:{example:'2.0.0'}})),/package metadata/],
  ])assert.throws(fixture(t,undefined,undefined,edit).start,reason);
});
test('signed E0 cannot bless a missing or substituted registration before its first snapshot',t=>{
 for(const name of registration)for(const remove of [true,false]){
   const f=fixture(t,undefined,undefined,app=>{
     const file=path.join(app,name);
     if(remove)fs.unlinkSync(file);else fs.writeFileSync(file,'changed');
   });
   assert.throws(f.start,{message:'WORK17_PACK: registration mismatch '+name});
 }
});
test('each required case needs both its result and its TAP event even with zero skips',t=>{
 const {validateResults}=require('../lib/native-pack-evidence.cjs');
 const {result,transcript,required,root,rows}=fixture(t);
 const policy={required,inventoryHash:hash(result.inventory)},output=manifest(root);
 function validate(r,log){
   const bytes=Buffer.from(log),digest=sha(bytes);
   validateResults({...r,logSha256:digest},policy,
     output.map(row=>row.path==='native.log'?{...row,size:bytes.length,sha256:digest}:row),rows,bytes);
 }
 assert.equal(result.counts.skipped,0);
 for(const name of ["Windows SDK revoke interrupts a pending real helper read before delivery","Windows SDK stop interrupts a pending real helper read before delivery"])
   assert.ok(criteria.mcp.cases.includes(name));
 assert.ok(criteria['role-tools'].cases.includes('unprivileged MCP roles cannot discover or call source methods'));
 validate(result,transcript);
 for(const [i,group] of result.tests.entries())for(const [j,item] of group.cases.entries()){
   const partial=structuredClone(result);
   partial.tests[i].cases.splice(j,1);
   assert.throws(()=>validate(partial,transcript),/case count/);
   const log=transcript.split('\n').filter(line=>!line.endsWith(' - '+item.name)).join('\n');
   assert.throws(()=>validate(result,log),/missing TAP case/);
 }
});
test('even signed skipped, incomplete or mismatched results fail',t=>{
  for(const [change,reason] of [
    [r=>r.counts.skipped++,'counts'],[r=>r.tests.pop(),'tests'],[r=>r.tests[0].status='todo','test identity'],
    [r=>r.tests[0].sha256=sha('other'),'test identity'],[r=>r.after.helper=sha('swap'),'test pair'],
    [r=>r.inventory.sdk=sha('other'),'inventory'],
    [r=>Object.assign(r.tests[0],{path:'scripts/pack.cjs',sha256:sha('fixture')}),'test identity'],
    [r=>r.tests.forEach(test=>Object.assign(test,{path:'tests/native.cjs',sha256:sha('fixture')})),'test identity'],
    [r=>r.tests[0].cases=r.tests[4].cases,'case identity'],
    [r=>r.tests[1].cases.pop(),'case count'],[r=>r.tests[1].cases[0].status='skipped','case identity'],
    [r=>r.tests[1].cases[0]=r.tests[1].cases[1],'case identity']]){
    assert.throws(fixture(t,change).start,{message:'WORK17_PACK: '+reason});
  }
});
test('zero skipped groups cannot replace a required execution or its TAP evidence',t=>{
 for(const id of ['adversarial','mcp','pending-denial','sqlite','role-tools']){
  const missing=fixture(t,r=>{
   assert.equal(r.counts.skipped,0);
   r.tests.find(x=>x.id===id).cases.pop();
  });
  assert.throws(missing.start,/case count/);
 }
 for(const [edit,reason] of [
  [log=>log.replace('ok 1 - ','# '),/missing TAP case/],
  [log=>log.replace('# W17 SDK ','# mock '),/native execution/],
  [log=>log.replace('# W17 revoke ','# mock '),/native execution/],
  [log=>log.replace('# W17 stop ','# mock '),/native execution/],
  [log=>log.replace('# W17 PENDING ','# mock '),/pending execution/],
  [log=>log.replace('# W17 timeout ','# W17 timeout other'),/native execution/],
  [log=>log.replace('# W17 crash ','# W17 crash other'),/native execution/],
  [log=>log+'\nnot ok 90 - helper',/failed TAP event/],
 ])assert.throws(fixture(t,undefined,edit).start,reason);
});
test('foreign job and changes after verification cannot authorize pack',t=>{
  const f=fixture(t);atomic(f.jobFile,{...f.tested,workId:randomUUID()});assert.throws(f.start,/WORK17_EVIDENCE: foreign binding or slot/);
  atomic(f.jobFile,f.tested);const pack=f.start();f.ctx.approval=sha('new approval');
  assert.throws(()=>pack.inject(f.stage),/authority/);
});
test('postflight rejects stage substitution, E0 edits, extra payload and replayed D1',t=>{
  let index=0;
  for(const alter of [f=>put(f.stage,'.work/work17-input/'+native+'exe','swap'),
    f=>put(f.root,'native.log','edit'),f=>put(f.out,'extra','extra'),f=>put(f.out,'D1.json','old'),
    f=>put(f.out,native+'json',fs.readFileSync(path.join(f.root,native+'json'))),
    f=>put(f.out,'image/ProjectDesk.exe','changed')]){
    const f=fixture(t),pack=f.start();pack.inject(f.stage);f.driver();alter(f);
    assert.throws(()=>pack.publish(f.stage,f.target),index++===1?/Результат проверки устарел/:/WORK17_PACK: unexpected release delta/);assert.equal(fs.existsSync(f.target),false);
  }
});

test('E0 rejects undeclared extra.cjs included before the first candidate hash',t=>{
 const extra='module.exports = 42;';
 assert.notEqual(sha(extra),require('../lib/writer-guard.cjs').pin);
 const f=fixture(t,undefined,undefined,app=>{
  fs.writeFileSync(path.join(app,'lib','extra.cjs'),extra);
 });
 assert.ok(!f.rows.some(r=>r.path==='lib/extra.cjs'));
 assert.throws(f.start,/DeskWriter image verification failed/);
});
test('E0 rejects missing and substituted writer image',t=>{
 for(const drop of [true,false]){
  const f=fixture(t,undefined,undefined,app=>{
   const file=path.join(app,'lib','DeskWriter.exe');
   if(drop)fs.unlinkSync(file);else fs.writeFileSync(file,'wrong');
  });
  assert.throws(f.start,/DeskWriter image verification failed/);
 }
});