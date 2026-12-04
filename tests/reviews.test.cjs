const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {Store,atomic}=require('../lib/store.cjs'),{Reviews}=require('../lib/reviews.cjs'),{Orchestrator}=require('../lib/orchestrator.cjs');
function setup(t){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'desk-review-')),s=new Store(path.join(dir,'project'));s.create('Review');atomic(s.resolve('files/app.js'),'module.exports=(a,b)=>a-b;');const work={id:randomUUID(),kind:'code',title:'App',goal:'Build tested app',status:'active'},jobs=[],decisions=[],events=[];
 const dispatch=(_root,ids,meta={})=>ids.forEach(id=>jobs.push({id:randomUUID(),taskId:id,workId:work.id,status:'running',plan:s.task(id).execution,...meta}));
 const reviews=new Reviews({verifyExecution:(_root,_run,e)=>e.receiptId==='fixture-receipt',store:()=>s,work:(_root,id)=>{assert.equal(id,work.id);return work;},jobs:()=>jobs,dispatch,changed:()=>{},enqueue:(_root,e)=>events.push(e),request:(_root,d)=>{if(!decisions.some(x=>x.id===d.id))decisions.push({...d,status:'open'});},decisions:()=>decisions,assertApproved:()=>{},specHash:()=> 'approved'});
 s.saveTask({title:'Implementation',workId:work.id,status:'done'},'agent');t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return {s,work,jobs,decisions,events,reviews,root:s.root};}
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
 const goal=path.join(path.dirname(f.root),'goal');atomic(path.join(goal,'files/src/check.cjs'),'module.exports=42;');
 const workspaces=new Workspaces({store:()=>f.s,changed:()=>{}});workspaces.save(f.root,{version:1,goals:[{workId:f.work.id,path:goal,paths:['files/src']}],proposals:[]});
 f.reviews.store=(_root,workId)=>workId?workspaces.goalStore(f.root,workId):f.s;
 plan(f,['code','requirements','integration'],{paths:['files/src']});f.reviews.launch(f.root,f.work.id);
 const recipe=cleanRecipe({id:'fixture',name:'Fixture',command:'$node',source:'files/src',output:'out',evidenceClosedInputs:true}),jobId=randomUUID(),artifact='files/builds/'+jobId;
 atomic(path.join(goal,artifact,'result.txt'),'PASS');
 const receipts=new R.RunnerReceipts(path.join(path.dirname(f.root),'private')),builds=new Builds({binary:()=>process.execPath,nodePath:process.execPath,receipts});
 // Signed deterministic fixture: tests storage/verification wiring, not a real command run.
 const receipt=receipts.issue({projectId:f.s.project().id,recipe,source:R.manifest(path.join(goal,'files/src')),environment:R.environment(process.execPath,process.execPath,recipe),jobId,exitCode:0,log:'fixture',artifacts:{path:artifact,manifestHash:R.hash(R.manifest(path.join(goal,artifact)))}});
 atomic(f.s.resolve('.builds/jobs/'+jobId+'.json'),{id:jobId,status:'completed',exitCode:0,receiptId:receipt.id,artifacts:artifact,log:'fixture'});
 const engine=fs.readFileSync(path.resolve(__dirname,'../engine.cjs'),'utf8').replaceAll('\r\n','\n'),section=(a,b)=>{const start=engine.indexOf(a),end=engine.indexOf(b,start+a.length);assert.ok(start>=0&&end>start);return engine.slice(start,end);};
 const context=vm.createContext({require:require('node:module').createRequire(path.resolve(__dirname,'../engine.cjs')),store:()=>f.s,workspaces,builds,toolsConfig:()=>({recipes:[recipe]}),trusted:()=>true,reviews:f.reviews});
 vm.runInContext(section('function reviewExecutionStore(','\nfunction startBuild('),context);
 vm.runInContext('callback='+section('    executionEvidence:','\n    verifyExecution:').trim().slice('executionEvidence:'.length).replace(/,$/,''),context);
 vm.runInContext('verify='+section('    verifyExecution:','\n    store:').trim().slice('verifyExecution:'.length).replace(/,$/,''),context);
 f.reviews.executionStore=context.reviewExecutionStore;f.reviews.executionEvidence=context.callback;f.reviews.verifyExecution=context.verify;
 // Desktop builds carry explicit null ownership. Host evidence must cover the
 // review inputs and must never stand in for staged changes to the same source.
 const jobPath=f.s.resolve('.builds/jobs/'+jobId+'.json'),originalJob=JSON.parse(fs.readFileSync(jobPath));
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
 f.reviews.launch(f.root,f.work.id);runs=f.reviews.state(f.root).runs.filter(r=>r.round===2);assert.equal(runs.length,5);for(const r of runs)submit(f,r);assert.equal(issue.status,'resolved');assert.equal(f.reviews.accept(f.root,f.work.id,'All roles confirmed current result').accepted,true);assert.doesNotThrow(()=>f.reviews.assertAccepted(f.root,f.work.id));atomic(f.s.resolve('files/app.js'),'module.exports=()=>0;');assert.throws(()=>f.reviews.assertAccepted(f.root,f.work.id),/актуальное/);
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
