const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{randomUUID}=require('node:crypto');
const {Store,atomic,json}=require('../lib/store.cjs'),{Workspaces,git}=require('../lib/workspaces.cjs'),backups=require('../lib/backups.cjs');
function setup(t){
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'desk-worktree-')),s=new Store(path.join(base,'p'));s.create('Milestones');
 const work={id:randomUUID(),kind:'code',status:'active',workflowMode:'standard',specDir:'specs/001-milestones'},jobs=[];
 for(const file of ['spec.md','plan.md'])atomic(s.resolve(work.specDir+'/'+file),'Approved deterministic milestones fixture: isolated conflict, snapshot and cleanup scenarios. '+file);
 work.approvedHash=require('../lib/spec-kit.cjs').SpecKit.prototype.hash(s,work);
 atomic(s.resolve('.orchestrator/pipeline.json'),{works:[work],decisions:[],suspended:false});
 const saveJobs=()=>atomic(s.resolve('.orchestrator/state.json'),{version:1,enabled:false,jobs});
 saveJobs();
 const ws=new Workspaces({store:()=>s,work:()=>work,jobs:()=>jobs,saveJobs,changed:()=>{},enabled:()=>true});
 t.after(()=>require('./remove-git-fixture.cjs')(base));
 s.writeArtifact('files/code/a.txt','A');s.writeArtifact('files/code/b.txt','B');
 return {base,s,work,jobs,ws,task:file=>s.saveTask({title:file,workId:work.id,execution:{writePaths:[file]}})};
}
test('conflict resolver preserves both proposals, leaves originals unchanged and stages a new result',t=>{const f=setup(t),a=f.task('files/code/a.txt'),b=f.task('files/code/a.txt'),ja={id:randomUUID(),taskId:a.id,workId:f.work.id,status:'done'},jb={id:randomUUID(),taskId:b.id,workId:f.work.id,status:'waiting'};f.jobs.push(ja,jb);f.ws.prepare(f.s.root,ja,a);f.ws.prepare(f.s.root,jb,b);fs.writeFileSync(path.join(ja.workspacePath,'files/code/a.txt'),'first');fs.writeFileSync(path.join(jb.workspacePath,'files/code/a.txt'),'second');f.ws.finish(f.s.root,ja);assert.throws(()=>f.ws.finish(f.s.root,jb),/Конфликт/);const task=f.ws.beginResolution(f.s.root,f.work.id,jb.id),job={id:randomUUID(),taskId:task.id,workId:f.work.id,status:'running'};f.jobs.push(job);f.ws.prepare(f.s.root,job,task);const journal=f.ws.publicationFile(f.ws.goal(f.s.root,f.work.id)),beforeJournal=fs.readFileSync(journal),beforeWorker=git(job.workspacePath,['rev-parse','HEAD']),beforeStaging=git(f.ws.goal(f.s.root,f.work.id).path,['rev-parse','HEAD']);assert.throws(()=>f.ws.finish(f.s.root,job),/маркеры/);assert.deepEqual(fs.readFileSync(journal),beforeJournal);assert.equal(git(job.workspacePath,['rev-parse','HEAD']),beforeWorker);assert.equal(git(f.ws.goal(f.s.root,f.work.id).path,['rev-parse','HEAD']),beforeStaging);fs.writeFileSync(path.join(job.workspacePath,'files/code/a.txt'),'first and second');f.ws.finish(f.s.root,job);assert.equal(f.s.text('files/code/a.txt'),'A');assert.equal(f.ws.state(f.s.root).proposals.find(p=>p.workerId===jb.id).status,'resolved');assert.equal(f.ws.goalStore(f.s.root,f.work.id).text('files/code/a.txt'),'first and second');assert.equal(jb.status,'done');assert.equal(f.ws.goal(f.s.root,f.work.id).status,'review');});
for(const hasStalePlan of [false,true])test(`full snapshot restores staged and dirty worktrees independently after the original directory moves (${hasStalePlan?'stale plan':'absent plan'})`,t=>{const f=setup(t),a=f.task('files/code/a.txt'),b=f.task('files/code/b.txt'),ja={id:randomUUID(),taskId:a.id,workId:f.work.id,status:'done'},jb={id:randomUUID(),taskId:b.id,workId:f.work.id,status:'paused'};f.jobs.push(ja,jb);f.ws.prepare(f.s.root,ja,a);f.ws.prepare(f.s.root,jb,b);fs.writeFileSync(path.join(ja.workspacePath,'files/code/a.txt'),'staged');f.ws.finish(f.s.root,ja);fs.writeFileSync(path.join(jb.workspacePath,'files/code/b.txt'),'not yet committed');// Persist and verify the exact pre-backup state; prepare need not create a plan.
const planSettings={authority:'implementation',memoryMB:512,cpu:1,gpuMemoryMB:0,exclusive:[],readPaths:['files/code']};
jb.reason='Manual pause retained across restore';
if(hasStalePlan)jb.plan={...planSettings,writePaths:['files/code/b.txt']};
else delete jb.plan;
jb.workspaceWritePaths=['files/code/b.txt'];
jb.workspaceScope={token:'stale-scope-before-restore'};
atomic(f.s.resolve('.orchestrator/state.json'),{version:1,enabled:false,jobs:f.jobs});
const savedWorker=json(f.s.resolve('.orchestrator/state.json')).jobs.find(j=>j.id===jb.id);
assert.equal(Object.hasOwn(savedWorker,'plan'),hasStalePlan);
if(hasStalePlan)assert.deepEqual(savedWorker.plan,{...planSettings,writePaths:['files/code/b.txt']});
assert.deepEqual(savedWorker.workspaceWritePaths,['files/code/b.txt']);
assert.deepEqual(savedWorker.workspaceScope,{token:'stale-scope-before-restore'});
const snap=f.s.createBackup(path.join(f.base,'backups'),'manual',()=>{},{full:true});assert.equal(backups.verify(snap.path).manifest.full,true);fs.renameSync(f.s.root,path.join(f.base,'original-moved'));const restored=backups.restore(snap.path,path.join(f.base,'restored')),s=new Store(restored.root),queue=json(s.resolve('.orchestrator/state.json')),ws=new Workspaces({store:()=>s,work:()=>f.work,jobs:()=>queue.jobs,saveJobs:()=>{},changed:()=>{},enabled:()=>true}),worker=queue.jobs.find(j=>j.id===jb.id);assert.notEqual(restored.id,ja.projectId);assert.equal(worker.projectId,restored.id);assert.equal(worker.workspaceScope,null);assert.deepEqual(worker.workspaceWritePaths,[]);assert.equal(Object.hasOwn(worker,'plan'),hasStalePlan);
if(hasStalePlan){assert.deepEqual(worker.plan.writePaths,[]);assert.deepEqual(worker.plan,{...planSettings,writePaths:[]});}
else assert.equal(worker.plan,undefined);
assert.equal(worker.reason,jb.reason);assert.equal(queue.enabled,false);assert.equal(worker.status,'paused');assert.equal(json(s.resolve('chats/runtime.json')).status,'paused');assert.equal(json(s.resolve('.orchestrator/pipeline.json')).suspended,false);assert.ok(worker.workspacePath.startsWith(restored.root));assert.ok(git(worker.workspacePath,['status','--porcelain']).includes('b.txt'));assert.equal(s.text('files/code/a.txt'),'A');ws.finish(s.root,worker);ws.integrate(s.root,f.work.id);assert.equal(s.text('files/code/a.txt'),'staged');assert.equal(s.text('files/code/b.txt'),'not yet committed');assert.equal(fs.readFileSync(path.join(f.base,'original-moved/files/code/a.txt'),'utf8'),'A');});
test('briefs retain sources, require user verification, become stale and keep context bounded',t=>{const f=setup(t),task=f.task('files/code/a.txt'),data={title:'Architecture decision',text:'A is the agreed implementation. '.repeat(100),kind:'decision',workId:f.work.id,sources:[{type:'file',path:'files/code/a.txt'},{type:'task',id:task.id}]};f.s.briefSave(data,'agent');let item=f.s.briefList().entries[0];assert.equal(item.status,'draft');f.s.briefVerify(item.path,item.hash);item=f.s.briefList().entries[0];assert.equal(item.status,'verified');assert.ok(JSON.stringify(f.s.contextPack({maxChars:1000})).length<=1000);assert.equal(f.s.search('Architecture decision').total,1);f.s.writeArtifact('files/code/a.txt','changed','utf8',f.s.fingerprint('files/code/a.txt'));assert.equal(f.s.briefList().entries[0].status,'stale');assert.equal(f.s.contextPack().records.length,0);assert.throws(()=>f.s.briefVerify(item.path,item.hash),/Источники изменились/);const approval=f.s.briefSave({...data,path:item.path,expectedHash:item.hash,text:'New AI summary'},'agent');assert.equal(approval.approvalRequired,true);assert.equal(f.s.briefList().entries[0].text,data.text);assert.throws(()=>f.s.briefSave({...data,sources:[{type:'file',path:'../secret'}]}),/вне проекта/);});

test('cleanup excludes dirty worktrees and removes only an unchanged accepted copy after full backup',async t=>{
 const f=setup(t),task=f.task('files/code/a.txt'),job={id:randomUUID(),taskId:task.id,workId:f.work.id,status:'done'};
 f.jobs.push(job);f.ws.prepare(f.s.root,job,task);
 const worktree=job.workspacePath,file=path.join(worktree,'files/code/a.txt');
 fs.writeFileSync(file,'accepted');f.ws.finish(f.s.root,job);f.ws.integrate(f.s.root,f.work.id);f.work.status='done';
 const {WorkspaceMaintenance}=require('../lib/workspace-maintenance.cjs'),backupsDir=path.join(f.base,'copies');
 const maintenance=new WorkspaceMaintenance({workspaces:f.ws,store:()=>f.s,backup:async()=>f.s.createBackup(backupsDir,'workspace-cleanup',()=>{},{full:true}),active:()=>false});
 const plan=maintenance.preview(f.s.root);assert.equal(plan.candidates.length,1);
 fs.writeFileSync(file,'dirty');
 await assert.rejects(maintenance.clean(f.s.root,plan.token),/изменились/);
 assert.equal(maintenance.preview(f.s.root).candidates.length,0);
 fs.writeFileSync(file,'accepted');
 const result=await maintenance.clean(f.s.root,maintenance.preview(f.s.root).token);
 assert.equal(result.removed,1);assert.ok(backups.verify(result.backup).manifest.full);
 assert.equal(fs.existsSync(worktree),false);assert.equal(f.s.text('files/code/a.txt'),'accepted');
 assert.equal(f.ws.goal(f.s.root,f.work.id).status,'archived');
});

test('restore rejects foreign job identity in a verified full snapshot',t=>{
 const f=setup(t),task=f.task('files/code/a.txt'),job={id:randomUUID(),taskId:task.id,workId:f.work.id,status:'paused'};
 f.jobs.push(job);f.ws.prepare(f.s.root,job,task);
 job.projectId=randomUUID();atomic(f.s.resolve('.orchestrator/state.json'),{version:1,enabled:false,jobs:f.jobs});
 // Explicit readonly Git object copy as well as the real worktree Git objects.
 const objectRel='files/readonly-git/.git/objects/aa/'+'b'.repeat(38),object=f.s.resolve(objectRel);
 fs.mkdirSync(path.dirname(object),{recursive:true});fs.writeFileSync(object,'readonly git object fixture');fs.chmodSync(object,0o444);
 const original=restoreFileEvidence(object);
 const snap=f.s.createBackup(path.join(f.base,'backups'),'manual',()=>{},{full:true});
 const backupObject=path.join(snap.path,'payload',objectRel),backupBefore=restoreFileEvidence(backupObject);
 assert.equal(backups.verify(snap.path).manifest.project.id,f.s.project().id);
 const parent=path.join(f.base,'restored');
 let refused;try{backups.restore(snap.path,parent);}catch(error){refused=error;}
 assert.match(refused?.message||'',/другому проекту/);assert.notEqual(refused?.code,'RESTORE_CLEANUP_FAILED');
 assert.deepEqual(restoreFileEvidence(object),original);assert.deepEqual(restoreFileEvidence(backupObject),backupBefore);
 assert.deepEqual(fs.readdirSync(parent),[]);
 assert.equal(json(f.s.resolve('.orchestrator/state.json')).jobs[0].projectId,job.projectId);
 assert.equal(f.s.text('files/code/a.txt'),'A');
});
test('restore rejects manifest identity differing from verified payload project',t=>{
 const f=setup(t),snap=f.s.createBackup(path.join(f.base,'backups'),'manual',()=>{},{full:true});
 const manifestFile=path.join(snap.path,'snapshot.json'),manifest=json(manifestFile);
 manifest.project.id=randomUUID();atomic(manifestFile,manifest);
 assert.equal(backups.verify(snap.path).manifest.project.id,manifest.project.id);
 const parent=path.join(f.base,'restored');
 assert.throws(()=>backups.restore(snap.path,parent),/Identity/);
 assert.deepEqual(fs.readdirSync(parent),[]);assert.equal(f.s.text('files/code/a.txt'),'A');
});
test('resolution publication failure remains blocked even after input is corrected',t=>{
 const f=setup(t),a=f.task('files/code/a.txt'),b=f.task('files/code/a.txt');
 const ja={id:randomUUID(),taskId:a.id,workId:f.work.id,status:'done'},jb={id:randomUUID(),taskId:b.id,workId:f.work.id,status:'waiting'};
 f.jobs.push(ja,jb);f.ws.prepare(f.s.root,ja,a);f.ws.prepare(f.s.root,jb,b);
 fs.writeFileSync(path.join(ja.workspacePath,'files/code/a.txt'),'first');
 fs.writeFileSync(path.join(jb.workspacePath,'files/code/a.txt'),'second');
 f.ws.finish(f.s.root,ja);assert.throws(()=>f.ws.finish(f.s.root,jb),/Конфликт/);
 const task=f.ws.beginResolution(f.s.root,f.work.id,jb.id),job={id:randomUUID(),taskId:task.id,workId:f.work.id,status:'running'};
 f.jobs.push(job);f.ws.prepare(f.s.root,job,task);
 fs.writeFileSync(path.join(job.workspacePath,'files/code/a.txt'),'combined');
 const goal=f.ws.goal(f.s.root,f.work.id),before=git(goal.path,['rev-parse','HEAD']);
 const stub=t.mock.method(f.ws,'save',()=>{throw Error('resolution publication fault');});
 assert.throws(()=>f.ws.finish(f.s.root,job),/resolution publication fault/);stub.mock.restore();
 assert.notEqual(git(goal.path,['rev-parse','HEAD']),before);
 const journal=f.ws.publicationFile(goal),bytes=fs.readFileSync(journal);
 assert.equal(json(journal).status,'failed');assert.equal(f.ws.goal(f.s.root,f.work.id).resolution.status,'working');
 fs.writeFileSync(path.join(job.workspacePath,'files/code/a.txt'),'corrected again');
 assert.throws(()=>f.ws.finish(f.s.root,job),/публикация/);
 assert.throws(()=>f.ws.goalStore(f.s.root,f.work.id),/публикация/);
 assert.throws(()=>f.ws.integrate(f.s.root,f.work.id),/публикация/);
 assert.deepEqual(fs.readFileSync(journal),bytes);assert.equal(f.s.text('files/code/a.txt'),'A');
 assert.equal(fs.readFileSync(path.join(job.workspacePath,'files/code/a.txt'),'utf8'),'corrected again');
});

function restoreFileEvidence(file){
 const stat=fs.statSync(file,{bigint:true});
 return {bytes:fs.readFileSync(file).toString('base64'),sha256:backups.digest(file),mode:String(stat.mode),dev:String(stat.dev),ino:String(stat.ino),nlink:String(stat.nlink)};
}
function foreignRestoreFixture(t){
 const f=setup(t);
 atomic(f.s.resolve('.orchestrator/state.json'),{version:1,enabled:false,jobs:[{id:randomUUID(),projectId:randomUUID(),status:'paused'}]});
 const snap=f.s.createBackup(path.join(f.base,'backups'),'manual',()=>{},{full:true});
 return {...f,snap,parent:path.join(f.base,'restored')};
}
function atRestoreEnd(f,action){
 return progress=>{if(progress.phase==='restore'&&progress.done===progress.total){
  const roots=fs.readdirSync(f.parent).filter(name=>name.startsWith('.restore-'));
  assert.equal(roots.length,1);action(path.join(f.parent,roots[0]));
 }};
}
function assertCleanupFailure(action,reason=/другому проекту/){
 let caught;try{action();}catch(error){caught=error;}
 assert.ok(caught instanceof AggregateError);assert.equal(caught.code,'RESTORE_CLEANUP_FAILED');
 assert.match(caught.message,reason);assert.match(caught.cause.message,reason);
 assert.equal(caught.errors[0],caught.cause);assert.equal(caught.errors[1],caught.cleanupError);
 assert.ok(caught.cleanupError.message);assert.ok(path.basename(caught.temporaryPath).startsWith('.restore-'));
 return caught;
}
test('restore cleanup retains original identity reason and injected cleanup failure',t=>{
 const f=foreignRestoreFixture(t),unlink=fs.unlinkSync;
 const injected=Object.assign(Error('injected restore cleanup denial'),{code:'EIO'});
 const stub=t.mock.method(fs,'unlinkSync',function(file,...args){
  if(String(file).startsWith(f.parent+path.sep))throw injected;
  return unlink.call(fs,file,...args);
 });
 try{
  const error=assertCleanupFailure(()=>backups.restore(f.snap.path,f.parent));
  assert.equal(error.cleanupError,injected);assert.match(error.message,/injected restore cleanup denial/);
  assert.equal(fs.existsSync(error.temporaryPath),true);
 }finally{stub.mock.restore();}
 assert.equal(backups.verify(f.snap.path).manifest.project.id,f.s.project().id);
});
for(const kind of ['junction','symlink','hardlink'])test('restore cleanup refuses '+kind+' without changing external bytes or attributes',t=>{
 const f=foreignRestoreFixture(t),external=path.join(f.base,'external'),sentinel=path.join(external,'sentinel');
 fs.mkdirSync(external);fs.writeFileSync(sentinel,'external sentinel');fs.chmodSync(sentinel,kind==='hardlink'?0o644:0o444);
 const before=restoreFileEvidence(sentinel);let link,linkedEvidence,unsupported;
 const progress=atRestoreEnd(f,root=>{
  link=kind==='junction'?path.join(root,'notes'):path.join(root,'files/code/a.txt');
  if(kind==='junction')fs.rmdirSync(link);else fs.unlinkSync(link);
  try{
   if(kind==='hardlink')fs.linkSync(sentinel,link);
   else fs.symlinkSync(kind==='junction'?external:sentinel,link,kind==='junction'?(process.platform==='win32'?'junction':'dir'):'file');
   linkedEvidence=restoreFileEvidence(sentinel);
  }catch(error){if(['EPERM','EACCES','ENOTSUP'].includes(error.code)){unsupported=error;throw error;}throw error;}
 });
 try{
  if(kind==='hardlink'){
   assertCleanupFailure(()=>backups.restore(f.snap.path,f.parent,progress));
  }else{
   // Unsupported symlink privileges are reported explicitly, never a PASS.
   let error;try{backups.restore(f.snap.path,f.parent,progress);}catch(e){error=e;}
   if(unsupported){t.skip(kind+' unavailable: '+unsupported.code);return;}
   assertCleanupFailure(()=>{throw error;});
  }
  assert.deepEqual(restoreFileEvidence(sentinel),linkedEvidence);
  assert.equal(fs.lstatSync(link).isSymbolicLink(),kind!=='hardlink');
 }finally{
  if(link&&fs.existsSync(link)){if(kind==='junction'&&process.platform==='win32')fs.rmdirSync(link);else fs.unlinkSync(link);}
  assert.deepEqual(restoreFileEvidence(sentinel),before);
 }
});
test('restore cleanup refuses a hardlink added to a tracked readonly copy',t=>{
 const f=foreignRestoreFixture(t),alias=path.join(f.base,'external-alias');let copied,before;
 try{
  const progress=atRestoreEnd(f,root=>{
   copied=path.join(root,'files/code/a.txt');fs.chmodSync(copied,0o444);fs.linkSync(copied,alias);before=restoreFileEvidence(alias);
  });
  assertCleanupFailure(()=>backups.restore(f.snap.path,f.parent,progress));
  assert.deepEqual(restoreFileEvidence(alias),before);assert.deepEqual(restoreFileEvidence(copied),before);
 }finally{if(fs.existsSync(alias)){fs.chmodSync(alias,0o644);fs.unlinkSync(alias);}}
});
test('restore cleanup refuses replaced owned directory and retains the original error',t=>{
 const f=foreignRestoreFixture(t);
 const error=assertCleanupFailure(()=>backups.restore(f.snap.path,f.parent,atRestoreEnd(f,root=>{
  fs.renameSync(path.join(root,'notes'),path.join(root,'original-notes'));fs.mkdirSync(path.join(root,'notes'));
 })));
 assert.match(error.cleanupError.message,/ownership\/identity/);
 assert.equal(fs.existsSync(path.join(error.temporaryPath,'original-notes')),true);
});
test('restore cleanup keeps callback error object when cleanup also fails',t=>{
 const f=foreignRestoreFixture(t),primary=Error('restore callback interrupted');
 const error=assertCleanupFailure(()=>backups.restore(f.snap.path,f.parent,atRestoreEnd(f,root=>{
  fs.writeFileSync(path.join(root,'unknown-file'),'not in ownership ledger');throw primary;
 })),/restore callback interrupted/);
 assert.equal(error.cause,primary);assert.match(error.cleanupError.message,/ownership\/identity/);
});
