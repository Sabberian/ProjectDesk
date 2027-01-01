const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.resolve(__dirname,'../engine.cjs'),'utf8').replaceAll('\r\n','\n');
function section(start,end){const a=source.indexOf(start),b=source.indexOf(end,a+start.length);assert.ok(a>=0&&b>a);return source.slice(a,b);}
test('real global import reads native catalog, imports and saves it without worker-only variables',async()=>{
 const calls=[],skill={name:'fixture'},native={fixture:{enabled:false}};
 class Codex{async connect(){calls.push('connect');}async call(method){calls.push(method);return method==='skills/list'?{data:[{skills:[skill]}]}:{config:{mcp_servers:native}};}close(){calls.push('close');}}
 const context=vm.createContext({Codex,resetGlobalAgents:()=>calls.push('reset'),binary:()=>'',dataHome:'fixture',globals:{import:(skills,servers)=>{assert.deepEqual(Array.from(skills),[skill]);assert.equal(servers,native);calls.push('import');return {skills:1};},config:()=>({}),save:config=>{assert.equal(config.importResult.skills,1);calls.push('save');}}});
 vm.runInContext(section('async function importGlobals(','\nfunction resetAgent'),context);await context.importGlobals();assert.deepEqual(calls,['reset','connect','skills/list','config/read','reset','import','save','close']);
});
function harness(agent){
 const calls=[],handlers=new Map(),decision={id:'native-old',kind:'question',native:true,status:'open',session:'fixture::worker:old',workerId:'old',token:'old',questions:[{id:'choice',question:'Continue?'}]},agents=new Map(agent?[[decision.session,agent]]:[]),state={decisions:[decision]};
 const context=vm.createContext({require:require('node:module').createRequire(require.resolve('../engine.cjs')),agents,handle:(name,fn)=>handlers.set(name,fn),assertProjectOpen:()=>{},consent:require('../lib/agent-consent.cjs'),pipeline:{state:()=>state,save:()=>calls.push('save'),answer:()=>calls.push('answer'),enqueue:()=>calls.push('enqueue')},orchestration:{reply:()=>calls.push('reply'),state:()=>({jobs:[]})},store:()=>({list:()=>[],chatPage:()=>({entries:[]})}),isCoordinator:()=>false,message:()=>calls.push('message'),send:()=>{},questionScope:()=>({}),sessionKey:(_root,id)=>'fixture::worker:'+id});
 vm.runInContext(section('function nativeDecisionAgent(','\nfunction legacyAnswer'),context);vm.runInContext(section('async function deliverDecision(','\nfunction pipelineSnapshot'),context);vm.runInContext(section("handle('decisionAnswer'","\nhandle('specInit'"),context);return {context,calls,decision,handlers};
}
for(const [name,agent]of [['missing',null],['idle',{busy:false,question:{id:1},questionToken:'old'}],['changed token',{busy:true,question:{id:1},questionToken:'new'}],['stopping',{busy:true,stopRequested:true,question:{id:1},questionToken:'old'}]])test('stale native '+name+' never falls through to worker delivery',async()=>{
 const h=harness(agent);await assert.rejects(h.context.deliverDecision('fixture',h.decision,{answers:{choice:'Continue'}}),/устарел/);assert.deepEqual(h.calls,[]);assert.throws(()=>h.handlers.get('decisionAnswer')('fixture',h.decision.id,{answers:{choice:'Continue'}}),/устарел/);assert.equal(h.decision.status,'expired');assert.deepEqual(h.calls,['save']);
});
test('refresh expires a lost native question without replying or replaying it',()=>{const h=harness();h.context.captureDecisions('fixture');assert.equal(h.decision.status,'expired');assert.deepEqual(h.calls,['save']);});
test('live native answer uses exact request transport, never ordinary worker reply',async()=>{const wire=[],agent={busy:true,questionToken:'old',question:{id:17},client:{respond:(...args)=>wire.push(args)}},h=harness(agent);await h.context.deliverDecision('fixture',h.decision,{answers:{choice:'Continue'}});assert.equal(wire.length,1);assert.equal(wire[0][0],17);assert.deepEqual(JSON.parse(JSON.stringify(wire[0][1])),{answers:{choice:{answers:['Continue']}}});assert.equal(agent.question,null);assert.deepEqual(h.calls,['message','enqueue']);});
for(const status of ['completed','failed','interrupted','inProgress','unknown'])test('recovery handles confirmed '+status+' without replay or duplicate completion',async()=>{
 const calls=[],a={busy:true,threadId:'thread',turnId:'turn',client:{receive:event=>{calls.push(event);a.busy=false;}}},agents=new Map([['fixture',a]]),context=vm.createContext({agents,sessionInfo:()=>({root:'fixture'}),recovery:{inspect:async()=>({threadId:'thread',lastTurn:{id:'turn',status}})}});
 vm.runInContext(section('async function inspectActive(','\nfunction workspaceAction'),context);await context.inspectActive();await context.inspectActive();const terminal=['completed','failed','interrupted'].includes(status);assert.equal(calls.length,terminal?1:0);assert.equal(a.busy,!terminal);if(terminal)assert.equal(calls[0].params.turn.status,status);
});
test('late recovery result cannot settle a replaced session or a newer turn',async()=>{
 for(const replace of [a=>{a.turnId='new-turn';},(a,agents)=>agents.set('fixture',{...a}),a=>{a.threadId='new-thread';}]){
  const calls=[],a={busy:true,threadId:'thread',turnId:'turn',client:{receive:event=>calls.push(event)}},agents=new Map([['fixture',a]]),context=vm.createContext({agents,sessionInfo:()=>({root:'fixture'}),recovery:{inspect:async()=>{replace(a,agents);return {threadId:'thread',lastTurn:{id:'turn',status:'failed'}};}}});
  vm.runInContext(section('async function inspectActive(','\nfunction workspaceAction'),context);await context.inspectActive();assert.equal(calls.length,0);
 }
});

function deliveryFixture(){
 const crypto=require('node:crypto'),bytes=Buffer.from('published'),file='files/a.txt',root='fixture';
 const hash=crypto.createHash('sha256').update(bytes).digest('hex');
 const blob=crypto.createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');
 const task={id:'dependency',workId:'source',status:'done',execution:{writePaths:[file]}};
 const job={id:'job',workId:'source',taskId:task.id,status:'done',workspacePath:'worker',workspaceBase:'d'.repeat(40),
  workspaceScope:{token:'scope'},workspaceWritePaths:[file]};
 const proposal={workerId:job.id,workId:'source',status:'staged',paths:[file],scopeToken:'scope',commit:'a'.repeat(40)};
 const goal={workId:'source',path:'stage',paths:[file],baseline:[{path:file,hash}],status:'integrated',integratedCommit:'b'.repeat(40)};
 const wait={taskId:task.id,condition:'Receive delivery',version:proposal.commit};
 const work={id:'consumer',status:'active',kind:'general',phase:'tasks'};
 const host={root,resolve:p=>'host/'+p,task:()=>task};
 const reviews={assertAccepted(){},state:()=>({acceptances:[{workId:'source',reviewIds:['review'],hash}]}),scope:()=>['files'],plan:()=>({})};
 const workspaces={state:()=>({goals:[goal],proposals:[proposal]}),assertIntegrated(){},goalStore:()=>({resolve:p=>'stage/'+p}),
  integrate:()=>({integrated:true,commit:goal.integratedCommit})};
 const git=(_cwd,args)=>args.includes('--name-only')?file+'\0':args[0]==='ls-tree'?'100644 blob '+blob+'\t'+file+'\0':'';
 const handlers={},disk={atomic(_path,state){disk.saved=JSON.stringify(state);}};
 const context=vm.createContext({handlers,handle:(name,fn)=>{handlers[name]=fn;},disk,
  agents:new Map(),chatPreparing:new Set(),supervisorDispatch:new Set(),builds:{active:new Map()},
  isCoordinator:()=>false,settings:{limitEnabled:true},lowQuota:()=>true,json:()=>({jobs:[job]}),store:()=>host,reviews,workspaces,orchestration:{state(key){return this.projects.get(key)||{jobs:[job]};},snapshot:()=>({jobs:[job]}),projects:new Map([[root,{enabled:true,jobs:[job]}]]),holdForQuota:require('../lib/orchestrator.cjs').Orchestrator.prototype.holdForQuota,save(){}},
  fs:{readFileSync:()=>bytes},require:id=>id==='./lib/codebase-git.cjs'?{git}:require(id),
  sessionInfo:()=>({root}),assertProjectOpen(){},backups:{assertWritable(){}}});
 vm.runInContext(section('function acceptedTaskResult(','function waitForReviewScope(')+
  section('async function enforceLimits(','function reviewRelayIdentity(')+
  section('function reviewedTransferPreview(', 'function codebaseIdle(')+section('function pipelineAction(',"\nhandle('p2Host'"),context);
 const code=fs.readFileSync(path.resolve(__dirname,'../lib/pipeline.cjs'),'utf8');
 const mod={exports:{}};
 vm.runInNewContext(code,{Buffer,module:mod,require:id=>id==='./store.cjs'?{atomic:(...args)=>disk.atomic(...args),json:()=>JSON.parse(disk.saved)}:
  id==='./event-receipts.cjs'?{has:()=>false,record(){}}:
  id==='./orchestrator.cjs'?{}:require(id)});
 const {Pipeline}=mod.exports;
 const pipeline=context.pipeline=new Pipeline({store:()=>host,changed(){},acceptedResult:context.acceptedTaskResult});
 pipeline.projects.set(root,{version:1,works:[work],decisions:[],inbox:[],processed:[],suspended:true});
 const update=resultWait=>context.pipelineAction(host,{action:'workUpdate',args:{workId:work.id,resultWait}});
 const integrate=()=>context.integrateAndReconcile(root,'source');
 return {work,task,job,proposal,goal,reviews,workspaces,context,wait,update,integrate};
}

test('work_update binds only host-verified delivery and integration is idempotent',()=>{
 const {work,wait,update,integrate,context}=deliveryFixture();
 update({...wait,accepted:true,evidenceId:'client'});
 assert.equal(work.resultWaits[0].evidenceId,undefined);
 integrate();integrate();
 assert.equal(work.resultWaits.length,0);
 assert.equal(work.resultHistory.length,1);
 assert.match(work.resultHistory[0].evidenceId,/^[a-f0-9]{64}$/);
 assert.equal(context.pipeline.state('fixture').suspended,true);
});
for(const [name,change] of [
 ['conflict',f=>{f.goal.status='conflict';}],
 ['partial transfer',f=>{f.goal.excludedTransfers=['files/b.txt'];}],
 ['outside review',f=>{f.reviews.scope=()=>['files/other'];}],
 ['stale publication scope',f=>{f.job.workspaceScope.token='other';}],
 ['changed assignment',f=>{f.job.workspaceWritePaths=['files/b.txt'];}],
 ['unreported delta',f=>{const runner=f.context.require;f.context.require=id=>id==='./lib/codebase-git.cjs'?
  {git:(cwd,args)=>args.includes('--name-only')?'files/a.txt\0files/b.txt\0':runner(id).git(cwd,args)}:runner(id);}],
 ['foreign task',f=>{f.job.taskId='foreign';}],
 ['unaccepted review',f=>{f.reviews.state=()=>({acceptances:[]});}],
 ['untransferred file',f=>{const read=f.context.fs.readFileSync;f.context.fs.readFileSync=p=>p.startsWith('host/')?Buffer.from('different'):read(p);}],
 ['wrong worker',f=>{f.proposal.workerId='unknown';}],
 ['different version',f=>{f.wait.version='c'.repeat(40);}],
 ['rejected evidence',f=>{f.reviews.assertAccepted=()=>{throw Error('stale');};}],
 ['pending integration',f=>{f.workspaces.assertIntegrated=()=>{throw Error('pending');};}],
 ['tampered bytes',f=>{f.context.fs.readFileSync=()=>Buffer.from('different');}],
 ['superseded commit',f=>{f.context.require=key=>key==='node:crypto'?require(key):{git(){throw Error('missing ancestor');}};}]
])test('result wait survives '+name,()=>{
 const f=deliveryFixture();change(f);f.update(f.wait);f.integrate();
 assert.equal(f.work.resultWaits.length,1);
 assert.equal(f.work.resultHistory,undefined);
});

test('accepted reassignment releases the wait after an unsuccessful attempt without a proposal',()=>{
 const f=deliveryFixture();
 const failed={...f.job,id:'previous',status:'failed',workspacePath:null};
 f.context.json=()=>({jobs:[failed,f.job]});
 f.update(f.wait);f.integrate();
 assert.equal(f.work.resultWaits.length,0);
});
for(const [name,change] of [
 ['a newer failed assignment in a different work after return',f=>{f.context.json=()=>({jobs:[f.job,{...f.job,id:'newer',workId:'other',status:'failed'}]});}],
 ['a competing publication on a different work',f=>{
   f.context.json=()=>({jobs:[{...f.job,id:'older',workId:'other',status:'failed'},f.job]});
   f.workspaces.state=()=>({goals:[f.goal],proposals:[{...f.proposal,workId:'other',workerId:'older'},f.proposal]});
 }],
 ['a newer failed assignment',f=>{f.context.json=()=>({jobs:[f.job,{...f.job,id:'newer',status:'failed'}]});}],
 ['cancelled follow-up retaining a previous publication',f=>{
   f.context.json=()=>({jobs:[{...f.job,id:'older',status:'cancelled',followUp:true},f.job]});
   f.workspaces.state=()=>({goals:[f.goal],proposals:[{...f.proposal,workerId:'older',commit:'c'.repeat(40)},f.proposal]});
 }],
 ['an older active assignment',f=>{f.context.json=()=>({jobs:[{...f.job,id:'older',status:'running'},f.job]});}],
 ['an older failed assignment with a proposal',f=>{
   f.context.json=()=>({jobs:[{...f.job,id:'older',status:'failed'},f.job]});
   f.workspaces.state=()=>({goals:[f.goal],proposals:[{...f.proposal,workerId:'older'},f.proposal]});
 }]
])test('result wait survives '+name,()=>{
 const f=deliveryFixture();change(f);f.update(f.wait);f.integrate();
 assert.equal(f.work.resultWaits.length,1);
});

test('MCP work_update exposes an optional replacement key without evidence',()=>{
 const mcp=fs.readFileSync(path.resolve(__dirname,'../mcp.cjs'),'utf8');
 const declaration=mcp.split('\n').find(line=>line.includes("{name:'work_update'")).trim().replace(/,$/,'');
 const schema=properties=>({type:'object',properties,additionalProperties:false});
 const tool=vm.runInNewContext('('+declaration+')',{schema,str:{type:'string'}});
 const wait=tool.inputSchema.properties.resultWait;
 assert.deepEqual(Array.from(wait.required),['taskId','version','condition']);
 assert.equal(wait.additionalProperties,false);
 assert.equal(wait.properties.evidenceId,undefined);
 assert.equal(wait.properties.replaceVersion.type,'string');
 assert.match('a'.repeat(40),new RegExp(wait.properties.version.pattern));
 assert.ok(mcp.includes("case 'work_update':result=await bridge('workUpdate',{args:a})"));
});

test('work_update bridge forwards the wait to the supervisor and rejects a worker',async()=>{
 const f=deliveryFixture();
 const source=fs.readFileSync(path.resolve(__dirname,'../mcp.cjs'),'utf8');
 const branch=source.slice(source.indexOf("case 'work_update':"),source.indexOf("case 'spec_init':"));
 const invoke=()=>vm.runInNewContext("(async()=>{let result;switch('work_update'){"+branch+"}return result;})()",{
  a:{workId:f.work.id,resultWait:f.wait},
  bridge:(action,payload)=>f.context.pipelineAction({root:'fixture'},{action,...payload})
 });
 f.context.sessionInfo=()=>({root:'fixture',workerId:'worker'});
 f.context.orchestration.job=()=>f.job;
 await assert.rejects(invoke(),/супервизор/);
 assert.equal(f.work.resultWaits,undefined);
 f.context.sessionInfo=()=>({root:'fixture'});
 await invoke();
 assert.equal(f.work.resultWaits[0].version,f.proposal.commit);
 f.integrate();
 assert.equal(f.work.resultHistory.length,1);
});

for(const reason of ['manual','quota'])test('review_accept preserves '+reason+' suspension until explicit resume',async()=>{
 const f=deliveryFixture(),p=f.context.pipeline,r='fixture';
 p.resume(r);f.update(f.wait);
 if(reason==='quota'){await f.context.enforceLimits();assert.equal(f.context.orchestration.state(r).enabled,false);assert.ok(f.context.orchestration.state(r).startHold);}else p.suspend(r);
 f.reviews.accept=()=>({accepted:true});
 for(let i=0;i<2;i++){
  f.context.reviewAction({root:r},{op:'accept',args:{workId:'source'}});
  p.afterSupervisor(r,[]);
  assert.equal(p.state(r).suspended,true);
  assert.equal(p.pending(r).length,0);
 }
 assert.equal(f.work.resultHistory.length,1);
 p.resume(r);p.afterSupervisor(r,[]);
 assert.equal(p.pending(r).length,1);
 assert.equal(p.pending(r)[0].kind,'continue');
});

for(const [name,block] of [
 ['idle',null],
 ['busy',c=>c.agents.set('fixture',{busy:true})],
 ['dispatch',(_c,s)=>{s.activeDispatch={id:'old'};}],
 ['decision',(_c,s)=>s.decisions.push({status:'open',workId:'consumer'})],
 ['inbox',(_c,s)=>s.inbox.push({kind:'reports'})],
 ['build',c=>c.builds.active.set('fixture',{job:{id:'build',workId:'consumer'}})],
 ['job',c=>{c.orchestration.snapshot=()=>({jobs:[{workId:'consumer',status:'running'}]});}]
])test('workspaceIntegrate checks continuation once when '+name,()=>{
 const f=deliveryFixture(),c=f.context,r='fixture',s=c.pipeline.state(r);
 c.pipeline.resume(r);f.update(f.wait);block?.(c,s);
 s.works.push({id:'independent',status:'active'});
 for(let i=0;i<2;i++)c.handlers.workspaceIntegrate(r,'source');
 assert.equal(f.work.resultHistory.length,1);
 assert.equal(s.inbox.filter(e=>e.kind==='continue').length,block?0:1);
 assert.equal(s.works[1].continuationAttempts,undefined);
});

test('confirmed selected transfer retries failed receipt persistence without copying again',()=>{
 const f=deliveryFixture(),c=f.context,r='fixture',paths=f.proposal.paths,token='selected';
 c.pipeline.resume(r);f.update(f.wait);
 f.reviews.assertReady=()=>({plan:{}});
 f.reviews.accept=()=>({accepted:true});
 f.workspaces.goal=()=>f.goal;
 f.workspaces.transferPreview=()=>({files:paths.map(path=>({path}))});
 f.workspaces.selectedTransfer=()=>{};
 let copies=0;
 f.workspaces.integrate=()=>{
  copies++;
  f.goal.lastTransfer={token,paths,commit:f.goal.integratedCommit};
  return {integrated:true,commit:f.goal.integratedCommit};
 };
 c.disk.atomic=()=>{throw Error('pipeline write failed');};
 const apply=()=>c.handlers.reviewTransferApply(r,'source',paths,token,'ok');
 assert.throws(apply,/pipeline write failed/);
 assert.equal(f.work.resultWaits.length,1);
 c.disk.atomic=()=>{};
 assert.equal(apply().integrated,true);apply();
 assert.equal(copies,1);
 assert.equal(f.work.resultHistory.length,1);
 assert.equal(c.pipeline.pending(r).length,1);
});

test('workUpdate rejects malformed commits and permits targeted correction',()=>{
 const f=deliveryFixture();
 assert.throws(()=>f.update({...f.wait,version:'bad'}),/версию/);
 assert.equal(f.work.resultWaits,undefined);
 const wrong='f'.repeat(40);
 f.update({...f.wait,version:wrong});
 f.update({...f.wait,replaceVersion:wrong});f.integrate();
 assert.equal(f.work.resultWaits.length,0);
 assert.equal(f.work.resultCorrections[0].version,wrong);
});

const invalidations = [
 ['changed host bytes',f=>{const read=f.context.fs.readFileSync;f.context.fs.readFileSync=p=>p.startsWith('host/')?Buffer.from('changed'):read(p);}],
 ['newer failed assignment',f=>{f.context.json=()=>({jobs:[f.job,{...f.job,id:'newer',status:'failed'}]});}]
];

for(const restart of [false,true])for(const [cause,invalidate] of [['valid',null],...invalidations])
for(const route of invalidate?['apply','supervisor']:['apply'])
test('second write failure / '+cause+' / '+route+' / restart='+restart,()=>{
 const f=deliveryFixture(),c=f.context,r='fixture',paths=f.proposal.paths,token='selected';
 c.pipeline.resume(r);f.update(f.wait);
 f.reviews.assertReady=()=>({plan:{}});
 f.reviews.accept=()=>({accepted:true});
 f.workspaces.goal=()=>f.goal;
 f.workspaces.transferPreview=()=>({files:paths.map(path=>({path}))});
 f.workspaces.selectedTransfer=()=>{};
 let copies=0;
 f.workspaces.integrate=()=>{
  copies++;
  f.goal.lastTransfer={token,paths,commit:f.goal.integratedCommit};
  return {integrated:true,commit:f.goal.integratedCommit};
 };
 const p=c.pipeline,apply=()=>c.handlers.reviewTransferApply(r,'source',paths,token,'ok');
 const write=c.disk.atomic;
 let writes=0;
 c.disk.atomic=(...args)=>{
  if(++writes===2)throw Error('continue write failed');
  write(...args);
 };
 assert.throws(apply,/continue write failed/);
 assert.equal(p.state(r).inbox.length,0);
 const stored=JSON.parse(c.disk.saved);
 assert.equal(stored.inbox.length,0);
 assert.equal(stored.works[0].resultHistory.length,1);
 assert.equal(stored.works[0].pendingResultTaskId,f.task.id);
 c.disk.atomic=write;
 const read=c.fs.readFileSync,jobs=c.json;
 if(invalidate)invalidate(f);
 if(restart){
  p.projects.delete(r);
  apply();
  assert.equal(p.state(r).suspended,true);
  assert.equal(p.state(r).inbox.length,0);
  p.resume(r);
 }
 if(invalidate){
  const retry=route==='apply'?apply:()=>p.afterSupervisor(r,[]);
  retry();retry();
  assert.equal(p.pending(r).length,0);
  const blocked=JSON.parse(c.disk.saved).works[0];
  assert.deepEqual(blocked.resultWaits,[f.wait]);
  assert.equal(blocked.resultHistory.length,1);
  assert.equal(blocked.pendingResultTaskId,undefined);
  p.projects.delete(r);p.resume(r);
  c.fs.readFileSync=read;c.json=jobs;
 }
 apply();apply();
 assert.equal(p.pending(r).length,1);
 assert.equal(p.pending(r)[0].kind,'continue');
 const id=p.pending(r)[0].id;
 p.projects.delete(r);
 p.resume(r);apply();
 assert.equal(p.pending(r).length,1);
 assert.equal(p.pending(r)[0].id,id);
 p.acknowledge(r,p.pending(r));
 p.projects.delete(r);p.resume(r);apply();
 assert.equal(p.pending(r).length,0);
 assert.equal(p.work(r,f.work.id).resultHistory.length,1);
 assert.equal(p.work(r,f.work.id).continuationAttempts,0);
 assert.equal(copies,1);
});

for(const [name,invalidate] of invalidations)test('new historical condition blocks on '+name+' while exact replay stays quiet',()=>{
 const f=deliveryFixture(),p=f.context.pipeline,r='fixture';
 p.resume(r);f.update(f.wait);f.integrate();
 p.acknowledge(r,p.pending(r));
 invalidate(f);
 f.update(f.wait);
 assert.equal(f.work.resultWaits.length,0);
 const next={...f.wait,condition:'Check publication again'};
 f.update(next);f.update(next);
 p.projects.delete(r);p.resume(r);
 p.afterSupervisor(r,[]);
 assert.equal(p.pending(r).length,0);
 const blocked=JSON.parse(f.context.disk.saved).works[0];
 assert.deepEqual(blocked.resultWaits,[next]);
 assert.equal(blocked.resultHistory.length,1);
});

for(const [name,invalidate] of invalidations)test('historical replacement rejects '+name+' and preserves the pending version across restart',()=>{
 const f=deliveryFixture(),p=f.context.pipeline,r='fixture',version='c'.repeat(40);
 p.resume(r);f.update(f.wait);f.integrate();
 assert.equal(p.pending(r).length,1);
 p.acknowledge(r,p.pending(r));
 f.update({...f.wait,version});
 invalidate(f);
 for(const restart of [false,true]){
  if(restart){p.projects.delete(r);p.resume(r);}
  assert.throws(()=>f.update({...f.wait,replaceVersion:version}),/не подтверждена/);
  p.afterSupervisor(r,[]);
  const work=p.work(r,f.work.id);
  assert.equal(work.resultWaits.length,1);
  assert.equal(work.resultWaits[0].version,version);
  assert.equal(work.resultHistory.length,1);
  assert.equal(work.resultCorrections,undefined);
  assert.equal(p.pending(r).length,0);
 }
});

test('closed publication can be verified after live grants are revoked without granting them again',()=>{
 const {job,task,context,goal,proposal}=deliveryFixture();
 const root='project',source={id:task.workId,status:'done',kind:'code'};
 context.pipeline.work=()=>source;
 const host=context.store(root);host.project=()=>({id:'project'});
 const binding={projectId:'project',workerId:job.id,taskId:task.id,workId:task.workId,taskRevision:2,
  workspaceBase:job.workspaceBase,workspacePath:job.workspacePath,goalPath:goal.path,goalPaths:[...goal.paths],
  resolutionId:null,authority:'implementation',approvalHash:null,workflowMode:'standard',writePaths:[...task.execution.writePaths]};
 proposal.publishedScope=binding;proposal.taskRevision=2;
 proposal.scopeToken=require('node:crypto').createHash('sha256').update(JSON.stringify(binding)).digest('hex');
 job.workspaceScope=null;job.workspaceWritePaths=[];
 const read=()=>context.acceptedTaskResult(root,task);
 assert.equal(read()?.version,proposal.commit);
 assert.deepEqual(job.workspaceWritePaths,[]);assert.equal(job.workspaceScope,null);
 task.execution.writePaths.push('files/extra');assert.equal(read(),null);task.execution.writePaths.pop();
 source.status='superseded';assert.equal(read(),null);source.status='done';
 binding.taskRevision=3;assert.equal(read(),null);
});

for(const valid of [true,false])test('repeated integration checks pending proof without legacy task marker '+valid,()=>{
 const f=deliveryFixture();f.update(f.wait);f.integrate();
 const state=f.context.pipeline.state(f.context.store().root);
 assert.ok(f.work.pendingResults.length);delete f.work.pendingResultTaskId;
 state.suspended=false;
 if(!valid)f.reviews.assertAccepted=()=>{throw Error('expired');};
 f.integrate();f.integrate();
 assert.equal(state.inbox.filter(e=>e.kind==='continue').length,valid?1:0);
 assert.equal(f.work.resultWaits.length,valid?0:1);
});

test('pending proof without a legacy marker survives repeated failed publications at the stall boundary',()=>{
 const f=deliveryFixture();f.update(f.wait);f.integrate();
 const p=f.context.pipeline,r=f.context.store().root,state=p.state(r);
 assert.ok(f.work.pendingResults.length);delete f.work.pendingResultTaskId;
 state.suspended=false;
 f.work.continuationFingerprint=JSON.stringify([f.work.phase,f.work.approvedHash,[]]);
 f.work.continuationAttempts=3;
 const write=f.context.disk.atomic;
 f.context.disk.atomic=()=>{throw Error('offline');};
 for(let i=0;i<4;i++){
  assert.throws(()=>p.afterSupervisor(r,[]),/offline/);
  assert.equal(state.inbox.length,0);
  assert.equal(state.decisions.length,0);
  assert.ok(f.work.pendingResults.length);
 }
 f.context.disk.atomic=write;
 p.afterSupervisor(r,[]);p.afterSupervisor(r,[]);
 assert.equal(state.inbox.length,1);
 assert.equal(state.decisions.length,0);
 assert.equal(f.work.pendingResults,undefined);
 assert.equal(f.work.continuationAttempts,1);
});

for(const mixed of [true,false])test('failed shared continue only consumes attempts on commit, mixed='+mixed,()=>{
 const f=deliveryFixture();f.update(f.wait);f.integrate();
 const p=f.context.pipeline,r=f.context.store().root,state=p.state(r);
 state.suspended=false;
 const sibling={id:'sibling',status:'active',phase:'implement',title:'sibling',continuationAttempts:3,continuationFingerprint:JSON.stringify(['implement',null,[]])};
 if(mixed)delete f.work.pendingResultTaskId;
 else {delete f.work.pendingResultTaskId;delete f.work.pendingResults;}
 state.works.push(sibling);
 const write=f.context.disk.atomic;
 f.context.disk.atomic=()=>{throw Error('offline');};
 for(let i=0;i<3;i++){
  assert.throws(()=>p.afterSupervisor(r,[]),/offline/);
  assert.equal(state.inbox.length,0);assert.equal(sibling.continuationAttempts,3);
  assert.equal(state.decisions.length,0);
 }
 f.context.disk.atomic=write;
 p.afterSupervisor(r,[]);p.afterSupervisor(r,[]);
 assert.equal(state.inbox.length,1);assert.match(state.inbox[0].text,/sibling/);
 assert.equal(state.decisions.length,0);assert.equal(sibling.continuationAttempts,4);
 assert.equal(JSON.parse(f.context.disk.saved).works.find(x=>x.id==='sibling').continuationAttempts,4);
});

test('follow-up or reassigned task never resurrects an earlier delivery regardless of status',()=>{
 for(const workId of ['source','other'])for(const status of ['done','failed','cancelled','queued','starting','running','paused','waiting'])for(const confirmed of [false,true]){
  const f=deliveryFixture(),newer={...f.job,id:'newer',workId,status,followUp:true,workspacePath:null,cancellation:confirmed?{status:'confirmed'}:undefined};
  f.context.json=()=>({jobs:[f.job,newer]});f.update(f.wait);f.integrate();
  assert.equal(f.work.resultWaits.length,1,JSON.stringify({workId,status,confirmed}));
 }
});

test('failed replacement of a waiting version cannot release the old wait in memory',()=>{
 const f=deliveryFixture(),c=f.context,r=c.store().root,p=c.pipeline;
 f.update(f.wait);f.integrate();p.acknowledge(r,p.pending(r));
 const version='c'.repeat(40);
 f.update({...f.wait,version});
 const before=JSON.stringify(f.work),write=c.disk.atomic;
 c.disk.atomic=()=>{throw Error('offline');};
 assert.throws(()=>f.update({...f.wait,replaceVersion:version}),/offline/);
 c.disk.atomic=write;
 assert.equal(JSON.stringify(f.work),before);
 f.integrate();
 assert.equal(f.work.resultWaits[0].version,version);
 assert.equal(p.pending(r).length,0);
 f.update({...f.wait,replaceVersion:version});
 assert.equal(f.work.resultWaits.length,0);
});

test('two wait conditions survive a replay and restart, release once',()=>{
 const f=deliveryFixture(),c=f.context,r=c.store().root,p=c.pipeline;
 f.update(f.wait);f.update({...f.wait,condition:'Second'});f.update({...f.wait,condition:'  '+f.wait.condition+'  '});
 const conditions=()=>JSON.parse(c.disk.saved).works[0];
 assert.deepEqual(conditions().resultWaits.map(x=>x.condition),[f.wait.condition,'Second']);
 p.projects.delete(r);p.resume(r);
 f.integrate();f.integrate();
 assert.deepEqual(conditions().resultHistory.map(x=>x.condition),[f.wait.condition,'Second']);
 assert.equal(p.pending(r).length,1);
});

for(const busy of ['maintenance','codebase','backup'])test('supervisor waits for '+busy+' without asking or duplicating delivery',async()=>{
 const root='demo',events=[{id:'one',kind:'review_report',text:'done'}];
 const state={suspended:false},locks=new Set([root]),empty=new Set();
 let calls=0;
 const ctx=vm.createContext({maintenance:{busy:busy==='maintenance'?locks:empty},codebases:{pending:busy==='codebase'?locks:empty},backups:{jobs:busy==='backup'?locks:empty},
  updateWindow:null,updateFrozen:false,closingProjects:empty,settings:{projects:[]},agents:new Map(),supervisorDispatch:new Set(),chatPreparing:new Set(),
  pipeline:{state:()=>state,pending:()=>events,request:()=>assert.fail('unexpected question'),save(){},suspend:()=>assert.fail('suspended')},
  chat:async()=>{calls++;return true;},require:()=>({begin(){return state.activeDispatch={status:'prepared'}},finish(){events.length=0;delete state.activeDispatch;}})});
 vm.runInContext(section('async function drainSupervisor(', 'async function reconcileDispatch('),ctx);
 for(let i=0;i<3;i++)assert.equal((await ctx.drainSupervisor(root)).waiting,true);
 assert.equal(state.activeDispatch,undefined);assert.equal(calls,0);
 locks.clear();await ctx.drainSupervisor(root);await ctx.drainSupervisor(root);assert.equal(calls,1);
});
