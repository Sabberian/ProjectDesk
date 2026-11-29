const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Store}=require('../lib/store.cjs');
const {SpecKit}=require('../lib/spec-kit.cjs');
const {Pipeline}=require('../lib/pipeline.cjs');

function setup(t,deliver=async()=>{}) {
 const directory=fs.mkdtempSync(path.join(os.tmpdir(),'desk-pipeline-'));
 const store=new Store(path.join(directory,'project'));store.create('Pipeline');
 const kit=new SpecKit();
 const pipeline=new Pipeline({store:()=>store,changed:()=>{},deliver,specHash:(_root,work)=>kit.hash(store,work),
   reviewEvidence:(_root,work)=>['report.md','review.md'].every(file=>kit.read(store,work,file).text.length>=50)});
 t.after(()=>fs.rmSync(directory,{recursive:true,force:true}));
 return {store,kit,pipeline,root:store.root};
}

test('official scaffold preserves user files and parallel specs have separate approval hashes',async t=>{
 const f=setup(t);f.kit.ensure(f.store);
 const constitution=f.store.resolve('.specify/memory/constitution.md');
 fs.writeFileSync(constitution,'Мои правила');f.kit.ensure(f.store);
 assert.equal(fs.readFileSync(constitution,'utf8'),'Мои правила');
 assert.ok(f.kit.status(f.store).installed);
 const a=f.pipeline.createWork(f.root,{title:'First',goal:'Build A'}),b=f.pipeline.createWork(f.root,{title:'Second',goal:'Build B'});
 assert.notEqual(a.specDir,b.specDir);
 for(const file of ['spec.md','plan.md'])f.kit.write(f.store,a,file,'Detailed requirements and acceptance criteria. '.repeat(4),null);
 const decision=f.pipeline.request(f.root,{kind:'plan',workId:a.id,question:'Утвердить план?'});
 await f.pipeline.answer(f.root,decision.id,{answers:{answer:'Утвердить план'},action:'approve'});
 assert.doesNotThrow(()=>f.pipeline.assertApproved(f.root,a.id));
 assert.throws(()=>f.pipeline.assertApproved(f.root,b.id),/утверждение/);
 const previous=f.kit.read(f.store,a,'plan.md');
 f.kit.write(f.store,a,'plan.md',previous.text+' Changed scope.',previous.hash);
 assert.throws(()=>f.pipeline.assertApproved(f.root,a.id),/утверждение/);
 assert.throws(()=>f.kit.write(f.store,a,'../outside.md','x',null),/файл/);
 assert.throws(()=>f.kit.write(f.store,a,'plan.md','x',null),/изменился/);
});

test('a stale plan approval never approves a changed specification',async t=>{
 const f=setup(t),work=f.pipeline.createWork(f.root,{title:'A',goal:'Feature'});
 for(const file of ['spec.md','plan.md'])f.kit.write(f.store,work,file,'Acceptance and technical constraints. '.repeat(4),null);
 const decision=f.pipeline.request(f.root,{kind:'plan',workId:work.id,question:'Approve?'});
 const spec=f.kit.read(f.store,work,'spec.md');f.kit.write(f.store,work,'spec.md',spec.text+'New feature.',spec.hash);
 await assert.rejects(f.pipeline.answer(f.root,decision.id,{answers:{answer:'yes'},action:'approve'}),/изменился/);
 assert.equal(decision.status,'open');assert.equal(work.approvedHash,undefined);
});

test('supervisor inbox preserves new messages while an older batch is being processed',t=>{
 const f=setup(t);f.pipeline.resume(f.root);
 f.pipeline.enqueue(f.root,{id:'a',kind:'user',text:'First'});
 const batch=f.pipeline.pending(f.root);
 f.pipeline.enqueue(f.root,{id:'b',kind:'user',text:'Second'});
 f.pipeline.enqueue(f.root,{id:'a',kind:'user',text:'Duplicate'});
 f.pipeline.acknowledge(f.root,batch);
 assert.deepEqual(f.pipeline.pending(f.root).map(event=>event.id),['b']);
 f.pipeline.enqueue(f.root,{id:'a',kind:'user',text:'Repeated delivery'});
 assert.deepEqual(f.pipeline.pending(f.root).map(event=>event.id),['b']);
});

test('concurrent answers dispatch once and durable questions survive a restart',async t=>{
 let release,calls=0;
 const waiting=new Promise(resolve=>{release=resolve;});
 const f=setup(t,async()=>{calls++;await waiting;});
 const decision=f.pipeline.request(f.root,{question:'Choose?',options:[{label:'A'},{label:'B'}]});
 const first=f.pipeline.answer(f.root,decision.id,{answers:{answer:'A'}});
 await assert.rejects(f.pipeline.answer(f.root,decision.id,{answers:{answer:'B'}}),/отправляется/);
 release();await first;assert.equal(calls,1);
 const second=f.pipeline.request(f.root,{question:'Still waiting?'});
 const restored=new Pipeline({store:()=>f.store,changed:()=>{},deliver:async()=>{},specHash:()=>null});
 assert.equal(restored.snapshot(f.root).suspended,true);
 assert.equal(restored.snapshot(f.root).decisions[0].id,second.id);
 assert.equal(restored.snapshot(f.root).decisions.length,1);
});

test('a blocked direction does not stop continuation of another direction',t=>{
 const f=setup(t);f.pipeline.resume(f.root);
 const a=f.pipeline.createWork(f.root,{title:'A',goal:'One',kind:'general'});
 const b=f.pipeline.createWork(f.root,{title:'B',goal:'Two',kind:'general'});
 f.pipeline.request(f.root,{workId:a.id,question:'Need your decision?'});
 f.pipeline.afterSupervisor(f.root,[]);
 const next=f.pipeline.pending(f.root);
 assert.equal(next.length,1);assert.ok(next[0].text.includes(b.id));assert.ok(!next[0].text.includes(a.id));
 f.pipeline.acknowledge(f.root,next);
 f.pipeline.afterSupervisor(f.root,[{workId:b.id,status:'running'}]);
 assert.equal(f.pipeline.pending(f.root).length,0);
});

test('code completion requires a current approval, completed tasks, report and review',async t=>{
 const f=setup(t),work=f.pipeline.createWork(f.root,{title:'A',goal:'Implement feature'});
 assert.throws(()=>f.pipeline.updateWork(f.root,work.id,{phase:'implement'}),/утверждение/);
 for(const file of ['spec.md','plan.md'])f.kit.write(f.store,work,file,'Complete acceptance criteria and design. '.repeat(4),null);
 const decision=f.pipeline.request(f.root,{kind:'plan',workId:work.id,question:'Approve?'});
 await f.pipeline.answer(f.root,decision.id,{answers:{answer:'Approve'},action:'approve'});
 assert.throws(()=>f.pipeline.updateWork(f.root,work.id,{phase:'done',status:'done',summary:'Done'}),/report/);
 f.store.saveTask({title:'Implementation',workId:work.id,status:'done'});
 for(const file of ['report.md','review.md'])f.kit.write(f.store,work,file,'Verified changes and acceptance evidence. '.repeat(4),null);
 const result=f.pipeline.updateWork(f.root,work.id,{phase:'done',status:'done',summary:'Accepted'});
 assert.equal(result.status,'done');
});

test('customized template-shaped constitutions are never replaced on setup',t=>{
 const f=setup(t);
 const directory=f.store.resolve('.specify/memory');
 fs.mkdirSync(directory,{recursive:true});
 const original=fs.readFileSync(path.join(__dirname,'../assets/spec-kit/.specify/memory/constitution.md'),'utf8');
 const customized=original+'\nМоё важное правило проекта.\n';
 fs.writeFileSync(path.join(directory,'constitution.md'),customized);
 f.kit.ensure(f.store);
 assert.equal(fs.readFileSync(path.join(directory,'constitution.md'),'utf8'),customized);
});
test('pausing a review budget question pauses only its direction',async t=>{
 const f=setup(t),a=f.pipeline.createWork(f.root,{title:'Review A',goal:'Inspect output',kind:'general'}),b=f.pipeline.createWork(f.root,{title:'Review B',goal:'Continue other output',kind:'general'});
 const d=f.pipeline.request(f.root,{id:'review-budget-'+a.id+'-3',kind:'review-budget',workId:a.id,question:'Продолжить исправления?',options:[{label:'Продолжить исправления'},{label:'Оставить на паузе'}]});
 await f.pipeline.answer(f.root,d.id,{action:'answer',answers:{answer:'Оставить на паузе'}});assert.equal(f.pipeline.work(f.root,a.id).status,'paused');assert.equal(f.pipeline.work(f.root,b.id).status,'active');assert.equal(f.pipeline.state(f.root).suspended,false);
});
