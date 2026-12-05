const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{randomUUID}=require('node:crypto');const {Store,atomic,json}=require('../lib/store.cjs'),{Workspaces,mapStore}=require('../lib/workspaces.cjs');
function setup(t){const base=fs.mkdtempSync(path.join(os.tmpdir(),'desk-worktree-')),s=new Store(path.join(base,'project'));s.create('test');atomic(s.resolve('files/code/a.txt'),'A');atomic(s.resolve('files/code/b.txt'),'B');const work={id:randomUUID(),kind:'code'},jobs=[];const ws=new Workspaces({store:()=>s,work:()=>work,jobs:()=>jobs,saveJobs:()=>{},changed:()=>{},enabled:()=>true});t.after(()=>fs.rmSync(base,{recursive:true,force:true,maxRetries:5,retryDelay:100}));const task=(file,title)=>s.saveTask({title,workId:work.id,execution:{writePaths:[file]}});return {s,ws,work,jobs,task};}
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
 const selected=['files/code/a.txt'];
 const before=ws.transferPreview(s.root,work.id);
 fs.writeFileSync(s.resolve('files/code/b.txt'),'user report');
 assert.throws(()=>ws.integrate(s.root,work.id,{selection:{paths:selected,token:before.token}}),/Обновите просмотр/);
 const preview=ws.transferPreview(s.root,work.id);
 assert(preview.files.find(f=>f.path==='files/code/b.txt').conflict);
 assert.throws(()=>ws.integrate(s.root,work.id,{selection:{paths:['files/code/b.txt'],token:preview.token}}),/конфликтующий/);
 const result=ws.integrate(s.root,work.id,{selection:{paths:selected,token:preview.token}});
 assert.equal(result.files,1);
 assert.equal(s.text(selected[0]),'a changed');
 assert.equal(s.text('files/code/b.txt'),'user report');
 assert.deepEqual(ws.goal(s.root,work.id).lastTransfer.retained,['files/code/b.txt']);
 ws.assertIntegrated(s.root,work.id);
});
