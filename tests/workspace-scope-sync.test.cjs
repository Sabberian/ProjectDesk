
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const {Store,atomic,json}=require('../lib/store.cjs');
const {Workspaces,git}=require('../lib/workspaces.cjs'),sync=require('../lib/workspace-scope-sync.cjs');
const {SpecKit}=require('../lib/spec-kit.cjs');
function fixture(t){
 const parent=path.resolve(__dirname,'../.work');fs.mkdirSync(parent,{recursive:true});
 const base=fs.mkdtempSync(path.join(parent,'desk-worktree-')),s=new Store(path.join(base,'project'));s.create('Scope fixture');
 t.after(()=>require('./remove-git-fixture.cjs')(base));
 for(const name of ['a','b','read'])atomic(s.resolve('files/code/'+name+'.txt'),name.toUpperCase());
 const work={id:randomUUID(),kind:'code',status:'active',workflowMode:'standard',specDir:'specs/001-fixture'};
 for(const name of ['spec.md','plan.md'])atomic(s.resolve(work.specDir+'/'+name),'Fixture approval: isolated deterministic project, no external inputs. '+name);
 work.approvedHash=SpecKit.prototype.hash(s,work);assert.match(work.approvedHash,/^[a-f0-9]{64}$/);
 const pipeline={works:[work],decisions:[],suspended:false},queue={version:1,enabled:false,jobs:[]};
 const savePipeline=()=>atomic(s.resolve('.orchestrator/pipeline.json'),pipeline),saveQueue=()=>atomic(s.resolve('.orchestrator/state.json'),queue);
 savePipeline();saveQueue();
 const ws=new Workspaces({store:()=>s,work:()=>work,jobs:()=>queue.jobs,saveJobs:saveQueue,changed:()=>{},enabled:()=>true});
 function task(paths=['files/code/a.txt']){return s.saveTask({title:'Scope task',workId:work.id,status:'active',execution:{writePaths:paths,readPaths:['files/code'],authority:'implementation'}});}
 function worker(assigned=task()){
  const job={id:randomUUID(),taskId:assigned.id,projectId:s.project().id,workId:work.id,status:'waiting',explicitResume:false,plan:assigned.execution};
  queue.jobs.push(job);saveQueue();ws.prepare(s.root,job,assigned);return job;
 }
 function update(job,writePaths){const current=s.task(job.taskId);return s.saveTask({id:current.id,revision:current.revision,execution:{...current.execution,writePaths}});}
 const write=(job,name,value)=>atomic(path.join(job.workspacePath,'files/code/'+name+'.txt'),value);
 const saved=job=>json(s.resolve('.orchestrator/state.json')).jobs.find(j=>j.id===job.id);
 const preview=job=>ws.recoveryPreview(s.root,job.id);
 const apply=(job,p=preview(job))=>ws.recoveryApply(s.root,job.id,p.token);
 return {s,work,pipeline,queue,ws,task,worker,update,write,saved,preview,apply,saveQueue,savePipeline};
}
function preserved(f,job){
 return {task:f.s.task(job.taskId),queue:json(f.s.resolve('.orchestrator/state.json')),pipeline:json(f.s.resolve('.orchestrator/pipeline.json')),
  canonical:f.s.text('files/code/a.txt'),proposals:f.ws.state(f.s.root).proposals,
  workerHead:git(job.workspacePath,['rev-parse','HEAD']),stagingHead:git(f.ws.goal(f.s.root,f.work.id).path,['rev-parse','HEAD'])};
}

test('current expansion collects existing worker, dry-run has no writes, recovery is idempotent and never completes task',t=>{
 const f=fixture(t),job=f.worker();f.update(job,['files/code/a.txt','files/code/b.txt']);
 f.write(job,'b','expanded bytes');const before=preserved(f,job),index=fs.readFileSync(path.join(git(job.workspacePath,['rev-parse','--absolute-git-dir']),'index'));
 const p=f.preview(job);assert.equal(p.canApply,true);assert.deepEqual(p.writePaths,['files/code/a.txt','files/code/b.txt']);
 assert.deepEqual(p.changes.map(c=>c.path),['files/code/b.txt']);assert.match(p.changes[0].sha256,/^[a-f0-9]{64}$/);
 assert.deepEqual(preserved(f,job),before);assert.deepEqual(fs.readFileSync(path.join(git(job.workspacePath,['rev-parse','--absolute-git-dir']),'index')),index);
 const goal=f.ws.goal(f.s.root,f.work.id),receipt=path.join(path.dirname(goal.repo),'recovery-'+job.id+'.json');
 assert.equal(fs.existsSync(receipt),false);assert.equal(fs.existsSync(f.ws.publicationFile(goal)),false);
 const result=f.apply(job,p);assert.equal(result.resumed,false);assert.equal(result.integrated,false);assert.equal(result.taskStatus,'active');
 assert.equal(f.s.text('files/code/b.txt'),'B');assert.equal(fs.readFileSync(path.join(job.workspacePath,'files/code/b.txt'),'utf8'),'expanded bytes');
 const after=preserved(f,job);assert.equal(f.apply(job,p).repeated,true);assert.deepEqual(preserved(f,job),after);
 f.apply(job);assert.equal(f.ws.state(f.s.root).proposals.length,1);
 assert.equal(f.s.task(job.taskId).status,'active');assert.equal(f.saved(job).explicitResume,false);
 assert.equal(json(f.s.resolve('.orchestrator/state.json')).enabled,false);assert.deepEqual(json(f.s.resolve('.orchestrator/pipeline.json')),before.pipeline);
});
for(const paths of [['files/code/b.txt'],[]])test('revoke replaces grants without union: '+JSON.stringify(paths),t=>{
 const f=fixture(t),job=f.worker(f.task(['files/code/a.txt','files/code/b.txt']));f.update(job,paths);
 assert.deepEqual(f.saved(job).workspaceWritePaths,paths);assert.deepEqual(f.ws.currentScope(f.s.root,job).writePaths,paths);
 f.write(job,'a','revoked bytes');const before=preserved(f,job);const p=f.preview(job);
 assert.equal(p.canApply,false);assert.match(p.blocked.join(';'),/вне writePaths/);assert.throws(()=>f.apply(job,p),/writePaths/);
 assert.equal(f.ws.state(f.s.root).proposals.length,0);assert.equal(f.s.task(job.taskId).status,before.task.status);
 assert.equal(fs.readFileSync(path.join(job.workspacePath,'files/code/a.txt'),'utf8'),'revoked bytes');
});
test('readPaths alone never grants writes, including committed forbidden delta',t=>{
 const f=fixture(t),job=f.worker();f.write(job,'read','forbidden');
 git(job.workspacePath,['add','--all']);git(job.workspacePath,['commit','-m','Forbidden fixture delta']);
 const head=git(job.workspacePath,['rev-parse','HEAD']);
 assert.throws(()=>f.ws.finish(f.s.root,job),/вне writePaths/);
 assert.equal(git(job.workspacePath,['rev-parse','HEAD']),head);assert.equal(f.ws.state(f.s.root).proposals.length,0);
 assert.equal(f.s.text('files/code/read.txt'),'READ');assert.equal(fs.readFileSync(path.join(job.workspacePath,'files/code/read.txt'),'utf8'),'forbidden');
});
for(const mutate of [
 f=>{f.work.approvedHash='0'.repeat(64);f.savePipeline();},
 f=>{atomic(f.s.resolve(f.work.specDir+'/spec.md'),'Changed approved specification with enough characters to remain valid.');},
 (f,j)=>{const a=f.s.task(j.taskId);f.s.saveTask({id:a.id,revision:a.revision,execution:{...a.execution,authority:'documentary',writePaths:['notes/tasks/'+a.id]}});},
 (f,j)=>{j.projectId=randomUUID();f.saveQueue();},
 (f,j)=>{j.workId=randomUUID();f.saveQueue();},
 (f,j)=>{j.taskId=randomUUID();f.saveQueue();},
 (f,j)=>{f.queue.jobs.push({...j,id:randomUUID()});f.saveQueue();},
 (f,j)=>{f.queue.jobs=[];f.saveQueue();}
])test('authoritative binding or approval mutation fails closed '+mutate.toString().slice(0,75),t=>{
 const f=fixture(t),job=f.worker();f.write(job,'a','kept');mutate(f,job);
 assert.throws(()=>f.ws.finish(f.s.root,job));assert.equal(f.ws.state(f.s.root).proposals.length,0);
 assert.equal(fs.readFileSync(path.join(job.workspacePath,'files/code/a.txt'),'utf8'),'kept');assert.equal(f.s.text('files/code/a.txt'),'A');
});
test('forged worker binding and stale revision token cannot publish',t=>{
 const f=fixture(t),job=f.worker(),token=f.ws.currentScope(f.s.root,job).token;
 assert.throws(()=>f.ws.finish(f.s.root,{...job,id:randomUUID()}));assert.throws(()=>f.ws.finish(f.s.root,{...job,workspaceBase:'wrong'}));
 f.update(job,['files/code/a.txt']);f.write(job,'a','new');
 assert.throws(()=>f.ws.finish(f.s.root,job,{expectedToken:token}),/revision/);assert.equal(f.ws.state(f.s.root).proposals.length,0);
});
for(const value of ['../escape','files/../escape','/absolute','files\\escape','files/a:ads','files/a.','files/a ','files/CON','files/com1.txt','.history/x','tasks/a','files/.reviews/a','files/imported-chat/a','files/a\nb']){
 test('reject unsafe grant '+JSON.stringify(value),()=>assert.throws(()=>sync.safeScope(value)));
}
test('symlink grant is rejected and outside bytes stay unchanged',t=>{
 const f=fixture(t),job=f.worker();const outside=path.join(path.dirname(f.s.root),'outside');fs.mkdirSync(outside);atomic(path.join(outside,'a'),'outside');
 const sentinel=path.join(outside,'a'),bytes=fs.readFileSync(sentinel),hash=createHash('sha256').update(bytes).digest('hex');
 const link=path.join(job.workspacePath,'files/code/link');let created=false;
 try{
  fs.symlinkSync(outside,link,process.platform==='win32'?'junction':'dir');created=true;
  f.update(job,['files/code/link']);assert.deepEqual(f.saved(job).workspaceWritePaths,[]);assert.match(f.saved(job).workspaceScopeError,/Ссылки/);
  assert.throws(()=>f.ws.finish(f.s.root,job),/Ссылки/);assert.equal(fs.readFileSync(sentinel,'utf8'),'outside');
 }finally{
  // Remove only this disposable link; never recurse or follow its target.
  if(created){
   assert.equal(fs.lstatSync(link).isSymbolicLink(),true);
   try{fs.unlinkSync(link);}catch(error){
    if(process.platform!=='win32'||!['EPERM','EISDIR','EACCES'].includes(error.code))throw error;
    fs.rmdirSync(link);
   }
  }
  assert.deepEqual(fs.readFileSync(sentinel),bytes);
  assert.equal(createHash('sha256').update(fs.readFileSync(sentinel)).digest('hex'),hash);
 }
 assert.equal(fs.existsSync(link),false);
});
test('task save rollback restores task and grant snapshot on snapshot failure',t=>{
 const f=fixture(t),job=f.worker(),before=f.s.task(job.taskId),queue=json(f.s.resolve('.orchestrator/state.json'));
 const db=require('../lib/sqlite-store.cjs'),original=db.write;
 const stub=t.mock.method(db,'write',function(file,...args){if(file===f.s.resolve('.orchestrator/state.json'))throw Error('snapshot fault');return original.call(this,file,...args);});
 assert.throws(()=>f.update(job,[]),/snapshot fault/);stub.mock.restore();
 assert.deepEqual(f.s.task(job.taskId),before);assert.deepEqual(json(f.s.resolve('.orchestrator/state.json')),queue);
});
test('stale orchestrator cache cannot resurrect revoked grants',t=>{
 const f=fixture(t),job=f.worker(),{Orchestrator}=require('../lib/orchestrator.cjs');
 const team=new Orchestrator({store:()=>f.s,changed:()=>{},active:()=>false});t.after(()=>team.close());
 const stale=JSON.parse(JSON.stringify(f.queue));team.projects.set(f.s.root,stale);
 f.update(job,[]);assert.deepEqual(f.saved(job).workspaceWritePaths,[]);team.save(f.s.root);
 assert.deepEqual(f.saved(job).workspaceWritePaths,[]);assert.deepEqual(stale.jobs[0].plan.writePaths,[]);
});
test('scope revision changes during finish roll back snapshot and never publish',t=>{
 const f=fixture(t),job=f.worker();f.write(job,'a','retained');const before=f.s.task(job.taskId),original=f.ws.currentScope.bind(f.ws);let count=0;
 t.mock.method(f.ws,'currentScope',(root,j,opts)=>{if(++count===2)f.update(job,[]);return original(root,j,opts);});
 assert.throws(()=>f.ws.finish(f.s.root,job),/revision/);
 assert.equal(f.ws.state(f.s.root).proposals.length,0);assert.deepEqual(f.s.task(job.taskId),before);assert.equal(fs.readFileSync(path.join(job.workspacePath,'files/code/a.txt'),'utf8'),'retained');
});
for(const status of ['queued','starting','running','cancelling','cancelled','paused'])test('persisted '+status+' cannot recover or resume',t=>{
 const f=fixture(t),job=f.worker();job.status=status;f.saveQueue();const before=preserved(f,job);
 assert.throws(()=>f.preview(job));assert.deepEqual(preserved(f,job),before);
});
for(const flag of ['suspended','work-paused','decision','reviewer','followUp','cancellation','resolution','neighbor'])test('recovery gate '+flag,t=>{
 const f=fixture(t),job=f.worker();
 if(flag==='suspended')f.pipeline.suspended=true;
 if(flag==='work-paused')f.work.status='paused';
 if(flag==='decision')f.pipeline.decisions.push({id:randomUUID(),status:'open',workId:f.work.id});
 if(flag==='reviewer')job.reviewId=randomUUID();
 if(flag==='followUp')job.followUp=true;
 if(flag==='cancellation')job.cancellation={requestId:randomUUID()};
 if(flag==='resolution')job.resolutionId=randomUUID();
 if(flag==='neighbor')f.queue.jobs.push({id:randomUUID(),workId:f.work.id,status:'running'});
 f.savePipeline();f.saveQueue();const before=preserved(f,job);assert.throws(()=>f.preview(job));assert.deepEqual(preserved(f,job),before);
});
for(const change of ['revision','grants','approval','attempt','status','head','staging-head','index','untracked','content','journal','proposal'])test('preview token invalidated by '+change,t=>{
 const f=fixture(t),job=f.worker();f.write(job,'a','first');const p=f.preview(job),goal=f.ws.goal(f.s.root,f.work.id);
 if(change==='revision')f.update(job,['files/code/a.txt']);
 if(change==='grants')f.update(job,[]);
 if(change==='approval'){f.work.approvedHash='0'.repeat(64);f.savePipeline();}
 if(change==='attempt'){job.attemptId=randomUUID();f.saveQueue();}
 if(change==='status'){job.status='failed';f.saveQueue();}
 if(change==='head')git(job.workspacePath,['commit','--allow-empty','-m','New HEAD']);
 if(change==='staging-head')git(goal.path,['commit','--allow-empty','-m','New staging HEAD']);
 if(change==='index')git(job.workspacePath,['add','--all']);
 if(change==='untracked')f.write(job,'new','extra');
 if(change==='content')f.write(job,'a','second');
 if(change==='journal')atomic(f.ws.publicationFile(goal),{status:'failed',workerId:'other'});
 if(change==='proposal'){const st=f.ws.state(f.s.root);st.proposals.push({workerId:job.id,workId:f.work.id,status:'staged',commit:'missing',paths:[]});f.ws.save(f.s.root,st);}
 assert.throws(()=>f.apply(job,p));assert.equal(f.s.task(job.taskId).status,'active');assert.equal(f.s.text('files/code/a.txt'),'A');
});
test('deletion and both rename sides stay in preview, forbidden destination prevents publication',t=>{
 const f=fixture(t),job=f.worker();fs.renameSync(path.join(job.workspacePath,'files/code/a.txt'),path.join(job.workspacePath,'files/code/b.txt'));
 const p=f.preview(job);assert.deepEqual(p.changes.map(c=>c.path),['files/code/a.txt','files/code/b.txt']);assert.equal(p.changes[0].sha256,null);
 assert.equal(p.canApply,false);assert.throws(()=>f.apply(job,p));assert.equal(f.ws.state(f.s.root).proposals.length,0);
});
test('staged-only bytes cannot be silently discarded by git add during apply',t=>{
 const f=fixture(t),job=f.worker();f.write(job,'a','index-only');git(job.workspacePath,['add','--all']);f.write(job,'a','A');
 const p=f.preview(job);assert.equal(p.changes.length,1);assert.throws(()=>f.apply(job,p),/измен/);
 assert.equal(f.ws.state(f.s.root).proposals.length,0);assert.equal(f.s.text('files/code/a.txt'),'A');
});
test('content race inside finish after preview rejects publication',t=>{
 const f=fixture(t),job=f.worker();f.write(job,'a','first');const p=f.preview(job),original=f.ws.recoveryPreview.bind(f.ws);let calls=0;
 t.mock.method(f.ws,'recoveryPreview',(root,id)=>{const result=original(root,id);if(++calls===2)f.write(job,'a','raced');return result;});
 assert.throws(()=>f.apply(job,p),/измен/);assert.equal(f.ws.state(f.s.root).proposals.length,0);assert.equal(f.s.text('files/code/a.txt'),'A');
});
for(const status of ['pending','failed'])test(status+' publication blocks acceptance and goalStore without deleting evidence',t=>{
 const f=fixture(t),job=f.worker(),goal=f.ws.goal(f.s.root,f.work.id),journal={status,workerId:job.id,workId:f.work.id,scopeToken:'mismatch',paths:[]};
 atomic(f.ws.publicationFile(goal),journal);const before=fs.readFileSync(f.ws.publicationFile(goal));
 assert.throws(()=>f.ws.goalStore(f.s.root,f.work.id),/публикация/);assert.throws(()=>f.ws.integrate(f.s.root,f.work.id),/публикация/);assert.throws(()=>f.ws.assertIntegrated(f.s.root,f.work.id),/публикация/);
 assert.equal(f.preview(job).canApply,false);assert.deepEqual(fs.readFileSync(f.ws.publicationFile(goal)),before);
});
test('unpublished failed journal reconciles only matching scope and unchanged HEADs',t=>{
 const f=fixture(t),job=f.worker();f.write(job,'a','reconcile');const p=f.preview(job),goal=f.ws.goal(f.s.root,f.work.id);
 atomic(f.ws.publicationFile(goal),{status:'failed',workerId:job.id,workId:f.work.id,scopeToken:p.scopeToken,workerBefore:p.workerHead,stagingBefore:p.stagingHead,paths:p.changes.map(c=>c.path),createdAt:new Date().toISOString()});
 const next=f.preview(job);assert.equal(next.reconciliation,'not-published');assert.equal(next.canApply,true);f.apply(job,next);
 assert.equal(json(f.ws.publicationFile(goal)).status,'complete');assert.equal(f.ws.state(f.s.root).proposals.length,1);
});
test('published failed journal needs matching proposal; ambiguous HEAD advance remains blocked',t=>{
 const f=fixture(t),job=f.worker();f.write(job,'a','published');f.apply(job);
 const goal=f.ws.goal(f.s.root,f.work.id),journal=json(f.ws.publicationFile(goal));journal.status='failed';atomic(f.ws.publicationFile(goal),journal);
 const p=f.preview(job);assert.equal(p.reconciliation,'published');f.apply(job,p);assert.equal(f.ws.state(f.s.root).proposals.length,1);
 atomic(f.ws.publicationFile(goal),journal);git(job.workspacePath,['commit','--allow-empty','-m','Ambiguous']);
 assert.equal(f.preview(job).canApply,false);assert.equal(json(f.ws.publicationFile(goal)).status,'failed');
});
test('proposal save failure keeps source and failed marker, never task done',t=>{
 const f=fixture(t),job=f.worker();f.write(job,'a','retained');t.mock.method(f.ws,'save',()=>{throw Error('proposal save fault');});
 assert.throws(()=>f.ws.finish(f.s.root,job),/proposal save fault/);
 const goal=f.ws.goal(f.s.root,f.work.id);assert.equal(json(f.ws.publicationFile(goal)).status,'failed');
 assert.equal(f.ws.state(f.s.root).proposals.length,0);assert.equal(f.s.task(job.taskId).status,'active');
 assert.equal(fs.readFileSync(path.join(job.workspacePath,'files/code/a.txt'),'utf8'),'retained');assert.throws(()=>f.ws.integrate(f.s.root,f.work.id),/публикация/);
});
test('SQL COMMIT followed by projection failure is not runtime success and blocks acceptance',t=>{
 const f=fixture(t),job=f.worker();f.write(job,'a','sql retained');
 const original=fs.renameSync,projection=f.s.resolve('.orchestrator/workspaces.json');let hit=false;
 const stub=t.mock.method(fs,'renameSync',function(from,to){if(to===projection){hit=true;throw Error('projection fault');}return original.call(this,from,to);});
 assert.throws(()=>f.ws.finish(f.s.root,job),/projection fault/);stub.mock.restore();assert.equal(hit,true);
 const goal=f.ws.goal(f.s.root,f.work.id);assert.equal(json(f.ws.publicationFile(goal)).status,'failed');assert.equal(f.s.task(job.taskId).status,'active');
 assert.throws(()=>f.ws.assertIntegrated(f.s.root,f.work.id),/публикация/);assert.equal(f.s.text('files/code/a.txt'),'A');
 assert.equal(fs.readFileSync(path.join(job.workspacePath,'files/code/a.txt'),'utf8'),'sql retained');
});
test('receipt failure is reported; new preview does not duplicate staged proposal',t=>{
 const f=fixture(t),job=f.worker();f.write(job,'a','receipt');const original=fs.renameSync;let hit=false;
 const stub=t.mock.method(fs,'renameSync',function(from,to){if(String(to).endsWith('recovery-'+job.id+'.json')){hit=true;throw Error('receipt fault');}return original.call(this,from,to);});
 assert.throws(()=>f.apply(job),/receipt fault/);stub.mock.restore();assert.equal(hit,true);
 assert.equal(f.ws.state(f.s.root).proposals.length,1);assert.equal(f.s.task(job.taskId).status,'active');
 f.apply(job);assert.equal(f.ws.state(f.s.root).proposals.length,1);
});
test('merge conflict blocks recovery; ordinary resolution retains status semantics',t=>{
 const f=fixture(t),a=f.worker(),b=f.worker();f.write(a,'a','first\n');f.write(b,'a','second\n');
 f.ws.finish(f.s.root,a);assert.throws(()=>f.ws.finish(f.s.root,b),/Конфликт/);
 const p=f.preview(b);assert.equal(p.canApply,false);assert.throws(()=>f.apply(b,p),/конфликт/);
 const task=f.ws.beginResolution(f.s.root,f.work.id,b.id),resolution=f.worker(task);
 assert.throws(()=>f.preview(resolution),/resolution/);f.write(resolution,'a','combined\n');
 f.ws.finish(f.s.root,resolution);
 assert.equal(f.ws.goal(f.s.root,f.work.id).resolution.status,'done');assert.equal(f.s.task(b.taskId).status,'done');
 assert.equal(f.ws.state(f.s.root).proposals.filter(p=>p.status==='conflict').length,0);
 assert.equal(f.s.text('files/code/a.txt'),'A');assert.equal(f.ws.goalStore(f.s.root,f.work.id).text('files/code/a.txt'),'combined\n');
});
test('filesystem lock precedes SQLite transaction and nested saveTask reuses it',t=>{
 const f=fixture(t),db=require('../lib/sqlite-store.cjs'),original=db.transaction;let observations=0;
 t.mock.method(db,'transaction',function(root,fn){assert.equal(fs.existsSync(f.s.resolve('.history/write.lock')),true);observations++;return original(root,fn);});
 f.s.transaction(()=>f.task());assert.ok(observations>0);assert.equal(fs.existsSync(f.s.resolve('.history/write.lock')),false);
});

test('journal persistence failure cannot silently publish or complete task',t=>{
 const f=fixture(t),job=f.worker();f.write(job,'a','journal retained');const goal=f.ws.goal(f.s.root,f.work.id),head=git(job.workspacePath,['rev-parse','HEAD']);
 const original=fs.renameSync;let faults=0;
 const stub=t.mock.method(fs,'renameSync',function(from,to){if(to===f.ws.publicationFile(goal)){faults++;throw Error('journal fault');}return original.call(this,from,to);});
 assert.throws(()=>f.ws.finish(f.s.root,job),/journal fault/);stub.mock.restore();assert.ok(faults>0);
 assert.equal(git(job.workspacePath,['rev-parse','HEAD']),head);assert.equal(f.ws.state(f.s.root).proposals.length,0);
 assert.equal(f.s.task(job.taskId).status,'active');assert.equal(fs.readFileSync(path.join(job.workspacePath,'files/code/a.txt'),'utf8'),'journal retained');
});
test('unmerged index is blocked even when all paths are granted',t=>{
 const f=fixture(t),a=f.worker(),b=f.worker();f.write(a,'a','first\n');f.write(b,'a','second\n');
 git(a.workspacePath,['add','--all']);git(a.workspacePath,['commit','-m','First']);
 git(b.workspacePath,['add','--all']);git(b.workspacePath,['commit','-m','Second']);
 assert.throws(()=>git(a.workspacePath,['merge','--no-edit',git(b.workspacePath,['rev-parse','HEAD'])]));
 assert.ok(git(a.workspacePath,['ls-files','--unmerged','-z']));
 const p=f.preview(a);assert.equal(p.canApply,false);assert.match(p.blocked.join(';'),/неразрешённый конфликт/);
 assert.throws(()=>f.apply(a,p));assert.equal(f.ws.state(f.s.root).proposals.length,0);
});
test('index mode-only change invalidates prior dry-run token',t=>{
 const f=fixture(t),job=f.worker();f.write(job,'a','mode');const p=f.preview(job);
 git(job.workspacePath,['update-index','--chmod=+x','files/code/a.txt']);
 assert.throws(()=>f.apply(job,p),/snapshot/);assert.equal(f.ws.state(f.s.root).proposals.length,0);
});
test('failed journal from old task revision or another worker is never reconciled',t=>{
 const f=fixture(t),job=f.worker();f.write(job,'a','kept');const p=f.preview(job),goal=f.ws.goal(f.s.root,f.work.id);
 const journal={status:'failed',workerId:job.id,workId:f.work.id,scopeToken:p.scopeToken,workerBefore:p.workerHead,stagingBefore:p.stagingHead,paths:['files/code/a.txt'],createdAt:new Date().toISOString()};
 atomic(f.ws.publicationFile(goal),journal);f.update(job,['files/code/a.txt']);
 assert.equal(f.preview(job).canApply,false);assert.deepEqual(json(f.ws.publicationFile(goal)),journal);
 journal.scopeToken=f.ws.currentScope(f.s.root,job).token;journal.workerId=randomUUID();atomic(f.ws.publicationFile(goal),journal);
 assert.equal(f.preview(job).canApply,false);assert.equal(f.s.text('files/code/a.txt'),'A');
});

test('finish snapshot write failure rolls back before committing Git or proposals',t=>{
 const f=fixture(t),job=f.worker();f.write(job,'a','snapshot retained');const before=preserved(f,job);
 const db=require('../lib/sqlite-store.cjs'),original=db.write;
 const stub=t.mock.method(db,'write',function(file,...args){if(file===f.s.resolve('.orchestrator/state.json'))throw Error('finish snapshot fault');return original.call(this,file,...args);});
 assert.throws(()=>f.ws.finish(f.s.root,job),/finish snapshot fault/);stub.mock.restore();
 assert.deepEqual(preserved(f,job),before);assert.equal(fs.readFileSync(path.join(job.workspacePath,'files/code/a.txt'),'utf8'),'snapshot retained');
});
test('successful receipt cannot replay after subsequent worker content change',t=>{
 const f=fixture(t),job=f.worker();f.write(job,'a','first');const p=f.preview(job);f.apply(job,p);f.write(job,'a','second');
 assert.throws(()=>f.apply(job,p),/snapshot/);assert.equal(f.ws.state(f.s.root).proposals.length,1);
 assert.equal(fs.readFileSync(path.join(job.workspacePath,'files/code/a.txt'),'utf8'),'second');assert.equal(f.s.task(job.taskId).status,'active');
});

function eolFixture(t,eol){
 const f=fixture(t),relative='files/code/x.cmd',initial='@echo off\necho baseline\n',normalized='@echo off\necho changed\n';
 atomic(f.s.resolve('files/code/.gitattributes'),'*.cmd text eol='+eol+'\n');
 atomic(f.s.resolve(relative),initial);
 atomic(f.s.resolve('files/code/expected.txt'),normalized);
 const job=f.worker(f.task([relative])),file=path.join(job.workspacePath,relative);
 const raw=eol==='crlf'?normalized.replaceAll('\n','\r\n'):normalized;
 fs.writeFileSync(file,raw);
 const expectedBlob=git(job.workspacePath,['hash-object','--no-filters','--','files/code/expected.txt']);
 return {f,job,relative,file,initial,normalized,raw,expectedBlob};
}
for(const eol of ['crlf','lf'])test('recovery normalizes '+eol+' Git blob and retains raw SHA, task and idempotence',t=>{
 const {f,job,relative,file,initial,raw,expectedBlob}=eolFixture(t,eol),before=preserved(f,job);
 const indexFile=path.join(git(job.workspacePath,['rev-parse','--absolute-git-dir']),'index'),index=fs.readFileSync(indexFile);
 const p=f.preview(job);assert.equal(p.canApply,true);assert.equal(p.changes.length,1);
 assert.equal(p.changes[0].path,relative);assert.equal(p.changes[0].blob,expectedBlob);
 assert.equal(p.changes[0].sha256,createHash('sha256').update(raw).digest('hex'));
 const rawBlob=git(job.workspacePath,['hash-object','--no-filters','--',file]);
 if(eol==='crlf')assert.notEqual(p.changes[0].blob,rawBlob);else assert.equal(p.changes[0].blob,rawBlob);
 assert.deepEqual(preserved(f,job),before);assert.deepEqual(fs.readFileSync(indexFile),index);
 const result=f.apply(job,p),goal=f.ws.goal(f.s.root,f.work.id);
 assert.equal(result.taskStatus,'active');assert.equal(result.resumed,false);assert.equal(result.integrated,false);
 assert.equal(git(job.workspacePath,['rev-parse','HEAD:'+relative]),expectedBlob);
 assert.equal(git(goal.path,['rev-parse','HEAD:'+relative]),expectedBlob);
 assert.equal(fs.readFileSync(file,'utf8'),raw);assert.equal(f.s.text(relative),initial);
 const after=preserved(f,job);assert.equal(f.apply(job,p).repeated,true);assert.deepEqual(preserved(f,job),after);
 assert.equal(f.ws.state(f.s.root).proposals.length,1);
});
test('raw CRLF to LF change invalidates token even with identical normalized blob',t=>{
 const {f,job,file,normalized,expectedBlob}=eolFixture(t,'crlf'),p=f.preview(job);
 fs.writeFileSync(file,normalized);
 const next=f.preview(job);assert.equal(next.changes[0].blob,expectedBlob);assert.equal(p.changes[0].blob,expectedBlob);
 assert.notEqual(next.changes[0].sha256,p.changes[0].sha256);assert.notEqual(next.token,p.token);
 assert.throws(()=>f.apply(job,p),/snapshot/);assert.equal(f.ws.state(f.s.root).proposals.length,0);
 assert.equal(f.s.task(job.taskId).status,'active');assert.equal(fs.readFileSync(file,'utf8'),normalized);
});
test('raw EOL race after internal preview fails even when staged blob matches',t=>{
 const {f,job,file,normalized,expectedBlob}=eolFixture(t,'crlf'),p=f.preview(job),original=f.ws.recoveryPreview.bind(f.ws);
 const head=git(job.workspacePath,['rev-parse','HEAD']);let calls=0;
 t.mock.method(f.ws,'recoveryPreview',(root,id)=>{
  const result=original(root,id);if(++calls===2)fs.writeFileSync(file,normalized);return result;
 });
 assert.throws(()=>f.apply(job,p),/Рабочий файл изменился после dry-run/);
 assert.equal(git(job.workspacePath,['rev-parse',':files/code/x.cmd']),expectedBlob);
 assert.equal(git(job.workspacePath,['rev-parse','HEAD']),head);
 assert.equal(f.ws.state(f.s.root).proposals.length,0);assert.equal(f.s.task(job.taskId).status,'active');
 assert.equal(fs.readFileSync(file,'utf8'),normalized);
});
test('recovery normalization does not permit configured custom clean filters',t=>{
 const {f,job}=eolFixture(t,'crlf'),p=f.preview(job);
 git(job.workspacePath,['config','filter.recovery-test.clean','forbidden-recovery-filter']);
 assert.throws(()=>f.preview(job),/Git-фильтры/);assert.throws(()=>f.apply(job,p),/Git-фильтры/);
 assert.equal(f.ws.state(f.s.root).proposals.length,0);assert.equal(f.s.task(job.taskId).status,'active');
});

test('closed work revokes cached grants without reopening historical task trees',t=>{
 const base=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'pd-expired-'));
 t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const s=new Store(path.join(base,'p'));s.create('history');
 const works=['done','paused','superseded','cancelled'].map(status=>({id:randomUUID(),status}));
 atomic(s.resolve('.orchestrator/pipeline.json'),{works});
 const jobs=works.map(w=>({id:randomUUID(),workId:w.id,workspacePath:'worker',workspaceScope:{token:'stale'},workspaceWritePaths:['files/a'],plan:{writePaths:['files/a']}}));
 let reads=0;s.task=()=>{reads++;throw Error('retired');};
 sync.refreshJobs(s,jobs);
 assert.equal(reads,0);
 for(const j of jobs){assert.deepEqual(j.workspaceWritePaths,[]);assert.deepEqual(j.plan.writePaths,[]);assert.equal(j.workspaceScope,null);}
});

test('preview detects equal size edits despite stale index shortcuts',t=>{
 const f=fixture(t),job=f.worker(),relative='files/code/b.txt';
 git(job.workspacePath,['update-index','--assume-unchanged',relative]);
 const before=git(job.workspacePath,['ls-files','-v',relative]);
 f.write(job,'b','X');
 const p=f.preview(job);assert.equal(p.canApply,false);
 assert.ok(p.changes.some(c=>c.path===relative&&c.error));
 assert.equal(git(job.workspacePath,['ls-files','-v',relative]),before);
});
