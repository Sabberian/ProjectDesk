const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{randomUUID}=require('node:crypto');const {Store,atomic,json}=require('../lib/store.cjs'),{Workspaces,mapStore}=require('../lib/workspaces.cjs');
function setup(t){const base=fs.mkdtempSync(path.join(os.tmpdir(),'desk-worktree-')),s=new Store(path.join(base,'project'));s.create('test');atomic(s.resolve('files/code/a.txt'),'A');atomic(s.resolve('files/code/b.txt'),'B');const work={id:randomUUID(),kind:'code',status:'active',workflowMode:'light'},jobs=[];atomic(s.resolve('.orchestrator/pipeline.json'),{works:[work],decisions:[]});const ws=new Workspaces({store:()=>s,work:()=>work,jobs:()=>jobs,saveJobs:()=>atomic(s.resolve('.orchestrator/state.json'),{enabled:false,jobs}),changed:()=>{},enabled:()=>true});t.after(()=>require('./remove-git-fixture.cjs')(base));const task=(file,title)=>s.saveTask({title,workId:work.id,execution:{writePaths:[file]}});const prepare=ws.prepare.bind(ws);ws.prepare=(root,job,assigned)=>{Object.assign(job,{taskId:assigned.id,projectId:s.project().id,status:'waiting'});if(!jobs.includes(job))jobs.push(job);atomic(s.resolve('.orchestrator/state.json'),{enabled:false,jobs});return prepare(root,job,assigned);};return {s,ws,work,jobs,task};}
test('independent real Git worktrees stage parallel changes and integrate only on explicit acceptance',t=>{const f=setup(t),a=f.task('files/code/a.txt','A'),b=f.task('files/code/b.txt','B'),ja={id:randomUUID(),workId:f.work.id},jb={id:randomUUID(),workId:f.work.id};f.jobs.push(ja,jb);f.ws.prepare(f.s.root,ja,a);f.ws.prepare(f.s.root,jb,b);fs.writeFileSync(path.join(ja.workspacePath,'files/code/a.txt'),'AA');fs.writeFileSync(path.join(jb.workspacePath,'files/code/b.txt'),'BB');f.ws.finish(f.s.root,ja);f.ws.finish(f.s.root,jb);assert.equal(f.s.text('files/code/a.txt'),'A');assert.equal(f.ws.goalStore(f.s.root,f.work.id).text('files/code/a.txt'),'AA');assert.throws(()=>f.ws.assertIntegrated(f.s.root,f.work.id),/примите/);const result=f.ws.integrate(f.s.root,f.work.id);assert.equal(result.files,2);assert.equal(f.s.text('files/code/b.txt'),'BB');assert.doesNotThrow(()=>f.ws.assertIntegrated(f.s.root,f.work.id));});
test('external source edits and removals are never silently overwritten',t=>{const f=setup(t),a=f.task('files/code/a.txt','A'),job={id:randomUUID(),workId:f.work.id};f.ws.prepare(f.s.root,job,a);fs.unlinkSync(path.join(job.workspacePath,'files/code/a.txt'));f.ws.finish(f.s.root,job);assert.equal(f.ws.integrate(f.s.root,f.work.id).requiresDeletionApproval,true);assert.ok(fs.existsSync(f.s.resolve('files/code/a.txt')));fs.writeFileSync(f.s.resolve('files/code/a.txt'),'user edit');assert.throws(()=>f.ws.integrate(f.s.root,f.work.id,{allowDeletes:true}),/изменён после/);assert.equal(f.s.text('files/code/a.txt'),'user edit');});
test('conflicting proposals remain isolated and mappings keep metadata and evidence canonical',t=>{const f=setup(t),a=f.task('files/code/a.txt','A'),b=f.task('files/code/a.txt','B'),ja={id:randomUUID(),workId:f.work.id},jb={id:randomUUID(),workId:f.work.id};f.ws.prepare(f.s.root,ja,a);f.ws.prepare(f.s.root,jb,b);fs.writeFileSync(path.join(ja.workspacePath,'files/code/a.txt'),'one');fs.writeFileSync(path.join(jb.workspacePath,'files/code/a.txt'),'two');f.ws.finish(f.s.root,ja);assert.throws(()=>f.ws.finish(f.s.root,jb),/Конфликт/);assert.equal(f.s.text('files/code/a.txt'),'A');assert.throws(()=>f.ws.integrate(f.s.root,f.work.id),/конфликт/);const mapped=mapStore(new Store(f.s.root),f.ws.info(f.s.root,ja));assert.equal(mapped.task(a.id).id,a.id);assert.ok(mapped.resolve('files/code/a.txt').startsWith(ja.workspacePath));assert.ok(mapped.resolve('files/.reviews/evidence/test.txt').startsWith(f.s.root+path.sep+'files'));});
test('selective transfer pins the preview and preserves omitted conflicts',t=>{
 const {s,ws,work,task}=setup(t);
 const job={id:randomUUID(),workId:work.id};
 const proposal=task('files/code','Selected transfer');
 ws.prepare(s.root,job,proposal);
 for(const name of ['a','b'])fs.writeFileSync(path.join(job.workspacePath,'files/code',name+'.txt'),name+' changed');
 ws.finish(s.root,job);
 const goal=ws.goal(s.root,work.id);
 const extra='files/old-build.txt';
 fs.writeFileSync(path.join(goal.path,extra),'historic output');
 const git=(...args)=>require('node:child_process').execFileSync('git',['-C',goal.path,...args]);
 git('add',extra);
 git('commit','-m','Historical build output');
 const selected=['files/code/a.txt'];
 const before=ws.transferPreview(s.root,work.id);
 fs.writeFileSync(s.resolve('files/code/b.txt'),'user report');
 assert.throws(()=>ws.integrate(s.root,work.id,{selection:{paths:selected,token:before.token}}),/Обновите просмотр/);
 const preview=ws.transferPreview(s.root,work.id);
 assert.deepEqual(preview.files.find(f=>f.path===extra),{path:extra,outsideWorkspace:true});
 assert.throws(()=>ws.integrate(s.root,work.id,{selection:{paths:[extra],token:preview.token}}));
 assert(preview.files.find(f=>f.path==='files/code/b.txt').conflict);
 assert.throws(()=>ws.integrate(s.root,work.id,{selection:{paths:['files/code/b.txt'],token:preview.token}}),/конфликтующий/);
 const result=ws.integrate(s.root,work.id,{selection:{paths:selected,token:preview.token}});
 assert.equal(result.files,1);
 assert.equal(s.text(selected[0]),'a changed');
 assert.equal(s.text('files/code/b.txt'),'user report');
 assert.deepEqual(ws.goal(s.root,work.id).lastTransfer.retained,['files/code/b.txt',extra]);
 ws.assertIntegrated(s.root,work.id);
});

test('later plans cannot block an in-scope review fix or broaden the current checkout',t=>{
 const {s,ws,work,task}=setup(t);
 const job=()=>({id:randomUUID(),workId:work.id});
 ws.prepare(s.root,job(),task('files/code/a.txt','base'));
 const future=task('files/code/b.txt','planned later');
 const assignment=task('files/code/a.txt','correction');
 const current=job();
 ws.prepare(s.root,current,assignment);
 assert.equal(fs.readFileSync(path.join(current.workspacePath,'files/code/a.txt'),'utf8'),'A');
 assert.equal(fs.existsSync(path.join(current.workspacePath,'files/code/b.txt')),false);
 assert.throws(()=>ws.prepare(s.root,job(),future),/workspace_extend/);
 const read=s.saveTask({title:'outside read',workId:work.id,execution:{readPaths:['files/code/b.txt'],writePaths:['files/code/a.txt']}});
 assert.throws(()=>ws.prepare(s.root,job(),read),/workspace_extend/);
});

test('plan diagnoses note before dispatch and stages only a pinned read input',t=>{
 const {s,ws,work}=setup(t),source='notes/proof.md',writePaths=['files/code/a.txt'];
 atomic(s.resolve(source),'one');
 let task=s.saveTask({title:'Pinned',workId:work.id,execution:{readPaths:[source],writePaths}});
 assert.throws(()=>ws.preflight(s.root,work),/readPaths .*notes\/proof.md.*workspace_prepare_input/);
 const prepare=require('../lib/workspaces.cjs').prepareInput,request={taskId:task.id,source,mode:'preview'};
 const diff=prepare(s,request),dest=diff.readPaths.add;
 assert.equal(fs.existsSync(s.resolve(dest)),false);
 assert.throws(()=>prepare(s,{...request,source:'notes/private.txt'}));
 atomic(s.resolve(source),'two');
 assert.throws(()=>prepare(s,{...request,mode:'apply',sha256:diff.sha256}),/SHA/);
 atomic(s.resolve(source),'one');
 for(let i=0;i<2;i++)assert.deepEqual(prepare(s,{...request,mode:'apply',sha256:diff.sha256}),diff);
 assert.deepEqual(s.task(task.id).execution.readPaths,[source]);
 task=s.saveTask({...task,execution:{writePaths,readPaths:[dest]}});
 atomic(s.resolve(source),'newer');
 ws.preflight(s.root,work);
 const job={id:randomUUID(),workId:work.id};
 ws.prepare(s.root,job,task);
 assert.deepEqual(job.workspaceWritePaths,writePaths);
 assert.equal(fs.readFileSync(path.join(job.workspacePath,dest),'utf8'),'one');
 atomic(s.resolve(dest),'other');
 assert.throws(()=>ws.preflight(s.root,work),/SHA/);
 assert.throws(()=>ws.preflight(s.root,work,[{...task,execution:{writePaths:['Notes/unsafe.md']}}]),/writePaths .*Notes/);
});

test('role mismatch is caught or delegated to supervisor and recorded in the task before review',t=>{
 const {s,ws,work}=setup(t);
 let task=s.saveTask({title:'Diff',description:'requiredTools: workspace_integrate',workId:work.id,execution:{writePaths:['files/code/a.txt']}});
 assert.throws(()=>ws.preflight(s.root,work),/workspace_integrate/);
 task=s.saveTask({...task,description:'Обязательные инструменты: task_read, workspace_diff'});
 ws.preflight(s.root,work);
 const job={id:randomUUID(),workId:work.id};
 ws.prepare(s.root,job,task);
 fs.writeFileSync(path.join(job.workspacePath,'files/code/a.txt'),'updated');
 const proposal=ws.finish(s.root,job);
 assert.equal(s.task(task.id).comments.length,1);
 assert.ok(s.task(task.id).comments[0].text.includes(proposal.commit));
 assert.match(s.task(task.id).comments[0].text,/files\/code\/a.txt/);
 assert.equal(require('../lib/role-tools.cjs').allowed('worker').has('workspace_diff'),false);
});

test('fresh dispatch allowed only for already staged clean work missing a new pinned input',t=>{
 const {s,ws,work,task}=setup(t),job={id:randomUUID(),workId:work.id},a=task('files/code/a.txt','P4');
 ws.prepare(s.root,job,a);
 fs.writeFileSync(path.join(job.workspacePath,'files/code/a.txt'),'previous P4');
 ws.finish(s.root,job);
 const input='files/desk-inputs/'+require('crypto').createHash('sha256').update('evidence').digest('hex')+'.txt';
 atomic(s.resolve(input),'evidence');ws.extend(s.root,work.id,[input]);
 const b=s.saveTask({id:a.id,execution:{...a.execution,readPaths:[input]}});
 assert.throws(()=>ws.prepare(s.root,job,b),{code:'PD_REFRESH_STAGED_INPUT'});
 fs.writeFileSync(path.join(job.workspacePath,'files/code/a.txt'),'local');
 assert.throws(()=>ws.prepare(s.root,job,b),/SHA-256 worktree/);
 assert.equal(fs.readFileSync(path.join(job.workspacePath,'files/code/a.txt'),'utf8'),'local');
});
