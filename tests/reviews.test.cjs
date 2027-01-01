const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {Store,atomic}=require('../lib/store.cjs'),{Reviews}=require('../lib/reviews.cjs'),{Orchestrator}=require('../lib/orchestrator.cjs');
function setup(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'desk-review-')),s=new Store(path.join(dir,'project'));s.create('Review');atomic(s.resolve('files/app.js'),'module.exports=(a,b)=>a-b;');const work={id:randomUUID(),kind:'code',title:'App',goal:'Build tested app',status:'active'},jobs=[],decisions=[],events=[];
 const dispatch=(_root,ids,meta={})=>ids.forEach(id=>jobs.push({id:randomUUID(),taskId:id,workId:work.id,status:'running',plan:s.task(id).execution,...meta}));
 const reviews=new Reviews({verifyExecution:(_root,_run,e)=>e.receiptId==='fixture-receipt',store:()=>s,work:(_root,id)=>{assert.equal(id,work.id);return work;},jobs:()=>jobs,dispatch,changed:()=>{},enqueue:(_root,e)=>events.push(e),request:(_root,d)=>{if(!decisions.some(x=>x.id===d.id))decisions.push({...d,status:'open'});},decisions:()=>decisions,assertApproved:()=>{},specHash:()=> 'approved'});
 s.saveTask({title:'Implementation',workId:work.id,status:'done',execution:{writePaths:['files/app.js']}},'agent');t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return {s,work,jobs,decisions,events,reviews,root:s.root};}
const all=['code','integration','ux','requirements','domain'];
function plan(f,roles=all,extra={}){return f.reviews.configure(f.root,{workId:f.work.id,paths:['files/app.js'],criteria:'add(1,2)=3, usable interface and durable integration',roles,reasons:Object.fromEntries(all.map(r=>[r,'В этой проверке не требуется'])),expertise:'JavaScript and browser app',...extra});}
function report(f,run,verdict='pass',findings=[]){let kind=run.role==='integration'?'execution':run.role==='ux'?'html':'inspection',evidencePath=run.evidenceDir+'/evidence.'+(kind==='html'?'html':'txt');atomic(f.s.resolve(evidencePath),kind==='html'?'<html><body>UI inspected at 1000px</body></html>':'Actual execution output');return {reviewId:run.id,verdict,summary:'Independently inspected result and acceptance criteria',checks:[{description:'Acceptance scenario',status:verdict==='pass'?'pass':verdict==='blocked'?'blocked':'fail',evidence:'Actual check and saved artifact'}],evidence:[{kind,path:evidencePath,description:'Saved evidence',...(kind==='execution'?{receiptId:'fixture-receipt',command:'node --test acceptance.test.cjs',exitCode:verdict==='pass'?0:1}:{})}],findings,resolutions:run.previousFindingIds.map(id=>({findingId:id,status:verdict==='pass'?'fixed':'still_open',evidence:'Reproduced the exact case against corrected source'}))};}
function submit(f,run,args=report(f,run)){f.reviews.submit(f.root,run.workerId,args);f.jobs.find(j=>j.id===run.workerId).status='done';}
const finding={severity:'major',title:'Wrong sum',location:'files/app.js:1',reproduction:'add(1,2) returns -1',recommendation:'Return a+b and add regression test'};

test('review native admission rechecks actual mapped files and relay before reviewer turn',t=>{
 const f=setup(t);plan(f,['code','requirements']);f.reviews.launch(f.root,f.work.id);const run=f.reviews.state(f.root).runs[0],relay={identity:'a'.repeat(64),ready:true};
 const admission=f.reviews.admit(f.root,run.workerId,relay);assert.equal(admission.record.status,'observed');assert.ok(run.nativeManifest);assert.equal(run.admission.budget.basis,'planned-cold-start');
 const start='2026-01-01T00:00:00.000Z';admission.collector.start(admission.record,start);admission.collector.finish(admission.record,'completed','2026-01-01T00:25:00.000Z');
 const repeated=f.reviews.admit(f.root,run.workerId,relay);assert.ok(repeated.record.budget.timeoutMs>30*60*1000);assert.equal(repeated.record.budget.sufficient,true);
 assert.throws(()=>f.reviews.admit(f.root,run.workerId,{...relay,ready:false}),/готовность/);assert.equal(run.admission.status,'blocked');
 atomic(f.s.resolve('files/app.js'),'changed while queued');assert.throws(()=>f.reviews.admit(f.root,run.workerId,relay),/изменились/);assert.equal(run.admission.status,'blocked');
});
test('review storage failure blocks admission before hashing or reviewer execution',t=>{
 const f=setup(t);plan(f,['code','requirements']);f.reviews.launch(f.root,f.work.id);const run=f.reviews.state(f.root).runs[0];let hashes=0;
 t.mock.method(f.reviews,'fingerprint',()=>{hashes++;throw Error('Hash must not start');});t.mock.method(require('../lib/disk-space.cjs'),'assertAllocations',rows=>{assert.equal(rows[0].bytes,68*1024**2);throw Error('Review volume unavailable');});
 assert.throws(()=>f.reviews.admit(f.root,run.workerId,{identity:'a'.repeat(64),ready:true}),/volume unavailable/);assert.equal(hashes,0);assert.equal(run.admission.status,'blocked');
});

test('all receipt-backed roles revalidate on accept, including default non-bundled evidence',t=>{
 const f=setup(t);plan(f,['code','requirements']);f.reviews.launch(f.root,f.work.id);
 for(const run of f.reviews.state(f.root).runs){const args=report(f,run);args.evidence[0].kind='execution';args.evidence[0].receiptId='fixture-receipt';submit(f,run,args);assert.equal(run.evidence[0].bundleHash,undefined);}
 assert.equal(f.reviews.accept(f.root,f.work.id,'Current receipts').accepted,true);
 f.reviews.verifyExecution=()=>false;
 assert.throws(()=>f.reviews.accept(f.root,f.work.id,'Changed receipt'),/Квитанция/);
 assert.throws(()=>f.reviews.assertAccepted(f.root,f.work.id),/Квитанция/);
});

test('actual engine evidence callbacks and review index share host build artifacts outside source scope',t=>{
 const f=setup(t),{Workspaces}=require('../lib/workspaces.cjs'),{Builds}=require('../lib/builds.cjs'),R=require('../lib/runner-receipts.cjs'),{cleanRecipe}=require('../lib/tools-config.cjs'),vm=require('node:vm');
 const workspaceBase=f.s.resolve('.history/workspaces/'+f.work.id.replaceAll('-','').slice(0,20)),repo=path.join(workspaceBase,'r'),goal=path.join(workspaceBase,'s');
 fs.mkdirSync(repo,{recursive:true});atomic(path.join(goal,'files/src/check.cjs'),'module.exports=42;');
 const workspaces=new Workspaces({store:()=>f.s,changed:()=>{}});workspaces.save(f.root,{version:1,goals:[{workId:f.work.id,repo,path:goal,paths:['files/src']}],proposals:[]});
 f.reviews.store=(_root,workId)=>workId?workspaces.goalStore(f.root,workId):f.s;
 plan(f,['code','requirements','integration'],{paths:['files/src']});f.reviews.launch(f.root,f.work.id);
 const recipe=cleanRecipe({id:'fixture',name:'Fixture',command:'$node',source:'files/src',output:'out',evidenceClosedInputs:true}),jobId=randomUUID(),artifact='files/builds/'+jobId;
 atomic(path.join(goal,artifact,'result.txt'),'PASS');
 const receipts=new R.RunnerReceipts(path.join(path.dirname(f.root),'private')),builds=new Builds({binary:()=>process.execPath,nodePath:process.execPath,receipts});
 // Signed deterministic fixture: tests storage/verification wiring, not a real command run.
 const receipt=receipts.issue({projectId:f.s.project().id,recipe,source:R.manifest(path.join(goal,'files/src')),environment:R.environment(process.execPath,process.execPath,recipe),jobId,exitCode:0,log:'fixture',artifacts:{path:artifact,manifestHash:R.hash(R.manifest(path.join(goal,artifact)))}});
 atomic(f.s.resolve('.builds/jobs/'+jobId+'.json'),{id:jobId,projectId:receipt.projectId,recipeId:receipt.recipeId,status:'completed',exitCode:0,receiptId:receipt.id,artifacts:artifact,log:'fixture'});
 const engine=fs.readFileSync(path.resolve(__dirname,'../engine.cjs'),'utf8').replaceAll('\r\n','\n'),section=(a,b)=>{const start=engine.indexOf(a),end=engine.indexOf(b,start+a.length);assert.ok(start>=0&&end>start);return engine.slice(start,end);};
 const context=vm.createContext({require:require('node:module').createRequire(path.resolve(__dirname,'../engine.cjs')),store:()=>f.s,workspaces,builds,toolsConfig:()=>({recipes:[recipe]}),trusted:()=>true,reviews:f.reviews});
 vm.runInContext(section('function reviewExecutionStore(','\nfunction startBuild('),context);
 vm.runInContext('callback='+section('    executionEvidence:','\n    verifyExecution:').trim().slice('executionEvidence:'.length).replace(/,$/,''),context);
 vm.runInContext('verify='+section('    verifyExecution:','\n    store:').trim().slice('verifyExecution:'.length).replace(/,$/,''),context);
 f.reviews.executionStore=context.reviewExecutionStore;f.reviews.executionEvidence=context.callback;f.reviews.verifyExecution=context.verify;
 // Desktop builds carry explicit null ownership. Host evidence must cover the
 // review inputs and must never stand in for staged changes to the same source.
 const jobPath=f.s.resolve('.builds/jobs/'+jobId+'.json'),originalJob=JSON.parse(fs.readFileSync(jobPath));
 for(const field of ['projectId','recipeId']){
  atomic(jobPath,{...originalJob,[field]:'foreign'});
  assert.throws(()=>builds.verifyReceipt(f.s,recipe,receipt.id),/Runner identity mismatch/);
 }
 atomic(jobPath,{...originalJob,workId:null});
 assert.throws(()=>context.reviewReceiptStore(f.root,f.work.id,receipt,recipe),/рабочей копии/);
 const independent={...recipe,source:'files/published'},savedPlan=f.reviews.plan(f.root,f.work.id);
 assert.throws(()=>context.reviewReceiptStore(f.root,f.work.id,receipt,independent),/область ревью/);
 savedPlan.paths.push(independent.source);
 assert.equal(context.reviewReceiptStore(f.root,f.work.id,receipt,independent),f.s);
 savedPlan.paths.pop();
 atomic(jobPath,originalJob);
 const integration=f.reviews.state(f.root).runs.find(r=>r.role==='integration'),args=report(f,integration);args.evidence[0].receiptId=receipt.id;submit(f,integration,args);
 assert.equal(integration.evidence[0].bundleHash,undefined);assert.equal(integration.evidence[0].reuseCoverage,'unknown');assert.equal(f.reviews.executionCurrent(f.root,integration),true);
 const current=f.reviews.executionEvidence(f.root,integration,integration.evidence[0]);assert.equal(current.artifacts[0].path.startsWith(artifact+'/'),true);
 assert.equal(fs.existsSync(f.s.resolve(artifact)),false);assert.equal(workspaces.goalStore(f.root,f.work.id).resolve(artifact),f.s.resolve(artifact));
 for(const r of f.reviews.state(f.root).runs.filter(r=>r!==integration))submit(f,r);
 assert.equal(f.reviews.accept(f.root,f.work.id,'Verified isolated build fixture').accepted,true);
 atomic(path.join(goal,artifact,'result.txt'),'CHANGED');assert.equal(f.reviews.executionCurrent(f.root,integration),false);assert.throws(()=>f.reviews.assertAccepted(f.root,f.work.id),/Квитанция/);
});

test('execution bundles preserve independent reviewers and revalidate the full current identity',t=>{
 const f=setup(t),E=require('../lib/release-evidence.cjs');plan(f,['code','requirements','integration']);f.reviews.launch(f.root,f.work.id);let environment=E.hash('environment');
 f.reviews.executionEvidence=(_root,run)=>{const a={path:'files/app.js',size:fs.statSync(f.s.resolve('files/app.js')).size,sha256:require('../lib/backups.cjs').digest(f.s.resolve('files/app.js'))},p=f.reviews.plan(f.root,f.work.id);const value=E.fromRunner({id:'fixture-receipt',exitCode:0,recipeHash:E.hash('test'),sourceHash:E.hash('source'),environment,inputClosure:{complete:true,boundary:'fixture',source:[{path:'app.js',sha256:a.sha256}]}},{...p,baseline:f.reviews.fingerprint(f.root,p)},[a]);value.dependencyClosure.complete=true;value.hash=E.manifestHash(value);return value;};
 const integration=f.reviews.state(f.root).runs.find(r=>r.role==='integration');submit(f,integration);assert.ok(integration.evidence[0].bundleHash);assert.equal(integration.evidence[0].newExecution,false);assert.throws(()=>f.reviews.accept(f.root,f.work.id,'Not enough reviewers'),/ревью/);
 for(const r of f.reviews.state(f.root).runs.filter(r=>r!==integration))submit(f,r);assert.equal(f.reviews.accept(f.root,f.work.id,'All required roles finished').accepted,true);
 environment=E.hash('changed environment');assert.throws(()=>f.reviews.assertAccepted(f.root,f.work.id),/no longer reusable/);f.reviews.launch(f.root,f.work.id);assert.equal(f.reviews.state(f.root).runs.filter(r=>r.role==='integration').length,2);assert.equal(f.reviews.state(f.root).runs.filter(r=>r.role==='code').length,1);
});

test('integration acceptance revalidates runner receipts instead of trusting reported exit codes',t=>{
 const f=setup(t);plan(f,['code','requirements','integration']);f.reviews.launch(f.root,f.work.id);
 const run=f.reviews.state(f.root).runs.find(r=>r.role==='integration'),args=report(f,run);delete args.evidence[0].receiptId;
 assert.throws(()=>f.reviews.submit(f.root,run.workerId,args),/квитанция/);
 for(const r of f.reviews.state(f.root).runs)submit(f,r);
 f.reviews.verifyExecution=()=>false;assert.throws(()=>f.reviews.accept(f.root,f.work.id,'claimed ready'),/Квитанция/);
});
test('replayed review reports return the original result without duplicate events or findings',t=>{
 const f=setup(t);plan(f,['code','requirements']);f.reviews.launch(f.root,f.work.id);const run=f.reviews.state(f.root).runs[0],args=report(f,run,'changes',[finding]);
 submit(f,run,args);const count=f.events.length;
 const reordered=Object.fromEntries(Object.entries(args).reverse());assert.equal(f.reviews.submit(f.root,run.workerId,reordered).id,run.id);
 assert.equal(f.events.length,count);assert.equal(f.reviews.state(f.root).findings.length,1);
 assert.throws(()=>f.reviews.submit(f.root,run.workerId,{...args,summary:'changed report'}),/другим содержимым/);
});
test('five independent roles, findings, assigned correction, recheck and fresh supervisor acceptance',t=>{const f=setup(t);plan(f);f.reviews.launch(f.root,f.work.id);let runs=f.reviews.state(f.root).runs;assert.equal(runs.length,5);assert.equal(new Set(runs.map(r=>r.workerId)).size,5);assert.ok(f.jobs.every(j=>j.readPaths.includes('files/app.js')&&j.assignment.includes('review_submit')));
 for(const run of runs)submit(f,run,report(f,run,run.role==='code'?'changes':'pass',run.role==='code'?[finding]:[]));assert.throws(()=>f.reviews.accept(f.root,f.work.id,'Ready'),/замечания/);
 const issue=f.reviews.state(f.root).findings[0],fix=f.reviews.fix(f.root,f.work.id,[issue.id]);assert.equal(issue.status,'open');assert.throws(()=>f.reviews.fix(f.root,f.work.id,[issue.id]),/уже выполняется/);atomic(f.s.resolve('files/app.js'),'module.exports=(a,b)=>a+b;');let task=f.s.task(fix.id);f.s.saveTask({id:task.id,revision:task.revision,status:'done'},'agent');f.jobs.find(j=>j.taskId===fix.id).status='done';
 f.reviews.launch(f.root,f.work.id);runs=f.reviews.state(f.root).runs.filter(r=>r.round===2);assert.equal(runs.length,5);
 const requirements=f.jobs.find(j=>j.taskId===runs.find(r=>r.role==='requirements').taskId);
 const impl=f.s.list('tasks').find(t=>t.title==='Implementation');
 assert.ok(requirements.assignment.includes(JSON.stringify({findingId:issue.id,fixTaskId:fix.id})));
 assert.ok(requirements.assignment.includes('"implementationTaskIds":["'+impl.id+'"]'));
 for(const r of runs)submit(f,r);assert.equal(issue.status,'resolved');assert.equal(f.reviews.accept(f.root,f.work.id,'All roles confirmed current result').accepted,true);assert.doesNotThrow(()=>f.reviews.assertAccepted(f.root,f.work.id));atomic(f.s.resolve('files/app.js'),'module.exports=()=>0;');assert.throws(()=>f.reviews.assertAccepted(f.root,f.work.id),/актуальное/);
});
test('a reviewer cannot submit for another worker, pass without actual evidence, or lose a previous finding',t=>{const f=setup(t);plan(f);f.reviews.launch(f.root,f.work.id);const run=f.reviews.state(f.root).runs.find(r=>r.role==='integration');assert.throws(()=>f.reviews.submit(f.root,'different',report(f,run)),/назначенному/);const args=report(f,run);args.evidence=[{kind:'inspection',description:'I read code'}];assert.throws(()=>submit(f,run,args),/вывод реально/);args.evidence=[{kind:'execution',description:'result',command:'node test',exitCode:0,path:'files/app.js'}];assert.throws(()=>submit(f,run,args),/evidence/);const ux=f.reviews.state(f.root).runs.find(r=>r.role==='ux');const uxArgs=report(f,ux);uxArgs.evidence[0].kind='screenshot';assert.throws(()=>submit(f,ux,uxArgs),/скриншотом/);});
test('important visual acceptance is bound to the current content and evidence cannot be replaced',t=>{const f=setup(t);plan(f,['code','requirements'],{visualApprovalRequired:true});f.reviews.launch(f.root,f.work.id);for(const r of f.reviews.state(f.root).runs)submit(f,r);assert.equal(f.reviews.accept(f.root,f.work.id,'Visual result ready').waitingUser,true);const d=f.decisions[0];d.status='answered';d.response={answers:{answer:'Принять визуальный результат'}};assert.equal(f.reviews.accept(f.root,f.work.id,'User accepted current design').accepted,true);const r=f.reviews.state(f.root).runs[0];atomic(f.s.resolve(r.evidence[0].path),'replaced');assert.throws(()=>f.reviews.assertAccepted(f.root,f.work.id),/Доказательство/);});
test('blocked checks prevent acceptance; source changes during review invalidate report; required roles cannot be removed',t=>{const f=setup(t);plan(f,['code','requirements']);f.reviews.launch(f.root,f.work.id);const [a,b]=f.reviews.state(f.root).runs;submit(f,a,report(f,a,'blocked'));submit(f,b);assert.throws(()=>f.reviews.accept(f.root,f.work.id,'Ready'),/успешное/);assert.throws(()=>plan(f,['requirements'],{paths:['files/other.js']}),/сужать/);f.reviews.launch(f.root,f.work.id);const r=f.reviews.state(f.root).runs.at(-1);atomic(f.s.resolve('files/app.js'),'changed');assert.throws(()=>submit(f,r),/изменился во время/);});
test('review budget persists and asks the user before fourth round',t=>{const f=setup(t);plan(f,['code','requirements']);for(let round=1;round<=3;round++){f.reviews.launch(f.root,f.work.id);for(const r of f.reviews.state(f.root).runs.filter(r=>r.round===round))submit(f,r,report(f,r,'blocked'));}assert.equal(f.reviews.launch(f.root,f.work.id).waitingUser,true);assert.equal(f.decisions.length,1);f.decisions[0].status='answered';f.decisions[0].response={answers:{answer:'Продолжить исправления'}};f.reviews.launch(f.root,f.work.id);assert.ok(f.reviews.state(f.root).runs.some(r=>r.round===4));const reloaded=new Reviews({...f.reviews,projects:new Map()});assert.equal(reloaded.state(f.root).runs.length,8);});
test('review read scopes exclude concurrent implementation writes but allow independent reviewers',t=>{const f=setup(t),active=new Set();const o=new Orchestrator({store:()=>f.s,start:async()=>{},interrupt:async()=>{},changed:()=>{},active:k=>active.has(k),resources:()=>({cpu:8,freeMB:16000})});const a=f.s.saveTask({title:'read',execution:{writePaths:['.reviews/evidence/a']}}),b=f.s.saveTask({title:'write',execution:{writePaths:['files/app.js']}});o.dispatch(f.root,[a.id],{readPaths:['files/app.js']});const job=o.state(f.root).jobs[0];job.status='running';job.plan=a.execution;const write={id:randomUUID(),taskId:b.id};assert.match(o.reason(f.root,write),/ревью/);write.readPaths=['files/app.js'];b.execution.writePaths=['.reviews/evidence/b'];f.s.saveTask({...b,execution:b.execution});assert.equal(o.reason(f.root,write),null);o.closed=true;});
test('interrupted review without report is replaced; a persisted submitted report can retire its paused process',t=>{const f=setup(t);plan(f,['code','requirements']);f.reviews.launch(f.root,f.work.id);const first=f.reviews.state(f.root).runs[0];f.jobs.forEach(j=>j.status='paused');f.reviews.launch(f.root,f.work.id);assert.equal(first.status,'superseded');assert.equal(f.jobs[0].status,'cancelled');assert.equal(f.s.task(first.taskId).status,'superseded');const round2=f.reviews.state(f.root).runs.filter(r=>r.round===2);for(const r of round2)submit(f,r);f.jobs.find(j=>j.id===round2[0].workerId).status='paused';f.reviews.reconcile(f.root);assert.equal(f.jobs.find(j=>j.id===round2[0].workerId).status,'done');assert.equal(f.reviews.accept(f.root,f.work.id,'Reviewed after restart').accepted,true);assert.equal(f.reviews.accept(f.root,f.work.id,'Reviewed after restart').accepted,true);assert.equal(f.reviews.state(f.root).acceptances.length,1);});
test('a new selected reviewer requires a new explicit supervisor acceptance',t=>{const f=setup(t);plan(f,['code','requirements']);f.reviews.launch(f.root,f.work.id);for(const r of f.reviews.state(f.root).runs)submit(f,r);f.reviews.accept(f.root,f.work.id,'Initial result');plan(f,['code','requirements','integration']);f.reviews.launch(f.root,f.work.id);submit(f,f.reviews.state(f.root).runs.at(-1));assert.throws(()=>f.reviews.assertAccepted(f.root,f.work.id),/review_accept/);f.reviews.accept(f.root,f.work.id,'Additional integration result reviewed');assert.doesNotThrow(()=>f.reviews.assertAccepted(f.root,f.work.id));});
test('a completed correction cannot be assigned again before its independent recheck',t=>{const f=setup(t);plan(f,['code','requirements']);f.reviews.launch(f.root,f.work.id);for(const r of f.reviews.state(f.root).runs)submit(f,r,report(f,r,r.role==='code'?'changes':'pass',r.role==='code'?[finding]:[]));const issue=f.reviews.state(f.root).findings[0],task=f.reviews.fix(f.root,f.work.id,[issue.id]);f.s.saveTask({...f.s.task(task.id),status:'done'},'agent');f.jobs.find(j=>j.taskId===task.id).status='done';assert.throws(()=>f.reviews.fix(f.root,f.work.id,[issue.id]),/review_recheck/);f.reviews.launch(f.root,f.work.id);const second=f.reviews.state(f.root).runs.at(-1);submit(f,second,report(f,second,'changes'));assert.doesNotThrow(()=>f.reviews.fix(f.root,f.work.id,[issue.id]));});

test('pinned manifest extends only review reads and detects changed manifests and bytes',t=>{
 const f=setup(t),paths=Array.from({length:51},(_,i)=>'files/primary-'+i);
 for(const p of paths)atomic(f.s.resolve(p),'primary');
 const file='files/scope.json';atomic(f.s.resolve(file),paths);
 const scopeManifest={path:file,sha256:require('../lib/backups.cjs').digest(f.s.resolve(file))};
 const p=plan(f,['requirements'],{scopeManifest}),hash=f.reviews.fingerprint(f.root,p);
 f.reviews.launch(f.root,f.work.id);
 assert.ok(f.jobs[0].readPaths.includes(paths[50]));
 assert.deepEqual(f.jobs[0].plan.writePaths,[f.reviews.state(f.root).runs[0].evidenceDir]);
 atomic(f.s.resolve(paths[0]),'changed');
 assert.notEqual(f.reviews.fingerprint(f.root,p),hash);
 atomic(f.s.resolve(file),['files/other']);
 assert.throws(()=>f.reviews.fingerprint(f.root,p),/Хеш/);
});

test('blocked review sleeps through repeated turns and resumes once after verified manifest delivery',t=>{
 const f=setup(t),{Pipeline}=require('../lib/pipeline.cjs'),wait=require('../lib/review-wait.cjs');
 const pipeline=new Pipeline({store:()=>f.s,changed:()=>{}});
 pipeline.state(f.root).works.push(f.work);pipeline.resume(f.root);
 plan(f,['requirements']);f.reviews.launch(f.root,f.work.id);
 for(const run of f.reviews.state(f.root).runs)submit(f,run,report(f,run,'blocked'));
 const initial=f.jobs.length,file='files/delivered.json',bytes=JSON.stringify(['files/app.js']);
 const ref={path:file,sha256:require('node:crypto').createHash('sha256').update(bytes).digest('hex')};
 const decisions=pipeline.state(f.root).decisions;
 decisions.push({id:'global',status:'open'});
 assert.throws(()=>wait.register(pipeline,f.reviews,f.root,f.work.id,ref),/решение проекта/);
 assert.equal(f.work.scopeWait,undefined);decisions.pop();
 wait.register(pipeline,f.reviews,f.root,f.work.id,ref);
 for(let i=0;i<8;i++){wait.reconcile(pipeline,f.reviews,f.root);pipeline.afterSupervisor(f.root,f.jobs);}
 assert.equal(pipeline.state(f.root).decisions.length,0);assert.equal(f.jobs.length,initial);
 fs.writeFileSync(f.s.resolve(file),'[]');wait.reconcile(pipeline,f.reviews,f.root);
 assert.match(f.work.waitReason,/Хеш/);assert.equal(f.jobs.length,initial);
 fs.writeFileSync(f.s.resolve(file),bytes);
 pipeline.suspend(f.root);wait.reconcile(pipeline,f.reviews,f.root);assert.equal(f.jobs.length,initial);
 pipeline.resume(f.root);
 const uncertain={id:'u',workId:f.work.id,status:'answered',answerDelivery:{status:'unknown'}};
 pipeline.state(f.root).decisions.push(uncertain);wait.reconcile(pipeline,f.reviews,f.root);
 assert.equal(f.jobs.length,initial);
 uncertain.answerDelivery.status='manually-reconciled';wait.reconcile(pipeline,f.reviews,f.root);
 assert.equal(f.work.scopeWait,undefined);assert.equal(f.jobs.length,2*initial);
 wait.reconcile(pipeline,f.reviews,f.root);assert.equal(f.jobs.length,2*initial);
});

test('review can adopt an approved manifest superset without adding write paths',t=>{
 const f=setup(t),paths=['files/first','files/second'];
 for(const name of paths)atomic(f.s.resolve(name),'data');
 const ref=(name,rows)=>{atomic(f.s.resolve(name),rows);return {path:name,sha256:require('../lib/backups.cjs').digest(f.s.resolve(name))};};
 plan(f,['requirements'],{scopeManifest:ref('files/one.json',[paths[0]])});
 f.reviews.launch(f.root,f.work.id);
 for(const run of f.reviews.state(f.root).runs)submit(f,run,report(f,run,'blocked'));
 assert.throws(()=>plan(f,['requirements'],{scopeManifest:ref('files/subset.json',[paths[1]])}),/сужать/);
 const next=plan(f,['requirements'],{scopeManifest:ref('files/both.json',paths)});
 assert.deepEqual(next.basePaths,['files/app.js']);
 assert.ok(paths.every(p=>next.paths.includes(p)));
});

test('same manifest rechecks the blocked run and never wakes twice',t=>{
 const f=setup(t),{Pipeline}=require('../lib/pipeline.cjs'),wait=require('../lib/review-wait.cjs');
 const pipeline=new Pipeline({store:()=>f.s,changed:()=>{}});
 pipeline.state(f.root).works.push(f.work);pipeline.resume(f.root);
 const file='files/same.json';atomic(f.s.resolve(file),['files/app.js']);
 const ref={path:file,sha256:require('../lib/backups.cjs').digest(f.s.resolve(file))};
 plan(f,['requirements'],{scopeManifest:ref});f.reviews.launch(f.root,f.work.id);
 for(const run of f.reviews.state(f.root).runs)submit(f,run,report(f,run,'blocked'));
 const initial=f.jobs.length;wait.register(pipeline,f.reviews,f.root,f.work.id,ref);
 wait.reconcile(pipeline,f.reviews,f.root);wait.reconcile(pipeline,f.reviews,f.root);
 assert.equal(f.jobs.length,2*initial);assert.equal(f.work.scopeWait,undefined);
});

test('overlapping manifest files and legacy directories count once in the fingerprint',t=>{
 const f=setup(t);atomic(f.s.resolve('files/src/example.js'),'example');
 const file='files/overlap.json';atomic(f.s.resolve(file),['files/src/example.js']);
 const scopeManifest={path:file,sha256:require('../lib/backups.cjs').digest(f.s.resolve(file))};
 const a=plan(f,['requirements'],{paths:['files/src'],scopeManifest});
 const b=plan(f,['requirements'],{paths:['files/src/example.js'],scopeManifest});
 assert.equal(f.reviews.fingerprint(f.root,a),f.reviews.fingerprint(f.root,b));
});

test('manifest-only schema pins the work and verifies exact byte sizes and hashes',t=>{
 const f=setup(t);plan(f,['requirements']);
 const name='files/app.js',src=f.s.resolve(name),file='files/verified-scope.json',hash=require('../lib/backups.cjs').digest;
 const ref=id=>{atomic(f.s.resolve(file),{schema:1,workId:id,entries:[{path:name,size:fs.statSync(src).size,sha256:hash(src)}]});return {path:file,sha256:hash(f.s.resolve(file))};};
 assert.throws(()=>plan(f,['requirements'],{paths:undefined,scopeManifest:ref('other-work')}),/другого направления/);
 const scopeManifest=ref(f.work.id);
 assert.throws(()=>plan(f,['requirements'],{scopeManifest}),/либо/);
 const verified=plan(f,['requirements'],{paths:undefined,scopeManifest});
 assert.deepEqual(verified.paths,[name]);
 fs.writeFileSync(src,'modified');
 assert.throws(()=>f.reviews.fingerprint(f.root,verified),/отличается/);
});

test('mapped staging and host files cannot share a case alias',t=>{
 const f=setup(t),{scopeVisitor,scopedManifest}=require('../lib/native-admission.cjs');
 const first=f.s.resolve('files/staged'),second=f.s.resolve('files/host');
 fs.writeFileSync(first,'stage');fs.writeFileSync(second,'host');
 const store={resolve:p=>p==='files/Pkg/a'?first:second};
 const visit=scopeVisitor();assert.equal(visit('files/Pkg/a',first),true);
 assert.equal(visit('files/pkg/a',first),false);
 assert.throws(()=>visit('files/pkg/a',second),/Неоднозначный/);
 assert.throws(()=>scopedManifest(store,['files/Pkg/a','files/pkg/a']),/Неоднозначный/);
});
test('additive directories migrate to a complete exact manifest',t=>{
 const f=setup(t),source='files/pkg/a',dir='files/pkg';
 atomic(f.s.resolve(source),'entry');
 const digest=require('../lib/backups.cjs').digest;
 function ref(name,body){atomic(f.s.resolve(name),body);return {path:name,sha256:digest(f.s.resolve(name))};}
 plan(f,['requirements'],{paths:[dir],scopeManifest:ref('files/legacy.json',[source])});
 f.reviews.launch(f.root,f.work.id);
 for(const run of f.reviews.state(f.root).runs)submit(f,run,report(f,run,'blocked'));
 const file=f.s.resolve(source),entry={path:source,size:fs.statSync(file).size,sha256:digest(file)};
 const manifest=ref('files/exact.json',{schema:1,workId:f.work.id,entries:[entry]});
 assert.deepEqual(plan(f,['requirements'],{paths:undefined,scopeManifest:manifest}).paths,[source]);
});

test('legacy directory descendants remain eligible for a narrowly authorized review fix',t=>{
 const f=setup(t);atomic(f.s.resolve('files/src/a'),'a');atomic(f.s.resolve('files/extra'),'b');
 atomic(f.s.resolve('files/legacy.json'),['files/extra']);
 const task=f.s.list('tasks')[0];f.s.saveTask({id:task.id,revision:task.revision,execution:{writePaths:['files/src']}},'agent');
 plan(f,['code','requirements'],{paths:['files/src'],scopeManifest:{path:'files/legacy.json',sha256:require('../lib/backups.cjs').digest(f.s.resolve('files/legacy.json'))}});
 f.reviews.launch(f.root,f.work.id);
 for(const run of f.reviews.state(f.root).runs)submit(f,run,report(f,run,run.role==='code'?'changes':'pass',run.role==='code'?[finding]:[]));
 const id=f.reviews.state(f.root).findings[0].id;
 assert.throws(()=>f.reviews.fix(f.root,f.work.id,[id],['files/extra']),/вне области/);
 const fix=f.reviews.fix(f.root,f.work.id,[id],['files/src/a']);
 assert.deepEqual(fix.execution.writePaths,['files/src/a']);
});
test('persisted wait survives scheduler restart and one authorized resume',t=>{
 const f=setup(t),{Pipeline}=require('../lib/pipeline.cjs'),wait=require('../lib/review-wait.cjs');
 const open=()=>new Pipeline({store:()=>f.s,changed:()=>{}});
 const first=open();first.state(f.root).works.push(f.work);first.resume(f.root);
 plan(f,['requirements']);f.reviews.launch(f.root,f.work.id);
 for(const run of f.reviews.state(f.root).runs)submit(f,run,report(f,run,'blocked'));
 const initial=f.jobs.length,relative='files/restart.json',bytes=JSON.stringify(['files/app.js']);
 const ref={path:relative,sha256:require('node:crypto').createHash('sha256').update(bytes).digest('hex')};
 wait.register(first,f.reviews,f.root,f.work.id,ref);
 const next=open();assert.equal(next.state(f.root).suspended,true);
 assert.equal(next.work(f.root,f.work.id).scopeWait.sha256,ref.sha256);
 fs.writeFileSync(f.s.resolve(relative),bytes);wait.reconcile(next,f.reviews,f.root);
 assert.equal(f.jobs.length,initial);
 next.resume(f.root);wait.reconcile(next,f.reviews,f.root);
 assert.equal(f.jobs.length,initial*2);assert.equal(next.work(f.root,f.work.id).scopeWait,undefined);
 const after=open();after.resume(f.root);wait.reconcile(after,f.reviews,f.root);
 assert.equal(f.jobs.length,initial*2);assert.equal(after.state(f.root).decisions.length,0);
});

test('review corrections retain only implementation outputs, evidence stays read-only',t=>{
 const f=setup(t),paths=['files/app.js','files/b.js','files/log.txt','files/report.txt'];
 for(const file of paths.slice(1))atomic(f.s.resolve(file),'evidence');
 const task=f.s.list('tasks')[0];f.s.saveTask({id:task.id,execution:{writePaths:paths.slice(0,2),readPaths:paths.slice(2)}});
 plan(f,['code','requirements'],{paths});f.reviews.launch(f.root,f.work.id);
 for(const run of f.reviews.state(f.root).runs)submit(f,run,report(f,run,run.role==='code'?'changes':'pass',run.role==='code'?[finding]:[]));
 const id=f.reviews.state(f.root).findings[0].id;
 assert.throws(()=>f.reviews.fix(f.root,f.work.id,[id],[paths[2]]),/вне области/);
 f.s.saveTask({id:task.id,execution:{writePaths:['.']}});
 assert.throws(()=>f.reviews.fix(f.root,f.work.id,[id]),/однозначной/);
 f.s.saveTask({id:task.id,execution:{writePaths:paths.slice(0,2),readPaths:paths.slice(2)}});
 const fix=f.reviews.fix(f.root,f.work.id,[id]);
 assert.deepEqual(fix.execution.writePaths.sort(),paths.slice(0,2));
 assert.deepEqual(fix.execution.readPaths.sort(),paths.slice(2));
});

test('unavailable integration waits outside the queue while static reviewers run',t=>{
 const f=setup(t);let ready=false;
 f.reviews.integrationAvailable=()=>ready;
 plan(f,['code','requirements','integration']);
 const start=()=>f.reviews.launch(f.root,f.work.id);
 start();
 const state=f.reviews.state(f.root);
 assert.ok(state.plans[0].integrationWait);
 assert.equal(state.runs.length,2);
 for(const run of state.runs)submit(f,run);
 start();assert.equal(state.runs.length,2);
 assert.throws(()=>f.reviews.assertReady(f.root,f.work.id));
 ready=true;start();assert.equal(state.runs.length,3);
 assert.equal(state.runs.at(-1).role,'integration');
 assert.ok(!state.plans[0].integrationWait);
 assert.throws(start);assert.equal(state.runs.length,3);
 assert.throws(()=>f.reviews.assertReady(f.root,f.work.id));
});

test('a waiting infrastructure ticket permits inspection but never acceptance',t=>{
 const f=setup(t);plan(f,['code','requirements']);
 const dep=f.s.saveTask({title:'Requires external evidence',workId:f.work.id,status:'waiting',execution:{authority:'documentary'},description:'[infra-123456789012345678901234] pending'});
 assert.throws(()=>f.reviews.launch(f.root,f.work.id),/реализацию/);
 f.work.remediationTaskId=dep.id;
 f.reviews.launch(f.root,f.work.id);
 for(const run of f.reviews.state(f.root).runs)submit(f,run);
 assert.throws(()=>f.reviews.assertReady(f.root,f.work.id),/техническая зависимость/);
 f.s.saveTask({id:dep.id,status:'done'});
 assert.doesNotThrow(()=>f.reviews.assertReady(f.root,f.work.id));
});

for(const first of ['code','requirements'])test('one correction per shared file, first verdict '+first,t=>{
 const f=setup(t);plan(f,['code','requirements','domain']);f.reviews.launch(f.root,f.work.id);
 const state=f.reviews.state(f.root),run=role=>state.runs.find(r=>r.role===role);
 const changes=role=>submit(f,run(role),report(f,run(role),'changes',[{...finding,title:role}]));
 changes(first);
 const assign=()=>f.reviews.fix(f.root,f.work.id,[state.findings[0].id]);
 assert.throws(assign,/вердиктов/);
 changes(first==='code'?'requirements':'code');
 assert.throws(assign,/вердиктов/);
 submit(f,run('domain'));
 const task=assign();
 assert.deepEqual(state.findings.map(x=>x.fixTaskId),[task.id,task.id]);
 assert.throws(()=>f.reviews.fix(f.root,f.work.id,[state.findings[1].id]),/уже выполняется/);
 assert.equal(f.s.list('tasks').filter(t=>t.type==='review-fix').length,1);
});

for(const variant of ['progress','scope','risk','disabled','stalled','command'])test('fourth static round budget: '+variant,t=>{
 const f=setup(t),{reviews,root,work,decisions}=f;
 plan(f,['code','requirements']);
 reviews.minorAllowed=()=>true;
 const state=reviews.state(root),workId=work.id;
 const ctx=reviews.minorContext(root,workId);
 assert.ok(ctx);
 for(const round of [1,2,3])state.runs.push({round,id:'r'+round,workId,role:'code',minorContext:ctx,status:'submitted',verdict:'changes',previousFindingIds:variant==='stalled'?['x']:['x','y']});
 state.findings.push({workId,runId:'r3',severity:variant==='risk'?'major':'minor',status:'open'});
 if(variant==='scope')reviews.plan(root,workId).paths.push('files/extra.js');
 if(variant==='command')reviews.plan(root,workId).assetPipeline=true;
 if(variant==='disabled')reviews.minorAllowed=()=>false;
 for(let i=0;i<2;i++)assert.equal(reviews.budget(root,workId),variant==='progress');
 assert.equal(decisions.length,variant==='progress'?0:1);
});

for(const variant of ['first','retry','new-baseline','open-decision'])test('deferred integration at budget boundary '+variant,t=>{
 const f=setup(t);let ready=false;
 f.reviews.integrationAvailable=()=>ready;
 plan(f,['code','requirements','integration']);
 const start=()=>f.reviews.launch(f.root,f.work.id);
 start();
 const state=f.reviews.state(f.root);
 for(const run of state.runs){run.round=3;submit(f,run);}
 if(variant==='retry')state.runs.push({...state.runs[0],role:'integration',status:'submitted',verdict:'blocked'});
 if(variant==='new-baseline')atomic(f.s.resolve('files/app.js'),'changed');
 if(variant==='open-decision')f.decisions.push({id:'review-budget-'+f.work.id+'-3',status:'open'});
 ready=true;
 const result=start();
 if(variant!=='first'){assert.equal(result.waitingUser,true);assert.equal(f.decisions.length,1);return;}
 assert.equal(f.decisions.length,0);
 assert.equal(state.runs.length,3);
 assert.equal(state.runs.at(-1).role,'integration');
 assert.equal(state.runs.at(-1).round,3);
 assert.throws(()=>f.reviews.assertReady(f.root,f.work.id));
});

test('only original reviewer can withdraw current pass and acceptance stays blocked across restart',t=>{
 const f=setup(t);plan(f,['code','requirements']);f.reviews.launch(f.root,f.work.id);
 const state=f.reviews.state(f.root),[run,other]=state.runs;
 for(const r of state.runs)submit(f,r);
 f.reviews.assertReady(f.root,f.work.id);
 const file=f.s.resolve('.reviews/reports/'+run.id+'.json'),before=fs.readFileSync(file,'utf8');
 const req={reviewId:run.id,role:run.role,round:run.round,baseline:run.baseline,reason:'Late regression'};
 const call=(args=req,id=run.workerId)=>f.reviews.withdraw(f.root,id,args);
 assert.throws(()=>call());
 const job=f.jobs.find(j=>j.id===run.workerId);job.status='running';job.followUp=true;
 assert.throws(()=>call(req,other.workerId));
 for(const changes of [{role:'other'},{round:4},{baseline:'a'.repeat(64)}])assert.throws(()=>call({...req,...changes}));
 const receipt=call();assert.equal(receipt.previousVerdict,'pass');assert.deepEqual(call(),receipt);
 job.status='done';
 assert.equal(fs.readFileSync(file,'utf8'),before);
 assert.equal(JSON.parse(fs.readFileSync(f.s.resolve('.orchestrator/reviews.json'),'utf8')).runs[0].verdict,'blocked');
 assert.throws(()=>f.reviews.assertReady(f.root,f.work.id));
 const restarted=new Reviews(f.reviews);
 assert.throws(()=>restarted.assertReady(f.root,f.work.id));
 assert.equal(restarted.snapshot(f.root).runs[0].withdrawal.reason,'Late regression');
 f.reviews.launch(f.root,f.work.id);assert.equal(state.runs.length,3);
 assert.equal(state.runs.at(-1).role,run.role);
});

test('review assignment pins the current artifact and retains prior task text on recheck',t=>{
 const f=setup(t);plan(f,['code','requirements'],{criteria:'Inspect {{sha256:files/app.js}}'});
 const current=()=>require('crypto').createHash('sha256').update(fs.readFileSync(f.s.resolve('files/app.js'))).digest('hex');
 const old=current();f.reviews.launch(f.root,f.work.id);
 const state=f.reviews.state(f.root),original=state.runs[0];
 for(const r of state.runs)submit(f,r);
 atomic(f.s.resolve('files/app.js'),'next');
 plan(f,['code','requirements'],{criteria:'Inspect files/app.js '+old});
 assert.throws(()=>f.reviews.launch(f.root,f.work.id),/Конфликт SHA/);
 assert.equal(state.runs.length,2);
 plan(f,['code','requirements'],{criteria:'Inspect {{sha256:files/app.js}}'});
 f.reviews.launch(f.root,f.work.id);
 const next=state.runs.at(-1),assignment=f.jobs.at(-1).assignment;
 assert.ok(assignment.includes(current()));assert.ok(!assignment.includes(old));
 assert.ok(f.s.task(original.taskId).description.includes(old));
 assert.ok(f.s.task(next.taskId).description.includes(current()));
});

test('receipt arrival starts integration only and never appends runtime evidence to write scope', t=>{
 const f=setup(t);let ready=false;
 f.reviews.integrationAvailable=()=>ready;
 f.reviews.integrationRecords=()=>[{receiptId:'fixture'}];
 plan(f,['code','requirements','integration']);
 const start=()=>f.reviews.launch(f.root,f.work.id);
 start();
 const state=f.reviews.state(f.root),original=state.runs.map(r=>r.id);
 for(const run of state.runs)submit(f,run);
 ready=true;start();
 assert.equal(state.runs.length,3);
 const run=state.runs.at(-1);
 assert.equal(run.role,'integration');
 assert.deepEqual(run.executionRecords,[{receiptId:'fixture'}]);
 assert.deepEqual(state.runs.slice(0,2).map(r=>r.id),original);
 assert.ok(state.runs.slice(0,2).every(r=>!r.executionRecords));
 assert.deepEqual(f.s.task(run.taskId).execution.writePaths,[run.evidenceDir]);
});
test('read-only receipt summary excludes other assignments, changed or partial inputs and log text',()=>{
 const {matching}=require('../lib/integration-records.cjs');
 const job={id:'j',workId:'w',recipeId:'test',receiptId:'id',log:'private\nℹ pass 112\n',exitCode:0,status:'completed'};
 const r={jobId:'j',recipeId:'test',inputClosure:{source:[{path:'a'}]},logHash:require('../lib/runner-receipts.cjs').hash(job.log)};
 const args={workId:'w',jobs:[job],recipes:[{id:'test',active:true,source:'files/input'}],read:()=>r,paths:['files/input/a'],verify:()=>true};
 const page=matching(args);assert.equal(page[0].counts.pass,112);assert.ok(!JSON.stringify(page).includes('private'));
 for(const patch of [{workId:'other'},{paths:['files/input/another']},{jobs:[{...job,log:'changed'}]},{verify:()=>false},{recipes:[]}])assert.deepEqual(matching({...args,...patch}),[]);
});

test('budget question waits for all verdicts and validated correction paths',t=>{
 const f=setup(t);plan(f,['code','requirements']);f.reviews.launch(f.root,f.work.id);
 const state=f.reviews.state(f.root),run=role=>state.runs.find(r=>r.role===role);
 for(const r of state.runs)r.round=6;
 submit(f,run('code'),report(f,run('code'),'changes',[finding]));
 const assign=paths=>f.reviews.fix(f.root,f.work.id,[state.findings[0].id],paths);
 assert.throws(()=>assign(),/вердиктов/);assert.equal(f.decisions.length,0);
 submit(f,run('requirements'));
 assert.throws(()=>assign(['files/other.js']),/вне области/);assert.equal(f.decisions.length,0);
 assert.equal(assign().waitingUser,true);assert.equal(f.decisions.length,1);assert.ok(f.decisions[0].context.includes(finding.title));
});

for(const variant of ['progress','repeated','integration','scope','unresolved','disabled','critical','running','decision'])test('optional protected repair after resolved batch '+variant,t=>{
 const f=setup(t),{reviews,root,work,decisions}=f;
 plan(f,['code','requirements']);reviews.repairsAllowed=()=>true;
 const s=reviews.state(root),workId=work.id,repairContext=reviews.repairContext(root,workId);
 s.runs.push({round:9,id:'r',workId,role:'code',repairContext,status:variant==='running'?'queued':'submitted',verdict:'changes',previousFindingIds:['a']});
 s.findings.push({id:'a',title:'original',workId,status:variant==='unresolved'?'open':'resolved',resolution:{runId:'r'}},
 {id:'b',title:variant==='repeated'?'original':'new',workId,runId:'r',status:'open',severity:variant==='critical'?'critical':'major'});
 if(variant==='scope')reviews.plan(root,workId).paths.push('files/other.js');
 if(variant==='disabled')reviews.repairsAllowed=()=>false;
 if(variant==='decision')decisions.push({id:'review-budget-'+workId+'-9',status:'open'});
 for(let i=0;i<2;i++)assert.equal(reviews.budget(root,workId,[variant==='integration'?'integration':'code']),variant==='progress');
 assert.equal(decisions.length,variant==='progress'?0:1);
});

test('relative review paths, ranges and multiple locations cannot expand correction scope',()=>{
 const {coversLocation}=require('../lib/reviews.cjs');
 const a='files/checkout/lib/task.cjs',b='files/checkout/tests/task.test.cjs';
 const example='lib/task.cjs:117–131,169–171; tests/task.test.cjs:4-19';
 assert.ok(coversLocation(example,[a,b],[a,b]));
 assert.ok(!coversLocation(example,[a,b],[a]));
 assert.ok(!coversLocation('lib/task.cjs:9',[a,'files/other/lib/task.cjs'],[a]));
 assert.ok(!coversLocation('files/checkout/../other/task.cjs:10',['files'],['files']));
});

test('static review fixes send the constraint in the original assignment without reserving execution',t=>{
 const f=setup(t);plan(f,['code','requirements']);f.reviews.launch(f.root,f.work.id);
 for(const r of f.reviews.state(f.root).runs)submit(f,r,report(f,r,r.role==='code'?'changes':'pass',r.role==='code'?[finding]:[]));
 const issue=f.reviews.state(f.root).findings[0],task=f.reviews.fix(f.root,f.work.id,[issue.id],undefined,true,'Два замечания относятся к одной проверке');
 assert.equal(task.execution.staticOnly,true);assert.deepEqual(task.execution.exclusive,[]);
 assert.match(task.description,/fullRecordPath/);assert.match(task.description,/Два замечания/);
 const auth=require('../lib/task-authority.cjs'),config={mcp_servers:{project_desk:{env:{}}}};
 auth.constrainStatic(config,{external:{}});
 assert.equal(config.mcp_servers.external.enabled,false);
 const tools=require('../lib/role-tools.cjs').allowed(config.mcp_servers.project_desk.env.PROJECT_DESK_ROLE);
 assert.equal(config.features.shell_tool,false);assert.equal(config.web_search,'disabled');
 for(const name of ['agent_local','demo_task_status','unity_project_open','build_run'])assert.ok(!tools.has(name));
 for(const name of ['file_read','task_read','artifact_write'])assert.ok(tools.has(name));
 for(const action of ['agentLocal','run','unityOpen','demoStatus'])assert.throws(()=>auth.staticAction(action));
 assert.throws(()=>require('../lib/task-plan.cjs').executionPlan({staticOnly:true,exclusive:['asset-pipeline']}));
});

for(const variant of ['continue','no-majority','critical','growth','scope','permission','blocked','existing','later','nonstatic','repeated','unverified'])test('bounded static correction after partial progress '+variant,t=>{
 const f=setup(t),{reviews,root,work,decisions,s}=f,workId=work.id;
 plan(f,['code','requirements']);reviews.repairsAllowed=()=>true;
 const task=s.saveTask({title:'Static fixes',workId,type:'review-fix',status:'done',execution:{writePaths:['files/app.js'],...(variant==='nonstatic'?{}:{staticOnly:true})}},'agent');
 const state=reviews.state(root),round=variant==='later'?6:3;
 state.runs.push({round,id:'r',workId,role:'code',repairContext:reviews.repairContext(root,workId),status:'submitted',verdict:variant==='blocked'?'blocked':'changes',previousFindingIds:['a','b','c']});
 for(const id of ['a','b','c'])state.findings.push({id,title:id,role:'code',workId,fixTaskId:task.id,severity:'major',status:id==='c'||id==='b'&&variant==='no-majority'?'open':'resolved',resolution:{runId:variant==='unverified'?'old':'r'}});
 for(const id of variant==='growth'?['d','e','f']:['d','e'])state.findings.push({id,role:'code',title:variant==='repeated'?'a':id,workId,runId:'r',severity:variant==='critical'?'critical':'major',status:'open'});
 if(variant==='scope')reviews.plan(root,workId).paths.push('files/extra.js');
 if(variant==='existing')decisions.push({id:'review-budget-'+workId+'-3',status:'open'});
 const budget=mode=>reviews.budget(root,workId,['code'],mode);
 assert.equal(budget(variant==='permission'?null:'fix'),variant==='continue');
 if(variant!=='continue'){assert.equal(decisions.length,1);return;}
 assert.equal(decisions.length,0);
 for(const issue of state.findings.filter(f=>f.status==='open'))Object.assign(issue,{fixFromReviewId:'r',fixTaskId:task.id});
 assert.ok(budget('recheck'));
 state.findings.at(-1).fixFromReviewId='old';
 assert.equal(budget('recheck'),false);
});

test('stage approval leaves future work planned, never integrates and needs a fresh final review',t=>{
 const f=setup(t),{s,reviews:r,work,root}=f;
 const future=s.saveTask({title:'Next',workId:work.id,status:'planned'},'agent');
 plan(f);assert.throws(()=>r.launch(root,work.id),/завершите/);
 const p=plan(f,all,{stageOnly:true});
 assert.equal(p.stageBoundary.planned[0][0],future.id);
 r.launch(root,work.id);
 assert.throws(()=>r.accept(root,work.id,'premature'));
 for(const run of r.state(root).runs)submit(f,run);
 const a=r.accept(root,work.id,'first stage checked');
 assert.equal(a.stageAccepted,true);assert.equal(a.accepted,false);
 assert.equal(r.accept(root,work.id,'repeat').stageAccepted,true);
 assert.equal(r.state(root).stageAcceptances.length,1);
 assert.equal(r.state(root).acceptances.length,0);
 assert.equal(s.task(future.id).status,'planned');
 assert.throws(()=>r.assertAccepted(root,work.id),/этапа/);
 s.saveTask({id:future.id,revision:future.revision,status:'done'},'agent');
 assert.throws(()=>r.accept(root,work.id,'stale'));
 plan(f);assert.throws(()=>r.accept(root,work.id,'old verdicts'));
 r.launch(root,work.id);assert.equal(r.state(root).runs.length,10);
 for(const run of r.state(root).runs.slice(5))submit(f,run);
 assert.ok(r.accept(root,work.id,'all done').accepted);
 r.assertAccepted(root,work.id);
});
test('stage rejects waiting tasks and changes after planning',t=>{
 const f=setup(t),{s,work,root,reviews:r}=f;
 assert.throws(()=>plan(f,all,{stageOnly:true}));
 const x=s.saveTask({workId:work.id,title:'later',status:'planned'},'agent');
 plan(f,all,{stageOnly:true});
 s.saveTask({id:x.id,revision:x.revision,title:'changed'},'agent');
 assert.throws(()=>r.launch(root,work.id),/Состав этапа/);
 s.saveTask({id:x.id,revision:s.task(x.id).revision,status:'waiting'},'agent');
 assert.throws(()=>plan(f,all,{stageOnly:true}));
});
test('native pack selects only a finished integration pass at the current baseline',t=>{
 const f=setup(t);plan(f,['code','requirements','integration']);f.reviews.launch(f.root,f.work.id);
 const run=f.reviews.latest(f.root,f.work.id,'integration'),id=randomUUID();
 const {reviewProof}=require('../lib/native-pack-evidence.cjs');
 const resolve=()=>reviewProof(f.reviews,f.root,f.work.id,{reviewId:run.id,baseline:run.baseline});
 assert.throws(resolve,/review/);
 const args=report(f,run);args.evidence[0].receiptId=id;
 f.reviews.verifyExecution=(_root,_run,e)=>e.receiptId===id;
 submit(f,run,args);assert.equal(resolve().id,id);
 run.evidence.push({...run.evidence[0]});assert.throws(resolve,/execution proof/);run.evidence.pop();
 atomic(f.s.resolve('files/app.js'),'different source');assert.throws(resolve,/review/);
});
