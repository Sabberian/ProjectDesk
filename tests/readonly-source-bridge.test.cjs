'use strict';
// Authored in P3; execution belongs to P5. Only isolated ordinary fixture data.
// No production source, profile, helper invocation or Windows safety receipt.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const H=require('../lib/readonly-source-host.cjs');
const P=require('../lib/readonly-sources.cjs');
const {EXACT_PATHS}=require('../lib/readonly-source-paths.cjs');
const sha=x=>createHash('sha256').update(x).digest('hex');
const deferred=()=>{let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};};
function serial(){let tail=Promise.resolve();return async fn=>{
 const previous=tail,gate=deferred();tail=gate.promise;
 await previous;try{return await fn();}finally{gate.resolve();}
};}
function memory(){
 let raw=null;const lines=[];
 const controls={badAudit:false,corrupt:false,writeFailure:false,onAppend:null};
 const storage={withLock:serial(),read:()=>controls.corrupt?'{"schema":999}':raw,
   writeAtomic:text=>{if(controls.writeFailure)throw Error('SECRET raw disk diagnostic');raw=text;}};
 const auditStorage={withLock:serial(),readSizes:()=>[0,0,0,0],rotate:()=>{},
   append:async line=>{if(controls.badAudit)throw Error('SECRET audit');if(controls.onAppend)await controls.onAppend(JSON.parse(line));lines.push(line);}};
 return {storage,auditStorage,controls,lines,raw:()=>raw};
}
function fixture(t, disk=memory()){
 const key='C:/fixture/project::worker:'+randomUUID(),adminKey='C:/fixture/coordinator';
 const taskId=randomUUID(),attemptId=randomUUID(),workerId=key.split('::worker:')[1];
 const agent={},admin={};
 const state={agent,root:'C:/fixture/project',projectId:H.APPROVED.recipientProjectId,role:'worker',
  authority:'implementation',workerId,taskId,attemptId,assignmentStatus:'running',taskStatus:'active',
  workActive:true,open:true,connected:true,busy:true,starting:false,resetting:false,stopRequested:false,
  followUp:false,reviewId:null,cancelled:false,planIdentity:'fixture-plan'};
 const administrator={agent:admin,root:adminKey,projectId:'coordinator',role:'coordinator',
  open:true,connected:true,busy:true,starting:false,resetting:false,stopRequested:false};
 const sessions=new Map([[key,state],[adminKey,administrator]]);
 let validApproval=true,readImpl=async(r,relativePath)=>{
  const content=Buffer.from('\ufefffixture\r\n','utf8');
  return {relativePath,originalPath:r.canonicalBase+'/'+relativePath,encoding:'base64',
   content:content.toString('base64'),sha256:sha(content),byteLength:content.length,
   readStartedAt:'2026-01-01T00:00:00.000Z',readCompletedAt:'2026-01-01T00:00:00.001Z',
   mtimeUtc:'2026-01-01T00:00:00.000Z'};
 };
 const deps={storage:disk.storage,auditStorage:disk.auditStorage,
  inspectSession:k=>sessions.get(k),
  resolveAssignment:cfg=>[...sessions.values()].find(s=>s.workerId===cfg.workerId&&s.taskId===cfg.taskId&&s.projectId===cfg.recipientProjectId),
  approve:()=>validApproval,
  reader:{verifyBase:async canonicalBase=>({canonicalBase,volumeId:'0'.repeat(16),rootId:'1'.repeat(32)}),
   readFile:(...args)=>readImpl(...args)}};
 const host=H.createHost(deps);
 let token=host.attach(key,agent).PROJECT_DESK_SOURCE_TOKEN;
 const adminToken=host.attach(adminKey,admin).PROJECT_DESK_SOURCE_ADMIN_TOKEN;
 const config={recipientProjectId:state.projectId,workerId,taskId,basePath:'C:/fixture/source',
  paths:[...EXACT_PATHS],approval:{projectId:randomUUID(),workId:randomUUID(),specHash:'a'.repeat(64),planHash:'b'.repeat(64)},expectedRevision:0};
 const request=(name,args={},options={})=>{
  const isAdmin=['source_configure','source_revoke'].includes(name);
  return host.handle({root:isAdmin?adminKey:state.root,session:isAdmin?adminKey:key,action:H.ACTIONS[name],args,...options.envelope},
   {[isAdmin?'x-project-desk-source-admin':'x-project-desk-source']:isAdmin?adminToken:token,...options.headers},options.deliver,options.signal);
 };
 t.after(()=>{host.invalidate(agent);host.invalidate(admin);});
 return {host,disk,state,administrator,agent,admin,sessions,key,adminKey,config,request,deps,
  token:()=>token,adminToken,approval:v=>{validApproval=v;},reader:fn=>{readImpl=fn;},
  reattach:()=>{token=host.attach(key,state.agent).PROJECT_DESK_SOURCE_TOKEN;return token;},
  configure:()=>request('source_configure',config)};
}
const denied=async(promise,codes=['ACCESS_DENIED'])=>assert.rejects(promise,e=>{
 assert.ok(codes.includes(e.code),e.code);assert.equal(e.message,e.code);
 for(const key of ['content','bytes','byteLength'])assert.equal(Object.hasOwn(e,key),false);
 assert.ok(!JSON.stringify(e).includes('SECRET'));return true;
});
test('exact live assignment reads BOM/CRLF bytes, lists only five paths and adds provenance',async t=>{
 const f=fixture(t),g=await f.configure();
 const list=await f.request('source_list');
 assert.deepEqual(list,{sources:[{sourceId:g.sourceId,revision:1,paths:[...EXACT_PATHS],maxBytes:P.LIMITS.maxBytes,method:'source_read'}]});
 const result=await f.request('source_read',{sourceId:g.sourceId,path:EXACT_PATHS[0]});
 const raw=Buffer.from(result.content,'base64');
 assert.equal(raw.toString('utf8'),'\ufefffixture\r\n');assert.equal(result.sha256,sha(raw));assert.equal(result.byteLength,raw.length);
 assert.equal(result.projectId,f.state.projectId);assert.equal(result.workerId,f.state.workerId);
 assert.equal(result.taskId,f.state.taskId);assert.match(result.sessionGeneration,/^[a-f0-9-]{36}$/);
 assert.equal(result.originalPath,f.config.basePath+'/'+EXACT_PATHS[0]);
 assert.equal(f.host.usage().reads,0);
 assert.ok(!f.disk.raw().includes(f.token()));assert.ok(!f.disk.lines.join('').includes(f.token()));
 assert.ok(!f.disk.lines.join('').includes(result.content));
});
test('only separate admin and source tokens authorize; source ID and common Bearer are not grants',async t=>{
 const f=fixture(t),g=await f.configure();
 const a={sourceId:g.sourceId,path:EXACT_PATHS[0]};
 for(const headers of [
  {'x-project-desk-source':''},{'x-project-desk-source':f.adminToken},
  {'x-project-desk-source':'0'.repeat(64),authorization:'Bearer common'},
 ])await denied(f.request('source_read',a,{headers}));
 await denied(f.request('source_configure',f.config,{headers:{'x-project-desk-source-admin':f.token()}}));
 await denied(f.request('source_revoke',{sourceId:g.sourceId,expectedRevision:1},{headers:{'x-project-desk-source-admin':''}}));
});
test('worker, supervisor, foreign admin root and stale approval cannot configure',async t=>{
 const f=fixture(t);
 for(const role of ['worker','supervisor']){
   f.state.role=role;
   await denied(f.request('source_configure',f.config,{envelope:{root:f.state.root,session:f.key},
     headers:{'x-project-desk-source-admin':f.token()}}));
 }
 f.state.role='worker';
 await denied(f.request('source_configure',f.config,{envelope:{root:f.state.root}}));
 f.approval(false);
 await denied(f.configure());
 assert.equal(f.disk.raw(),null);
});
test('wrong root/session and foreign source fail without source metadata',async t=>{
 const f=fixture(t),g=await f.configure(),a={sourceId:g.sourceId,path:EXACT_PATHS[0]};
 for(const envelope of [{root:'C:/other'},{session:f.adminKey}])
  await denied(f.request('source_read',a,{envelope}));
 await denied(f.request('source_read',{...a,sourceId:randomUUID()}));
});
test('roles, task, worker, attempt, plan and lifecycle checked on every request',async t=>{
 const f=fixture(t),g=await f.configure();
 for(const delta of [
  {role:'standalone'},{role:'supervisor'},{role:'coordinator'},{role:'reviewer:code'},{authority:'documentary'},
  {taskId:randomUUID()},{workerId:randomUUID()},{projectId:randomUUID()},{attemptId:randomUUID()},
  {agent:{}},{planIdentity:'changed'},{followUp:true},{reviewId:randomUUID()},{cancelled:true},
  {assignmentStatus:'done'},{taskStatus:'done'},{workActive:false},{open:false},
  {connected:false},{stopRequested:true},{resetting:true},{busy:false,starting:false},
 ]) {
  const saved={...f.state};Object.assign(f.state,delta);
  await denied(f.request('source_read',{sourceId:g.sourceId,path:EXACT_PATHS[0]}));
  Object.assign(f.state,saved);
 }
 f.approval(false);await denied(f.request('source_list'));
});
test('extra fields, paths, request size, CAS and exact five-path configuration',async t=>{
 const f=fixture(t),g=await f.configure();
 await denied(f.request('source_list',{root:'forged'}),['INVALID_ARGUMENT']);
 for(const a of [
  {sourceId:g.sourceId,path:EXACT_PATHS[0],root:'C:/evil'},
  {sourceId:g.sourceId,path:'x'.repeat(5000)},
 ])await denied(f.request('source_read',a),['INVALID_ARGUMENT']);
 for(const value of ['../secret','work/moex_archive.py:secret','work/cache.json','work','WORK/moex_archive.py','C:work','work/NUL','work/MOEX_A~1.PY','work/file.','work/file ','work/é','//server/share','//?/C:/file'])
  await denied(f.request('source_read',{sourceId:g.sourceId,path:value}),['UNSAFE_PATH','ACCESS_DENIED']);
 const again=await f.configure();assert.equal(again.sourceId,g.sourceId);assert.equal(again.revision,g.revision);
 await denied(f.request('source_configure',{...f.config,sourceId:g.sourceId,expectedRevision:99}),['REVISION_CHANGED']);
 assert.equal((await f.request('source_list')).sources[0].revision,g.revision);
 await denied(f.request('source_revoke',{sourceId:randomUUID(),expectedRevision:1}));
 assert.ok((await f.request('source_read',{sourceId:g.sourceId,path:EXACT_PATHS[0]})).byteLength);
 await denied(f.request('source_configure',{...f.config,paths:[...EXACT_PATHS.slice(1),EXACT_PATHS[1]]}),['INVALID_ARGUMENT']);
});
test('two concurrent rejected revokes preserve the live binding',async t=>{
 const base=path.resolve(__dirname,'../.work');fs.mkdirSync(base,{recursive:true});
 const dir=fs.mkdtempSync(path.join(base,'source-conflicts-')),disk=H.createDiskStorage(dir);
 t.after(()=>{disk.close();fs.rmSync(dir,{recursive:true,force:true});});
 const f=fixture(t,{storage:disk.registry,auditStorage:disk.audit}),g=await f.configure();
 const conflict=()=>denied(f.request('source_revoke',{sourceId:g.sourceId,expectedRevision:99}),['REVISION_CHANGED']);
 await Promise.all([conflict(),conflict()]);
 assert.equal((await f.request('source_list')).sources[0].revision,g.revision);
 assert.ok((await f.request('source_read',{sourceId:g.sourceId,path:EXACT_PATHS[0]})).byteLength);
});

test('completion invalidates token even if the same agent becomes busy again; restart has no grant',async t=>{
 const f=fixture(t),g=await f.configure(),old=f.token();
 f.host.invalidate(f.agent);f.state.busy=false;f.state.busy=true;
 await denied(f.request('source_list'));
 f.reattach();
 await denied(f.request('source_list'));
 await denied(f.request('source_list',{}, {headers:{'x-project-desk-source':old}}));
 const restarted=H.createHost(f.deps);
 const token=restarted.attach(f.key,f.agent).PROJECT_DESK_SOURCE_TOKEN;
 await denied(restarted.handle({root:f.state.root,session:f.key,action:'sourceList',args:{}},{'x-project-desk-source':token}));
 assert.equal(JSON.parse(f.disk.raw()).sources[0].enabled,true);
 restarted.invalidate(f.agent);
});
test('revoke commits even if audit fails; replay does not resurrect access',async t=>{
 const f=fixture(t),g=await f.configure();
 f.disk.controls.badAudit=true;
 await denied(f.request('source_revoke',{sourceId:g.sourceId,expectedRevision:1}),['AUDIT_UNAVAILABLE']);
 assert.equal(JSON.parse(f.disk.raw()).sources[0].enabled,false);
 f.disk.controls.badAudit=false;
 await denied(f.request('source_read',{sourceId:g.sourceId,path:EXACT_PATHS[0]}),['SOURCE_REVOKED']);
 assert.equal((await f.request('source_revoke',{sourceId:g.sourceId,expectedRevision:1})).enabled,false);
 await denied(f.configure(),['REVISION_CHANGED']);
});
test('revoke aborts helper, keeps lease until settlement and never returns partial data',async t=>{
 const f=fixture(t),g=await f.configure(),started=deferred(),settled=deferred();
 let signal;
 f.reader(async(_r,_p,options)=>{signal=options.signal;started.resolve();await settled.promise;
  throw Object.assign(Error('SOURCE_REVOKED'),{code:'SOURCE_REVOKED'});});
 const pending=f.request('source_read',{sourceId:g.sourceId,path:EXACT_PATHS[0]});
 const outcome=denied(pending,['SOURCE_REVOKED']);
 await started.promise;assert.equal(f.host.usage().reads,1);
 await f.request('source_revoke',{sourceId:g.sourceId,expectedRevision:1});
 assert.equal(signal.aborted,true);assert.equal(f.host.usage().reads,1);
 settled.resolve();await outcome;assert.equal(f.host.usage().reads,0);
});
test('reconfigure aborts a pending read and changes revision',async t=>{
 const f=fixture(t),g=await f.configure(),started=deferred(),end=deferred();let signal;
 f.reader(async(_r,_p,o)=>{signal=o.signal;started.resolve();await end.promise;throw Object.assign(Error('SOURCE_REVOKED'),{code:'SOURCE_REVOKED'});});
 const outcome=denied(f.request('source_read',{sourceId:g.sourceId,path:EXACT_PATHS[0]}),['SOURCE_REVOKED']);
 await started.promise;
 const next=await f.request('source_configure',{...f.config,sourceId:g.sourceId,expectedRevision:1});
 assert.equal(next.revision,2);assert.equal(signal.aborted,true);end.resolve();await outcome;
});
test('revocation queued during audit prevents delivery after audit await',async t=>{
 const f=fixture(t),g=await f.configure(),entered=deferred(),release=deferred();
 f.disk.controls.onAppend=async e=>{if(e.event==='read'&&e.phase==='success'){entered.resolve();await release.promise;}};
 let delivered=false;
 const read=f.request('source_read',{sourceId:g.sourceId,path:EXACT_PATHS[0]},{deliver:async()=>{delivered=true;}});
 const outcome=denied(read,['SOURCE_REVOKED','SOURCE_BUSY']);
 await entered.promise;
 const revoke=f.request('source_revoke',{sourceId:g.sourceId,expectedRevision:1});
 release.resolve();await revoke;await outcome;assert.equal(delivered,false);
});
const readAudit=f=>f.disk.lines.map(line=>JSON.parse(line)).filter(event=>event.event==='read');
test('reader errors identify each authorized path and omit payload data',async t=>{
 const f=fixture(t),g=await f.configure();
 const paths=EXACT_PATHS.filter(path=>path.endsWith('/health.json')||path.endsWith('/portfolio.json'));
 assert.equal(paths.length,2);
 f.reader(async()=>{throw Object.assign(Error('SECRET reader diagnostic'),{code:'FILE_TOO_LARGE'});});
 for(const path of paths)await denied(f.request('source_read',{sourceId:g.sourceId,path}),['FILE_TOO_LARGE']);
 const errors=readAudit(f);
 assert.deepEqual(errors.map(({phase,code,sourceId,revision,relativePath})=>
  ({phase,code,sourceId,revision,relativePath})),paths.map(relativePath=>
  ({phase:'error',code:'FILE_TOO_LARGE',sourceId:g.sourceId,revision:g.revision,relativePath})));
 assert.notEqual(errors[0].requestId,errors[1].requestId);
 for(const error of errors){
  for(const key of ['content','bytes','byteLength','sha256','originalPath'])assert.equal(Object.hasOwn(error,key),false);
 }
 const audit=f.disk.lines.join('');
 assert.ok(!audit.includes('SECRET reader diagnostic'));
 assert.ok(!audit.includes(f.token()));
});
test('read rejected before grant omits source identity and path from audit',async t=>{
 const f=fixture(t),g=await f.configure();
 f.approval(false);
 let readerCalled=false;
 f.reader(async()=>{readerCalled=true;});
 await denied(f.request('source_read',{sourceId:g.sourceId,path:EXACT_PATHS[0]}));
 assert.equal(readerCalled,false);
 const errors=readAudit(f);
 assert.equal(errors.length,1);
 const [error]=errors;
 assert.equal(error.phase,'error');
 assert.equal(error.code,'ACCESS_DENIED');
 for(const key of ['sourceId','revision','relativePath'])assert.equal(Object.hasOwn(error,key),false);
});
test('approval expires while audit awaits: bytes are withheld',async t=>{
 const f=fixture(t),g=await f.configure(),path=EXACT_PATHS[0];
 f.disk.controls.onAppend=async e=>{if(e.event==='read'&&e.phase==='success')f.approval(false);};
 let delivered=false;
 await denied(f.request('source_read',{sourceId:g.sourceId,path},{deliver:async()=>{delivered=true;}}));
 assert.equal(delivered,false);
 const events=readAudit(f);
 assert.deepEqual(events.map(e=>e.phase),['success','error']);
 const [success,error]=events;
 assert.equal(error.requestId,success.requestId);
 assert.equal(error.code,'ACCESS_DENIED');
 for(const event of events){
  assert.equal(event.sourceId,g.sourceId);
  assert.equal(event.revision,g.revision);
  assert.equal(event.relativePath,path);
 }
 assert.equal(Object.hasOwn(error,'byteLength'),false);
 assert.equal(Object.hasOwn(error,'sha256'),false);
});
test('single session and response-buffer leases, malformed/oversize reader and audit fail closed',async t=>{
 const f=fixture(t),g=await f.configure(),entered=deferred(),release=deferred();
 const pending=f.request('source_read',{sourceId:g.sourceId,path:EXACT_PATHS[0]},{
  deliver:async result=>{entered.resolve();await release.promise;return result;}
 });
 await entered.promise;assert.equal(f.host.usage().reads,1);
 await denied(f.request('source_read',{sourceId:g.sourceId,path:EXACT_PATHS[1]}),['SOURCE_BUSY']);
 release.resolve();await pending;assert.equal(f.host.usage().reads,0);
 f.reader(async()=>({byteLength:P.LIMITS.maxBytes+1}));
 await denied(f.request('source_read',{sourceId:g.sourceId,path:EXACT_PATHS[0]}),['FILE_TOO_LARGE']);
 f.reader(async()=>({byteLength:0}));
 await denied(f.request('source_read',{sourceId:g.sourceId,path:EXACT_PATHS[0]}),['READER_UNAVAILABLE']);
 f.disk.controls.badAudit=true;
 await denied(f.request('source_read',{sourceId:g.sourceId,path:EXACT_PATHS[0]}),['AUDIT_UNAVAILABLE']);
 assert.equal(f.host.usage().reads,0);
});
test('four host slots and independent payload/base64/envelope budgets',()=>{
 const limiter=P.createReadLimiter(),sessions=Array.from({length:5},()=>({}));
 const leases=sessions.slice(0,4).map(s=>limiter.acquire(s));
 assert.deepEqual(limiter.usage(),{reads:4,payloadBytes:4*1024*1024,base64Chars:4*1398104,envelopeBytes:4*1572864});
 assert.throws(()=>limiter.acquire(sessions[4]),{code:'SOURCE_BUSY'});
 assert.throws(()=>leases[0].checkOutput(1398105,1),{code:'FILE_TOO_LARGE'});
 assert.throws(()=>leases[0].checkOutput(1,1572865),{code:'FILE_TOO_LARGE'});
 leases.forEach(l=>l.release());assert.equal(limiter.usage().reads,0);
});
test('deadline never releases a lease until explicit settlement cleanup',()=>{
 let time=0;const limiter=P.createReadLimiter({monotonicNow:()=>time}),lease=limiter.acquire({});
 time=10000;assert.throws(()=>lease.check(),{code:'READ_TIMEOUT'});assert.equal(limiter.usage().reads,1);
 lease.release();assert.equal(limiter.usage().reads,0);
});
test('corrupt registry and uncertain writes fail closed without diagnostics',async t=>{
 const f=fixture(t);f.disk.controls.corrupt=true;
 await denied(f.configure(),['SOURCE_UNAVAILABLE']);
 f.disk.controls.corrupt=false;f.disk.controls.writeFailure=true;
 await denied(f.configure(),['SOURCE_UNAVAILABLE']);assert.equal(f.disk.raw(),null);
});
test('two host instances share storage CAS; no duplicate source after concurrent configure',async t=>{
 const disk=memory(),f=fixture(t,disk);
 const second=H.createHost(f.deps);
 const adminToken=second.attach(f.adminKey,f.admin).PROJECT_DESK_SOURCE_ADMIN_TOKEN;
 second.attach(f.key,f.agent);
 const other=()=>second.handle({root:f.adminKey,session:f.adminKey,action:'sourceConfigure',args:f.config},{'x-project-desk-source-admin':adminToken});
 const results=await Promise.all([f.configure(),other()]);
 assert.equal(results[0].sourceId,results[1].sourceId);
 assert.equal(JSON.parse(disk.raw()).sources.length,1);
 second.invalidate(f.agent);second.invalidate(f.admin);
});
test('Work17 approval pins match the amended spec, plan and combined decision',()=>{
 assert.equal(H.APPROVED.specHash,'b4515dcbcd5906260504ecb12d58e8ae7286938a92f21770d9f280552cc54991');
 assert.equal(H.APPROVED.planHash,'789a453be21c001b364e245d3b9792cecd61f2c4371c8d8edce0e4da8643b20c');
 assert.equal(H.APPROVED.combinedHash,'d7c3fcf54499b035bc7ba3013a0d274d9f0459bffc88b22eaf6f4f9dd19c7799');
});
test('saved approval requires matching actual bytes, latest approved decision and delivery, even in light mode',()=>{
 const projectId=randomUUID(),workId=randomUUID(),recipientProjectId=randomUUID();
 const doc=text=>({text,hash:sha(text)});
 const spec=doc('fixture spec'),plan=doc('fixture plan'),mapping=doc('fixture mapping'),appendix=doc('fixture appendix');
 const combined=sha('spec.md\0'+spec.text+'plan.md\0'+plan.text);
 const contract={projectId,workId,recipientProjectId,basePath:'C:/fixture/source',basePathSha256:sha('C:/fixture/source'),specHash:spec.hash,planHash:plan.hash,
  mappingHash:mapping.hash,appendixHash:appendix.hash,combinedHash:combined};
 const config={recipientProjectId,basePath:contract.basePath,paths:[...EXACT_PATHS],
  approval:{projectId,workId,specHash:spec.hash,planHash:plan.hash}};
 const evidence={projectId,work:{id:workId,status:'active',kind:'code',workflowMode:'light',approvedHash:combined},
  decisions:[{workId,kind:'plan',status:'answered',response:{action:'approve'},specHash:combined,answerDelivery:{status:'sent'}}],
  spec,plan,mapping,appendix};
 assert.equal(H.verifyApprovalEvidence(config,evidence,contract),true);
 // A previously coherent approval cannot authorize the amended contract.
 const oldSpec=doc('previous spec'),oldPlan=doc('previous plan');
 const oldCombined=sha('spec.md\0'+oldSpec.text+'plan.md\0'+oldPlan.text);
 const oldPins={specHash:oldSpec.hash,planHash:oldPlan.hash};
 const oldConfig={...config,approval:{...config.approval,...oldPins}};
 const approved=evidence.decisions[0];
 const previous={...approved,specHash:oldCombined};
 const oldEvidence={...evidence,spec:oldSpec,plan:oldPlan,
  work:{...evidence.work,approvedHash:oldCombined},decisions:[previous]};
 assert.equal(H.verifyApprovalEvidence(oldConfig,oldEvidence,{...contract,...oldPins,combinedHash:oldCombined}),true);
 const reject=(c,e,p=contract)=>assert.throws(()=>H.verifyApprovalEvidence(c,e,p),{code:'ACCESS_DENIED'});
 reject(oldConfig,oldEvidence);
 reject(config,evidence,{...contract,combinedHash:oldCombined});
 reject(config,{...evidence,work:{...evidence.work,approvedHash:oldCombined}});
 reject(config,{...evidence,plan:{...plan,text:plan.text+'\n'}});
 for(const key of ['specHash','planHash']){
  reject({...config,approval:{...config.approval,[key]:oldPins[key]}},evidence);
  reject(config,evidence,{...contract,[key]:oldPins[key]});
 }
 // Only the latest plan for this work counts, even with an older valid answer.
 assert.equal(H.verifyApprovalEvidence(config,{...evidence,decisions:[previous,approved]},contract),true);
 for(const latest of [
  previous,
  {...approved,response:{action:'reject'}},
  {...approved,revokedAt:'2026-01-01T00:00:00.000Z'},
  {...approved,answerDelivery:{status:'failed'}},
 ])reject(config,{...evidence,decisions:[approved,latest,{...approved,workId:randomUUID()}]});
 assert.throws(()=>H.verifyApprovalEvidence({...config,approval:{...config.approval,specHash:'0'.repeat(64)}},evidence,contract),{code:'ACCESS_DENIED'});
 for(const mutate of [
  e=>e.decisions=[],e=>e.work.approvedHash=null,e=>e.work.status='done',
  e=>e.work.kind='general',e=>e.decisions[0].specHash='0'.repeat(64),
  e=>e.spec.text+='changed',e=>e.mapping.text+='changed',
  e=>e.decisions[0].answerDelivery.status='unknown',e=>e.decisions[0].response.action='reject',
  e=>e.decisions.push({...e.decisions[0],status:'open'}),
  e=>e.decisions[0].revokedAt='2026-01-01T00:00:00.000Z',
 ]){const e=structuredClone(evidence);mutate(e);assert.throws(()=>H.verifyApprovalEvidence(config,e,contract),{code:'ACCESS_DENIED'});}
});
test('strict schemas at every object boundary and runtime exactness',()=>{
 for(const schema of Object.values(H.schemas))assert.equal(schema.additionalProperties,false);
 assert.equal(H.schemas.source_configure.properties.approval.additionalProperties,false);
 assert.equal(H.schemas.source_configure.properties.paths.maxItems,5);
 assert.throws(()=>H.input('source_configure',{root:'C:/evil'}),{code:'INVALID_ARGUMENT'});
 assert.throws(()=>H.input('source_list',[]),{code:'INVALID_ARGUMENT'});
});
test('disk lock is shared across adapter instances, bounded, and never stolen',async t=>{
 const base=path.resolve(__dirname,'../.work');fs.mkdirSync(base,{recursive:true});
 const dir=fs.mkdtempSync(path.join(base,'source-host-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const a=H.createDiskStorage(dir),b=H.createDiskStorage(dir);
 const entered=deferred(),release=deferred();
 const holding=a.registry.withLock(async()=>{entered.resolve();await release.promise;});
 await entered.promise;
 await denied(b.registry.withLock(async()=>{}),['SOURCE_BUSY']);
 assert.ok(fs.existsSync(path.join(dir,'readonly-sources/readonly-sources.sqlite')));
 release.resolve();await holding;await b.registry.withLock(async()=>{});a.close();b.close();
});
test('disk adapter denies project-owned storage and corrupt bytes',async t=>{
 const base=path.resolve(__dirname,'../.work');fs.mkdirSync(base,{recursive:true});
 const dir=fs.mkdtempSync(path.join(base,'source-store-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 await denied(H.createDiskStorage(dir,()=>[dir]).registry.withLock(async()=>{}),['SOURCE_UNAVAILABLE']);
 const disk=H.createDiskStorage(dir);
 await disk.registry.withLock(async()=>{});disk.close();
 fs.writeFileSync(path.join(dir,'readonly-sources/readonly-sources.sqlite'),Buffer.from([0xff,0xff]));
 await assert.rejects(disk.registry.withLock(()=>disk.registry.read(100)));
 disk.close();
});

test('disk lock excludes a different process and permits later reacquisition',async t=>{
 const base=path.resolve(__dirname,'../.work');fs.mkdirSync(base,{recursive:true});
 const dir=fs.mkdtempSync(path.join(base,'source-process-lock-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const disk=H.createDiskStorage(dir),entered=deferred(),release=deferred();
 const held=disk.registry.withLock(async()=>{entered.resolve();await release.promise;});
 await entered.promise;
 const {spawn}=require('node:child_process');
 const script="const H=require(process.argv[1]);H.createDiskStorage(process.argv[2]).registry.withLock(async()=>{}).then(()=>process.exit(2),e=>{process.stdout.write(e.code);process.exit(e.code==='SOURCE_BUSY'?0:3);});";
 const child=spawn(process.execPath,['-e',script,path.resolve(__dirname,'../lib/readonly-source-host.cjs'),dir],
  {shell:false,windowsHide:true,env:{SystemRoot:process.env.SystemRoot||'',WINDIR:process.env.WINDIR||'',ELECTRON_RUN_AS_NODE:'1'},stdio:['ignore','pipe','pipe']});
 let stdout='',stderr='';child.stdout.on('data',b=>stdout+=b);child.stderr.on('data',b=>stderr+=b);
 try {
  const exit=await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
  assert.equal(exit,0,stderr);assert.equal(stdout,'SOURCE_BUSY');
  // Node may emit its standard node:sqlite ExperimentalWarning; exit/error output remains asserted.
  assert.ok(!/(?:^|\n)(?:Error|TypeError|SyntaxError):/.test(stderr),stderr);
 }finally{release.resolve();await held;}
 await disk.registry.withLock(async()=>{});disk.close();
});
test('storage directory junction/symlink is refused before opening registry',async t=>{
 const base=path.resolve(__dirname,'../.work');fs.mkdirSync(base,{recursive:true});
 const dir=fs.mkdtempSync(path.join(base,'source-link-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const target=path.join(dir,'target');fs.mkdirSync(target);
 fs.symlinkSync(target,path.join(dir,'readonly-sources'),process.platform==='win32'?'junction':'dir');
 await denied(H.createDiskStorage(dir).registry.withLock(async()=>{}),['SOURCE_UNAVAILABLE']);
});
test('audit adapter enforces rotation and sanitizes failures',async()=>{
 const sizes=[P.LIMITS.auditFileBytes,12,8,4];let rotated=false,line=null;
 const audit=P.createAudit({storage:{withLock:async f=>f(),readSizes:()=>sizes,
  rotate:n=>{assert.equal(n,4);rotated=true;},append:text=>{line=text;}}});
 await audit.record({requestId:randomUUID(),event:'list',phase:'error',at:new Date().toISOString(),code:'ACCESS_DENIED'});
 assert.equal(rotated,true);assert.equal(JSON.parse(line).code,'ACCESS_DENIED');
 await assert.rejects(audit.record({requestId:randomUUID(),event:'list',phase:'error',
  at:new Date().toISOString(),code:'ACCESS_DENIED',content:'SECRET'}),{code:'AUDIT_UNAVAILABLE'});
});
test('quota stop invalidates source access and quota recovery requires manual resume',async t=>{
 const f=fixture(t),g=await f.configure();
 const engine=fs.readFileSync(path.resolve(__dirname,'../engine.cjs'),'utf8');
 const start=engine.indexOf('const stopJobs=new Map();'),end=engine.indexOf('function reviewRelayIdentity(',start);
 assert.ok(start>=0&&end>start);
 let low=true,paused,suspended,saved;
 const project={enabled:true},noop=()=>{};
 Object.assign(f.agent,{busy:true,turnId:randomUUID(),client:{call:async()=>{}}});
 const deps={cancelLocal:noop,settings:{limitEnabled:true},lowQuota:()=>low,readonlySourceHost:f.host,
   agents:new Map([[f.key,f.agent]]),sessionInfo:()=>f.state,
   orchestration:{state:()=>project,holdForQuota:require('../lib/orchestrator.cjs').Orchestrator.prototype.holdForQuota,projects:new Map([[f.state.root,project]]),job:()=>({plan:{exclusive:[]}}),save:key=>{saved=key;}},
   pipeline:{suspend:key=>{suspended=key;}},store:()=>({checkpoint:noop}),
   persistFragments:noop,recoverFragments:noop,record:noop,updateActivity:noop,send:noop,
   runtime:(_store,state)=>{paused=state;}};
 const enforce=require('node:vm').compileFunction(engine.slice(start,end)+'\nreturn enforceLimits;',
   Object.keys(deps))(...Object.values(deps));
 await enforce();
 assert.equal(saved,f.state.root);assert.equal(suspended,f.state.root);
 assert.equal(paused.status,'paused');assert.equal(paused.reason,'quota');
 assert.equal(f.agent.stopRequested,true);assert.equal(project.enabled,false);
 low=false;await enforce();
 assert.equal(project.enabled,false);assert.equal(f.agent.stopRequested,true);
 await denied(f.request('source_read',{sourceId:g.sourceId,path:EXACT_PATHS[0]}));
});
test('stop observed during helper execution aborts without early lease release',async t=>{
 const f=fixture(t),g=await f.configure(),started=deferred(),aborted=deferred(),settled=deferred();
 f.reader(async(_r,_p,{signal})=>{
  signal.addEventListener('abort',()=>aborted.resolve(),{once:true});started.resolve();await settled.promise;
  throw Object.assign(Error('SOURCE_REVOKED'),{code:'SOURCE_REVOKED'});
 });
 const outcome=denied(f.request('source_read',{sourceId:g.sourceId,path:EXACT_PATHS[0]}),['SOURCE_REVOKED']);
 await started.promise;f.state.stopRequested=true;await aborted.promise;
 assert.equal(f.host.usage().reads,1);settled.resolve();await outcome;assert.equal(f.host.usage().reads,0);
});
test('request cancellation aborts only its helper; no bytes delivered',async t=>{
 const f=fixture(t),g=await f.configure(),entered=deferred(),controller=new AbortController();
 f.reader(async(_r,_p,{signal})=>new Promise((resolve,reject)=>{
  entered.resolve();signal.addEventListener('abort',()=>reject(Object.assign(Error('SOURCE_REVOKED'),{code:'SOURCE_REVOKED'})),{once:true});
 }));
 const outcome=denied(f.request('source_read',{sourceId:g.sourceId,path:EXACT_PATHS[0]},{signal:controller.signal}),['SOURCE_REVOKED']);
 await entered.promise;controller.abort();await outcome;
 assert.equal((await f.request('source_list')).sources.length,1);
});
test('host deadline aborts helper and reports READ_TIMEOUT after settlement',async t=>{
 const f=fixture(t),g=await f.configure();let aborted=false;
 f.reader(async(_r,_p,{signal})=>new Promise((resolve,reject)=>{
  signal.addEventListener('abort',()=>{aborted=true;reject(Object.assign(Error('SOURCE_REVOKED'),{code:'SOURCE_REVOKED'}));},{once:true});
 }));
 await denied(f.request('source_read',{sourceId:g.sourceId,path:EXACT_PATHS[0]}),['READ_TIMEOUT']);
 assert.equal(aborted,true);assert.equal(f.host.usage().reads,0);
});

test('real SQLite FULL/DELETE configure, close/reopen, revoke and audit-failure persistence',async t=>{
 const base=path.resolve(__dirname,'../.work');fs.mkdirSync(base,{recursive:true});
 const dir=fs.mkdtempSync(path.join(base,'source-durability-'));
 const disks=[];t.after(()=>{for(const d of disks)d.close();fs.rmSync(dir,{recursive:true,force:true});});
 const disk=H.createDiskStorage(dir);disks.push(disk);
 const f=fixture(t,{storage:disk.registry,auditStorage:disk.audit});
 const g=await f.configure();
 const result=await f.request('source_read',{sourceId:g.sourceId,path:EXACT_PATHS[0]});
 disk.close();
 const other=H.createDiskStorage(dir);disks.push(other);
 let saved=await other.registry.withLock(()=>other.registry.read(P.LIMITS.registryBytes));
 assert.equal(P.validateRegistry(JSON.parse(saved)).sources[0].enabled,true);
 const {DatabaseSync}=require('node:sqlite');
 const inspect=new DatabaseSync(path.join(dir,'readonly-sources/readonly-sources.sqlite'));
 const rows=inspect.prepare('SELECT slot,payload FROM audit_segments ORDER BY slot').all();
 const rawAudit=rows.map(r=>r.payload).join('');
 assert.ok(rawAudit.includes(result.sha256));assert.ok(!rawAudit.includes(result.content));
 assert.equal(inspect.prepare('PRAGMA journal_mode').get().journal_mode,'delete');
 inspect.close();
 // Existing runtime binding remains, but the connection truly closes/reopens.
 // The next read reopens its adapter; persisted registry has no tokens.
 await f.request('source_read',{sourceId:g.sourceId,path:EXACT_PATHS[0]});
 const failingAudit={...disk.audit,append:()=>{throw Error('fixture audit failure');}};
 const r=P.createRegistry({storage:disk.registry,audit:P.createAudit({storage:failingAudit}),
  authorizeAdmin:()=>true,authorizeConfigure:()=>true,verifyBase:async()=>{}});
 await assert.rejects(r.revoke({sourceId:g.sourceId,expectedRevision:1},{}),{code:'AUDIT_UNAVAILABLE'});
 disk.close();other.close();
 const reopened=H.createDiskStorage(dir);disks.push(reopened);
 saved=await reopened.registry.withLock(()=>reopened.registry.read(P.LIMITS.registryBytes));
 const record=P.validateRegistry(JSON.parse(saved)).sources[0];
 assert.equal(record.enabled,false);assert.equal(record.revision,2);
 assert.ok(!saved.includes(f.token()));assert.ok(!rawAudit.includes(f.adminToken));
});

test('names precede grant, then configure/read/revoke in the SAME session and attempt',async t=>{
 const f=fixture(t),token=f.token(),attempt=f.state.attemptId;
 const catalog=()=>f.request('source_list',{}, {envelope:{catalog:true}});
 const first=await catalog();
 assert.deepEqual(first,{methods:['source_list','source_read']});
 assert.ok(!JSON.stringify(first).includes('sourceId'));
 await denied(f.request('source_list'));
 await denied(f.request('source_read',{sourceId:randomUUID(),path:EXACT_PATHS[0]}));
 const g=await f.configure();
 assert.equal(f.token(),token);assert.equal(f.state.attemptId,attempt);
 // Model a cached catalog: no second discovery or reattach before the call.
 assert.ok(first.methods.includes('source_read'));
 assert.equal((await f.request('source_read',{sourceId:g.sourceId,path:EXACT_PATHS[0]})).revision,1);
 await f.request('source_revoke',{sourceId:g.sourceId,expectedRevision:1});
 await denied(f.request('source_list'),['SOURCE_REVOKED']);
 await denied(f.request('source_read',{sourceId:g.sourceId,path:EXACT_PATHS[0]}),['SOURCE_REVOKED']);
 assert.deepEqual(await catalog(),first); // retained names convey no authority
 for(const change of [{role:'supervisor'},{role:'reviewer:code'},{authority:'documentary'},{followUp:true},{attemptId:randomUUID()}]){
  const saved={...f.state};Object.assign(f.state,change);await denied(catalog());Object.assign(f.state,saved);
 }
 await denied(f.request('source_list',{}, {envelope:{catalog:true,session:f.adminKey}}));
});
test('base digest is exact; altered synthetic base or digest refuses without plaintext error',()=>{
 const base='C:/fixture/source',wrong='C:/fixture/other';
 const doc=text=>({text,hash:sha(text)}),spec=doc('spec'),plan=doc('plan'),mapping=doc('mapping'),appendix=doc('appendix');
 const projectId=randomUUID(),workId=randomUUID(),recipientProjectId=randomUUID(),combined=sha('spec.md\0specplan.md\0plan');
 const contract={projectId,workId,recipientProjectId,basePathSha256:sha(base),specHash:spec.hash,planHash:plan.hash,
  mappingHash:mapping.hash,appendixHash:appendix.hash,combinedHash:combined};
 const config={recipientProjectId,basePath:base,paths:[...EXACT_PATHS],approval:{projectId,workId,specHash:spec.hash,planHash:plan.hash}};
 const evidence={projectId,work:{id:workId,status:'active',kind:'code',approvedHash:combined},spec,plan,mapping,appendix,
  decisions:[{workId,kind:'plan',status:'answered',response:{action:'approve'},specHash:combined,answerDelivery:{status:'sent'}}]};
 assert.equal(H.verifyApprovalEvidence(config,evidence,contract),true);
 assert.throws(()=>H.verifyApprovalEvidence({...config,basePath:wrong},evidence,contract),e=>e.code==='ACCESS_DENIED'&&!e.message.includes(wrong));
 assert.throws(()=>H.verifyApprovalEvidence(config,evidence,{...contract,basePathSha256:sha(base+'\n')}),{code:'ACCESS_DENIED'});
 for(const value of [base+'\n','\ufeff'+base,base+'/../other',base+' '])
  assert.throws(()=>H.verifyApprovalEvidence({...config,basePath:value},evidence,contract));
 // Production wrapper defaults are immutable; obsolete hashes never match.
 assert.throws(()=>H.verifyApproval(config,evidence),{code:'ACCESS_DENIED'});
 assert.throws(()=>H.verifyApproval(config,evidence,contract),{code:'ACCESS_DENIED'});
});
test('SQLite legacy files require explicit migration; no import or replacement',async t=>{
 const base=path.resolve(__dirname,'../.work');fs.mkdirSync(base,{recursive:true});
 const dir=fs.mkdtempSync(path.join(base,'source-legacy-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 fs.mkdirSync(path.join(dir,'readonly-sources'));
 const legacy=path.join(dir,'readonly-sources/Registry.json'),content='{"schema":1,"sources":[]}';
 fs.writeFileSync(legacy,content);
 const d=H.createDiskStorage(dir);
 await assert.rejects(d.registry.withLock(async()=>{}),e=>e.reason==='LEGACY_STORAGE_REQUIRES_MIGRATION');
 const f=fixture(t,{storage:d.registry,auditStorage:d.audit});
 await assert.rejects(f.configure(),{code:'SOURCE_UNAVAILABLE',reason:'LEGACY_STORAGE_REQUIRES_MIGRATION'});
 await assert.rejects(f.request('source_list'),e=>!e.reason);
 assert.equal(fs.readFileSync(legacy,'utf8'),content);
 assert.equal(fs.existsSync(path.join(dir,'readonly-sources/readonly-sources.sqlite')),false);d.close();
 const other=fs.mkdtempSync(path.join(base,'source-legacy-audit-'));
 t.after(()=>fs.rmSync(other,{recursive:true,force:true}));
 fs.mkdirSync(path.join(other,'readonly-sources'));
 const auditPath=path.join(other,'readonly-sources/Audit.JSONL.1');
 fs.writeFileSync(auditPath,'private fixture');
 const adapter=H.createDiskStorage(other);
 try{
  const admin=fixture(t,{storage:adapter.registry,auditStorage:adapter.audit});
  await assert.rejects(admin.configure(),e=>e.reason==='LEGACY_STORAGE_REQUIRES_MIGRATION'&&
   e.message==='SOURCE_UNAVAILABLE'&&!JSON.stringify(e).includes(other));
  assert.equal(fs.readFileSync(auditPath,'utf8'),'private fixture');
 }finally{adapter.close();}
});
test('SQLite bounded segments, storage CAS and real commit failure refuse safely',async t=>{
 const base=path.resolve(__dirname,'../.work');fs.mkdirSync(base,{recursive:true});
 const dir=fs.mkdtempSync(path.join(base,'source-bounds-')),d=H.createDiskStorage(dir);
 t.after(()=>{d.close();fs.rmSync(dir,{recursive:true,force:true});});
 const audit=P.createAudit({storage:d.audit});
 const {DatabaseSync}=require('node:sqlite');
 await d.registry.withLock(()=>d.registry.read(P.LIMITS.registryBytes));
 const file=path.join(dir,'readonly-sources/readonly-sources.sqlite');
 const raw=new DatabaseSync(file);
 // Pre-fill synthetic segments, then use the real adapter's rotation/append.
 const full='x'.repeat(P.LIMITS.auditFileBytes-1)+'\n';
 raw.prepare('INSERT INTO audit_segments(slot,payload) VALUES(?,?)').run(0,full);
 for(let slot=1;slot<4;slot++)raw.prepare('INSERT INTO audit_segments(slot,payload) VALUES(?,?)').run(slot,'old\n');
 raw.close();
 await audit.record({requestId:randomUUID(),event:'list',phase:'error',at:new Date().toISOString(),code:'ACCESS_DENIED'});
 const sizes=await d.audit.withLock(()=>d.audit.readSizes());
 assert.equal(sizes.length,4);assert.ok(sizes.every(n=>n<=P.LIMITS.auditFileBytes));assert.equal(sizes[1],P.LIMITS.auditFileBytes);
 await assert.rejects(d.registry.withLock(async()=>{
  const text=await d.registry.read(P.LIMITS.registryBytes);
  const external=new DatabaseSync(file);external.prepare('UPDATE registry SET version=version+1 WHERE id=1').run();external.close();
  await d.registry.writeAtomic(text);
 }),{code:'REVISION_CHANGED'});
 // A deferred FK violation surfaces at COMMIT, not just at an UPDATE statement.
 // Test-only DB mutation in this isolated fixture; never a production bypass.
 const inject=new DatabaseSync(file);
 inject.exec("CREATE TABLE fixture_parent(id INTEGER PRIMARY KEY); CREATE TABLE fixture_child(id INTEGER REFERENCES fixture_parent(id) DEFERRABLE INITIALLY DEFERRED); CREATE TRIGGER fixture_fail AFTER UPDATE ON registry BEGIN INSERT INTO fixture_child VALUES(123); END;");
 inject.close();
 await assert.rejects(d.registry.withLock(async()=>{const text=await d.registry.read(P.LIMITS.registryBytes);await d.registry.writeAtomic(text);}));
 d.close();
 const check=new DatabaseSync(file);assert.equal(check.prepare('SELECT count(*) AS n FROM fixture_child').get().n,0);
 assert.equal(check.prepare('PRAGMA page_count').get().page_count<=8192,true);
 check.exec('DROP TRIGGER fixture_fail; DROP TABLE fixture_child; DROP TABLE fixture_parent;');
 check.close();
 const recovered=H.createDiskStorage(dir);
 try{await recovered.registry.withLock(()=>recovered.registry.read(P.LIMITS.registryBytes));}
 finally{recovered.close();}
});

test('unrelated coordinator completion leaves list and read intact',async t=>{
 for(const op of ['list','read']){
  const f=fixture(t),g=await f.configure();
  let hit=false;
  f.disk.controls.onAppend=event=>{
   if(event.phase==='success'&&event.event===op){hit=true;f.host.invalidate(f.admin);}
  };
  if(op==='list')assert.equal((await f.request('source_list')).sources[0].sourceId,g.sourceId);
  else assert.ok((await f.request('source_read',{sourceId:g.sourceId,path:EXACT_PATHS[0]})).byteLength);
  assert.equal(hit,true);
 }
});
test('SQLite crash releases registry and audit ownership',async t=>{
 const base=path.resolve(__dirname,'../.work');fs.mkdirSync(base,{recursive:true});
 const dir=fs.mkdtempSync(path.join(base,'source-crash-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const script="const d=require(process.argv[1]).createDiskStorage(process.argv[2]);d.registry.withLock(()=>d.audit.withLock(()=>process.exit(73)));";
 const child=require('node:child_process').spawnSync(process.execPath,['-e',script,require.resolve('../lib/readonly-source-host.cjs'),dir],
  {shell:false,windowsHide:true,encoding:'utf8',timeout:10000,env:{SystemRoot:process.env.SystemRoot||'',WINDIR:process.env.WINDIR||'',ELECTRON_RUN_AS_NODE:'1'}});
 assert.equal(child.status,73,child.stderr);
 const d=H.createDiskStorage(dir);
 try{
  await d.registry.withLock(()=>d.registry.read(P.LIMITS.registryBytes));
  await d.audit.withLock(()=>d.audit.readSizes());
 }finally{d.close();}
});
test('case variants of writable roots cannot overlap host storage',async t=>{
 const base=path.resolve(__dirname,'../.work');fs.mkdirSync(base,{recursive:true});
 const dir=fs.mkdtempSync(path.join(base,'source-case-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 for(const root of [dir.toUpperCase(),path.join(dir,'ReadOnly-Sources','child')]){
  const d=H.createDiskStorage(dir,()=>[root]);
  try{await denied(d.registry.withLock(async()=>{}),['SOURCE_UNAVAILABLE']);}finally{d.close();}
 }
});
