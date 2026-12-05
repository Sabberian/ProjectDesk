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

test('completion time survives summary edits and is reset only by reopening',t=>{
 const f=setup(t),w=f.pipeline.createWork(f.root,{title:'Timing',goal:'Observe completion',kind:'general'});
 f.pipeline.updateWork(f.root,w.id,{status:'done',summary:'Finished'});const completed=w.completedAt;assert.ok(completed);
 f.pipeline.updateWork(f.root,w.id,{summary:'Clarified summary'});assert.equal(w.completedAt,completed);
 f.pipeline.updateWork(f.root,w.id,{status:'active'});assert.equal(w.completedAt,undefined);
 f.pipeline.updateWork(f.root,w.id,{status:'done'});assert.ok(w.completedAt);
 delete w.completedAt;f.pipeline.updateWork(f.root,w.id,{summary:'Legacy summary'});assert.equal(w.completedAt,undefined);
});

test('workflow choice affects new directions only and light mode still requires acceptance',t=>{
 const f=setup(t),legacy=f.pipeline.createWork(f.root,{title:'Legacy',goal:'Existing scope'});
 f.pipeline.workflowMode=()=> 'light';const light=f.pipeline.createWork(f.root,{title:'Small',goal:'Small change'});
 assert.equal(light.phase,'tasks');assert.doesNotThrow(()=>f.pipeline.assertApproved(f.root,light.id));
 assert.throws(()=>f.pipeline.assertApproved(f.root,legacy.id),/утверждение/);
 assert.throws(()=>f.pipeline.updateWork(f.root,light.id,{status:'done',phase:'done',summary:'claimed done'}),/выполненные задачи/);
 f.pipeline.workflowMode=()=> 'standard';const standard=f.pipeline.createWork(f.root,{title:'Standard',goal:'Feature'});
 assert.equal(standard.phase,'plan');assert.throws(()=>f.pipeline.assertApproved(f.root,standard.id),/утверждение/);
 assert.equal(light.workflowMode,'light');
});

test('processed events stay deduplicated after the bounded recent-ID cache rolls over',t=>{
 const f=setup(t);f.pipeline.resume(f.root);f.pipeline.enqueue(f.root,{id:'old-receipt',kind:'report',text:'done'});
 f.pipeline.acknowledge(f.root,f.pipeline.pending(f.root));f.pipeline.state(f.root).processed=[];f.pipeline.save(f.root);
 f.pipeline.enqueue(f.root,{id:'old-receipt',kind:'report',text:'replay'});assert.equal(f.pipeline.pending(f.root).length,0);
});

test('a stalled direction does not consume another direction continuation budget',t=>{
 const f=setup(t),a=f.pipeline.createWork(f.root,{title:'A',goal:'A'}),b=f.pipeline.createWork(f.root,{title:'B',goal:'B'});
 f.pipeline.resume(f.root);a.status=b.status='active';
 for(let i=0;i<5;i++){b.phase='stage-'+i;f.pipeline.afterSupervisor(f.root,[]);f.pipeline.acknowledge(f.root,f.pipeline.pending(f.root));}
 assert.equal(a.status,'waiting_user');assert.equal(b.status,'active');
 assert.equal(f.pipeline.state(f.root).decisions.filter(d=>d.status==='open').length,1);
 assert.equal(f.pipeline.state(f.root).decisions.find(d=>d.status==='open').workId,a.id);
});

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


test('pending cancellation holds the direction without consuming stalled-turn budget',t=>{
 const f=setup(t),work=f.pipeline.createWork(f.root,{title:'Pending cancellation',goal:'Wait for proof'});f.pipeline.resume(f.root);work.status='active';
 for(let i=0;i<6;i++)f.pipeline.afterSupervisor(f.root,[{id:'pending',workId:work.id,status:'cancelling'}]);
 assert.equal(f.pipeline.pending(f.root).length,0);assert.equal(f.pipeline.state(f.root).decisions.length,0);assert.equal(work.continuationAttempts||0,0);
});


test('technical delegation persists exact scope, revokes and never grants implementation approval',async t=>{
 const f=setup(t),work=f.pipeline.createWork(f.root,{title:'Delegated route',goal:'Choose a technical route'}),task=f.store.saveTask({title:'Preparation',workId:work.id,execution:{authority:'documentary'}}),input={workId:work.id,taskId:task.id,technicalScope:'Choose report layout',question:'Which layout?'};
 const decision=f.pipeline.request(f.root,input);await f.pipeline.answer(f.root,decision.id,{action:'delegate',answers:{answer:'Decide within scope'}});
 assert.equal(f.pipeline.request(f.root,input).status,'delegated');assert.throws(()=>f.pipeline.assertApproved(f.root,work.id),/утверждение/);
 const restored=new Pipeline({store:()=>f.store,changed:()=>{},deliver:async()=>{},specHash:(_root,w)=>f.kit.hash(f.store,w)});assert.equal(restored.request(f.root,input).sourceDecisionId,decision.id);
 const grant=restored.snapshot(f.root).delegations[0];assert.equal(grant.current,true);restored.revokeDelegation(f.root,grant.id);assert.equal(restored.request(f.root,input).status,'open');assert.equal(restored.snapshot(f.root).delegations[0].current,false);
});

test('scope expansion and task authority changes invalidate delegation; permissions cannot delegate',async t=>{
 const f=setup(t),work=f.pipeline.createWork(f.root,{title:'Scoped',goal:'Prepare'}),task=f.store.saveTask({title:'Preparation',workId:work.id,execution:{authority:'documentary'}}),input={workId:work.id,taskId:task.id,technicalScope:'Choose report layout',question:'Which layout?'};
 const decision=f.pipeline.request(f.root,input);await f.pipeline.answer(f.root,decision.id,{answers:{answer:'реши без моего вмешательства'}});assert.equal(f.pipeline.request(f.root,input).status,'delegated');
 assert.equal(f.pipeline.request(f.root,{...input,technicalScope:'Choose and install tools'}).status,'open');
 f.store.saveTask({id:task.id,execution:{writePaths:['files/product.js']}});assert.equal(f.pipeline.request(f.root,input).status,'open');assert.equal(f.pipeline.snapshot(f.root).delegations[0].current,false);
 assert.throws(()=>f.pipeline.request(f.root,{...input,kind:'plan'}),/техническому/);
 const normal=f.pipeline.request(f.root,{question:'Unscoped'});await assert.rejects(f.pipeline.answer(f.root,normal.id,{action:'delegate',answers:{answer:'delegate'}}),/не предлагает/);
});


test('delegation follows task scope edits without loading full task bodies or expiring on status updates',async t=>{
 const f=setup(t),work=f.pipeline.createWork(f.root,{title:'Scope',goal:'Scope'}),task=f.store.saveTask({title:'Docs',description:'Original scope',workId:work.id,execution:{authority:'documentary'}}),input={workId:work.id,technicalScope:'Report route',question:'Which route?'};
 const decision=f.pipeline.request(f.root,input);await f.pipeline.answer(f.root,decision.id,{action:'delegate',answers:{answer:'Decide'}});
 f.store.saveTask({id:task.id,status:'waiting'});assert.equal(f.pipeline.request(f.root,input).status,'delegated');
 const list=f.store.list.bind(f.store);f.store.list=folder=>{if(folder==='tasks')assert.fail('full task bodies loaded');return list(folder);};assert.equal(f.pipeline.snapshot(f.root).delegations[0].current,true);f.store.list=list;
 f.store.saveTask({id:task.id,description:'Expanded scope'});assert.equal(f.pipeline.request(f.root,input).status,'open');
});


test('answer and scoped delegation are durable before delivery; unknown effect is never replayed',async t=>{
 let calls=0;const f=setup(t,async()=>{calls++;throw Error('lost acknowledgement');}),work=f.pipeline.createWork(f.root,{title:'Scoped answer',goal:'Choose'}),decision=f.pipeline.request(f.root,{workId:work.id,technicalScope:'Choose report layout',question:'Which layout?'}),response={action:'delegate',answers:{answer:'Decide'}};
 await assert.rejects(f.pipeline.answer(f.root,decision.id,response),/lost acknowledgement/);assert.equal(decision.status,'answered');assert.equal(decision.answerDelivery.status,'unknown');assert.equal(f.pipeline.request(f.root,{workId:work.id,technicalScope:'Choose report layout',question:'Again?'}).status,'delegated');
 const restored=new Pipeline({store:()=>f.store,changed:()=>{},deliver:async()=>{calls++;},specHash:()=>null});await assert.rejects(restored.answer(f.root,decision.id,response),/не отправлен/);assert.equal(calls,1);assert.equal(restored.snapshot(f.root).decisions[0].answerDelivery.status,'unknown');
});


test('manual observation resolves uncertain delivery without replay or automatic resume',async t=>{
 let calls=0;const f=setup(t,async()=>{calls++;throw Error('unknown');}),decision=f.pipeline.request(f.root,{question:'Choose'});
 await assert.rejects(f.pipeline.answer(f.root,decision.id,{answers:{answer:'Chosen'}}),/unknown/);
 assert.throws(()=>f.pipeline.resolveAnswerDelivery(f.root,decision.id,'ok'),/Опишите/);
 const result=f.pipeline.resolveAnswerDelivery(f.root,decision.id,'Checked conversation and action log; no repeat needed');assert.equal(result.observedBy,'user');assert.equal(result.replayed,false);assert.equal(calls,1);assert.equal(f.pipeline.state(f.root).suspended,true);assert.equal(f.pipeline.snapshot(f.root).decisions.length,0);
});

test('status-only supervisor turns do not stall a live executor, but a missing executor exhausts the continuation budget',t=>{
 const f=setup(t),work=f.pipeline.createWork(f.root,{title:'Observe live executor',goal:'Wait for actual result'});f.pipeline.resume(f.root);
 for(let i=0;i<8;i++)f.pipeline.afterSupervisor(f.root,[{id:'worker',workId:work.id,status:'running'}]);assert.equal(f.pipeline.pending(f.root).length,0);assert.equal(f.pipeline.state(f.root).decisions.length,0);
 for(let i=0;i<5;i++){f.pipeline.afterSupervisor(f.root,[]);f.pipeline.acknowledge(f.root,f.pipeline.pending(f.root));}
 assert.equal(f.pipeline.state(f.root).decisions.filter(d=>d.recovery).length,1);assert.equal(work.status,'waiting_user');
});

test('native and addressed answers persist intent before delivery without resuming the supervisor queue',async t=>{
 let f;f=setup(t,async(_root,decision)=>{const saved=JSON.parse(fs.readFileSync(f.store.resolve('.orchestrator/pipeline.json'),'utf8')).decisions.find(d=>d.id===decision.id);assert.equal(saved.answerDelivery.status,'sending');assert.equal(saved.status,'answered');assert.equal(f.pipeline.state(f.root).suspended,true);});
 const native=f.pipeline.request(f.root,{native:true,question:'Native question'});await f.pipeline.answer(f.root,native.id,{answers:{answer:'Chosen'}});assert.equal(f.pipeline.state(f.root).suspended,true);
 const worker=f.pipeline.request(f.root,{session:f.root+'::worker:fixture',question:'Addressed question'});await f.pipeline.answer(f.root,worker.id,{answers:{answer:'Chosen'}});assert.equal(f.pipeline.state(f.root).suspended,true);
});
test('replacement preserves phase and approvals and refuses outstanding work or decisions',t=>{
 const {root,store,pipeline}=setup(t),w=pipeline.createWork(root,{title:'Legacy',goal:'Original code process'});
 pipeline.updateWork(root,w.id,{status:'paused'});
 const task=store.saveTask({title:'Original task',workId:w.id});
 assert.throws(()=>pipeline.supersedeWork(root,w.id,'Replacement delivered'),/незавершённая/);
 store.saveTask({id:task.id,status:'superseded'});
 pipeline.request(root,{workId:w.id,question:'Proceed?'});
 assert.throws(()=>pipeline.supersedeWork(root,w.id,'Replacement delivered'),/вопросы/);
 pipeline.state(root).decisions[0].status='expired';
 assert.throws(()=>pipeline.supersedeWork(root,w.id,' '),/Укажите/);
 const closed=pipeline.supersedeWork(root,w.id,'Replacement delivered');
 assert.equal(closed.status,'superseded');assert.equal(closed.phase,'specify');assert.equal(closed.approvedHash,undefined);
 assert.equal(pipeline.supersedeWork(root,w.id,closed.summary).completedAt,closed.completedAt);
 assert.throws(()=>pipeline.updateWork(root,w.id,{status:'active'}),/заменено/);
 assert.equal(JSON.parse(fs.readFileSync(store.resolve('.orchestrator/pipeline.json'))).works[0].status,'superseded');
});

test('answered stall stays quiet until a job or phase changes',async t=>{
 const f=setup(t),w=f.pipeline.createWork(f.root,{title:'Package',goal:'Check package',kind:'general'});
 f.pipeline.resume(f.root);
 const tick=jobs=>{f.pipeline.afterSupervisor(f.root,jobs);f.pipeline.acknowledge(f.root,f.pipeline.pending(f.root));};
 for(let i=0;i<5;i++)tick([]);
 const d=f.pipeline.state(f.root).decisions[0];
 await f.pipeline.answer(f.root,d.id,{answers:{answer:'Продолжить с уточнением плана'}});
 for(let i=0;i<12;i++)tick([]);
 assert.equal(f.pipeline.state(f.root).decisions.length,1);
 assert.ok(w.waitReason);
 tick([{id:'finished',workId:w.id,status:'done'}]);
 assert.equal(w.waitReason,undefined);
 assert.equal(w.continuationAttempts,1);
});
