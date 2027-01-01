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

test('plan approval binds the risk report and rejects changed access settings',async t=>{
 const f=setup(t),work=f.pipeline.createWork(f.root,{title:'Access',goal:'Preflight'});
 for(const file of ['spec.md','plan.md'])f.kit.write(f.store,work,file,'Acceptance and technical constraints. '.repeat(4),null);
 let mode='trusted';
 f.pipeline.planAccess=()=>require('../lib/access-policy.cjs').inspectPlan('Удалить каталог и отправить данные',mode);
 const decision=f.pipeline.request(f.root,{kind:'plan',workId:work.id,question:'Approve?'});
 assert.equal(decision.accessReview.risks.length,2);
 mode='extended';
 const response={answers:{answer:'yes'},action:'approve'};
 await assert.rejects(f.pipeline.answer(f.root,decision.id,response),/Режим/);
 assert.equal(decision.status,'open');
 mode='trusted';
 await f.pipeline.answer(f.root,decision.id,response);
 assert.deepEqual(work.approvedAccess,decision.accessReview);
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

test('owner builds suspend stall counting and wake once on matching result',t=>{
 const f=setup(t),p=f.pipeline,r=f.root,w=p.createWork(r,{title:'Owner check',goal:'Wait for proof'});
 p.resume(r);w.status='active';
 for(let i=0;i<8;i++)p.afterSupervisor(r,[],{id:'check'});
 assert.equal(p.state(r).decisions.length,0);assert.equal(p.pending(r).length,0);
 assert.equal(p.buildFinished(r,{id:'other'}),false);
 assert.equal(p.buildFinished(r,{id:'check',status:'failed'}),true);
 assert.equal(p.buildFinished(r,{id:'check'}),false);assert.equal(p.pending(r).length,1);
});

test('handoff waits for direct input without repeating a generic question',t=>{
 const f=setup(t),p=f.pipeline,r=f.root,w=p.createWork(r,{title:'Handoff',goal:'Receive route',kind:'general'});
 p.resume(r);p.updateWork(r,w.id,{status:'active',waitForReply:'c7993292'});
 for(let i=0;i<9;i++)p.afterSupervisor(r,[]);
 assert.equal(p.pending(r).length,0);assert.equal(p.state(r).decisions.length,0);
 p.enqueue(r,{kind:'portfolio_assignment',text:'Evidence received'});
 assert.equal(w.waitForReply,undefined);assert.equal(p.pending(r).length,1);
});

test('technical blocker creates one bounded task across repeated reports',t=>{
 const f=setup(t),p=f.pipeline,r=f.root,w=p.createWork(r,{title:'P2',goal:'Verify',kind:'general'});
 p.resume(r);
 for(let i=0;i<3;i++)p.updateWork(r,w.id,{status:'active',waitForReply:'Нет инструмента '+i,blockerKey:'host.prism'});
 const tasks=p.store(r).list('tasks').filter(x=>x.workId===w.id);
 assert.equal(tasks.length,1);assert.equal(tasks[0].id,w.remediationTaskId);
 assert.equal(tasks[0].comments.length,2);
 assert.equal(tasks[0].status,'planned');assert.equal(tasks[0].execution.authority,'documentary');
 assert.throws(()=>p.updateWork(r,w.id,{waitForReply:'reason',blockerKey:'../bad'}));
});

test('restarted pipeline retains a single blocker and respects paused work',t=>{
 const f=setup(t),p=f.pipeline,r=f.root,w=p.createWork(r,{title:'P2',goal:'Verify',kind:'general'});
 p.resume(r);const wait={waitForReply:'EPERM c7993292',blockerKey:'java.prism'};
 p.updateWork(r,w.id,wait);
 p.projects.delete(r);assert.equal(p.state(r).suspended,true);
 p.updateWork(r,w.id,wait);
 assert.equal(p.state(r).suspended,true);
 p.updateWork(r,w.id,{status:'paused'});
 assert.throws(()=>p.updateWork(r,w.id,wait));
 assert.equal(p.work(r,w.id).status,'paused');
 assert.equal(p.store(r).list('tasks').filter(x=>x.workId===w.id).length,1);
});

function resultFixture(t) {
 const {pipeline:p,store,root:r}=setup(t);
 const w=p.createWork(r,{title:'Work005',goal:'Continue production',kind:'general'});
 const task=store.saveTask({title:'Work034',status:'done'});
 const wait={taskId:task.id,version:'2'.repeat(40),condition:'Проверить поставку'};
 const receipt={taskId:task.id,version:'2'.repeat(40),accepted:true,evidenceId:'receipt-2'};
 p.acceptedResult=()=>null;
 p.resume(r);
 p.updateWork(r,w.id,{resultWait:wait});
 const view=()=>p.snapshot(r).works.find(item=>item.id===w.id);
 return {p,r,w,task,store,wait,receipt,view};
}

test('only an exact verified result clears a technical wait through ordinary continuation',t=>{
 const {p,r,w,task,store,wait,receipt,view}=resultFixture(t);
 const other=store.saveTask({title:'Other',status:'done'});
 p.updateWork(r,w.id,{resultWait:wait});
 assert.equal(w.resultWaits.length,1);
 for(const change of [{taskId:other.id},{version:'1'.repeat(40)},{accepted:false},{evidenceId:' '}]){
   p.acceptedResult=()=>({...receipt,...change});
   p.afterSupervisor(r,[]);
   assert.equal(view().status,'waiting_user');assert.equal(view().attention,'dependency');
   assert.equal(p.pending(r).length,0);
 }
 p.enqueue(r,{kind:'user',text:'done'});
 p.acknowledge(r,p.pending(r));
 assert.equal(view().status,'waiting_user');
 p.acceptedResult=()=>receipt;
 assert.equal(p.acceptTaskResult(r,other.id),false);
 assert.equal(p.acceptTaskResult(r,task.id),true);
 assert.equal(p.acceptTaskResult(r,task.id),false);
 assert.equal(view().status,'active');
 assert.equal(p.pending(r).length,0);
 p.afterSupervisor(r,[]);
 p.afterSupervisor(r,[]);
 assert.deepEqual(p.pending(r).map(e=>e.kind),['continue']);
 assert.equal(p.pending(r)[0].text.includes(task.id),false);
 assert.deepEqual(store.task(task.id),task);
 assert.deepEqual(w.resultHistory,[{...wait,evidenceId:receipt.evidenceId}]);
});

test('second blocker, open decision and independent branch survive targeted resolution',t=>{
 const {p,r,w,task,store,receipt,view}=resultFixture(t);
 const other=store.saveTask({title:'Another dependency',status:'done'});
 p.updateWork(r,w.id,{resultWait:{taskId:other.id,version:'3'.repeat(40),condition:'Другой блокер'}});
 const free=p.createWork(r,{title:'Free',goal:'Proceed',kind:'general'});
 p.acceptedResult=()=>receipt;
 p.afterSupervisor(r,[]);
 assert.match(view().waitReason,/Другой блокер/);
 assert.equal(p.pending(r)[0].text.includes(free.id),true);
 assert.equal(p.pending(r)[0].text.includes(w.id),false);
 p.request(r,{workId:w.id,question:'Согласовать?'});
 p.acceptedResult=()=>({...receipt,taskId:other.id,version:'3'.repeat(40),evidenceId:'another'});
 assert.equal(p.acceptTaskResult(r,other.id),true);
 assert.equal(view().status,'waiting_user');
 assert.equal(p.snapshot(r).decisions.length,1);
 assert.equal(p.acceptTaskResult(r,task.id),false);
});

test('restart reconciles a missed receipt on manual resume only and replay stays quiet',t=>{
 const {p,r,w,receipt,wait,view}=resultFixture(t);
 p.suspend(r);
 p.acceptedResult=()=>receipt;
 p.projects.delete(r);
 p.afterSupervisor(r,[]);
 assert.equal(p.state(r).suspended,true);
 assert.equal(view().status,'waiting_user');
 p.resume(r);
 p.afterSupervisor(r,[]);
 assert.equal(view().status,'active');
 p.projects.delete(r);
 p.updateWork(r,w.id,{resultWait:wait});
 assert.equal(view().resultHistory.length,1);
 assert.equal(view().resultWaits.length,0);
 assert.equal(p.state(r).suspended,true);
 assert.equal(p.state(r).inbox.length,1);
});

test('manual pause and legacy text are never consumed by a receipt',t=>{
 const {p,r,w,receipt,task}=resultFixture(t);
 const legacy=p.createWork(r,{title:'Legacy',goal:'Verify',kind:'general'});
 p.updateWork(r,legacy.id,{status:'waiting_user',summary:task.id});
 p.updateWork(r,w.id,{status:'paused'});
 p.suspend(r);
 p.acceptedResult=()=>receipt;
 assert.equal(p.acceptTaskResult(r,task.id),true);
 assert.equal(w.status,'paused');
 assert.equal(legacy.status,'waiting_user');
 assert.equal(p.state(r).suspended,true);
 assert.equal(p.state(r).inbox.length,0);
});

for(const wrong of ['bad','a'.repeat(40)])test('repair exact pending version across restart: '+wrong,t=>{
 const {p,r,w,wait,receipt,store}=resultFixture(t);
 const update=resultWait=>p.updateWork(r,w.id,{resultWait});
 const stale={...wait,version:wrong};
 if(wrong==='bad'){
  assert.throws(()=>update(stale),/версию/);
  assert.equal(w.resultWaits.length,1);
  w.resultWaits.push(stale); // Legacy data written before host validation.
 }else update(stale);
 const other=store.saveTask({title:'Unrelated',status:'done'});
 const independent={...stale,taskId:other.id,version:'a'.repeat(40)};
 update(independent);
 p.acceptedResult=()=>receipt;
 assert.equal(p.acceptTaskResult(r,wait.taskId),true);
 p.projects.delete(r);
 assert.throws(()=>update({...wait,replaceVersion:'missing'}),/заменяемого/);
 update({...wait,replaceVersion:wrong});
 p.projects.delete(r);
 const restored=p.work(r,w.id);
 assert.deepEqual(restored.resultWaits,[independent]);
 assert.deepEqual(restored.resultHistory,[{...wait,evidenceId:receipt.evidenceId}]);
 assert.equal(restored.resultCorrections.length,1);
 assert.equal(restored.resultCorrections[0].version,wrong);
 assert.equal(restored.resultCorrections[0].replacedBy,wait.version);
 assert.equal(p.state(r).suspended,true);
});

test('historical correction needs an exact live receipt and ordinary replay stays idempotent',t=>{
 const {p,r,w,wait,receipt}=resultFixture(t);
 const update=resultWait=>p.updateWork(r,w.id,{resultWait});
 p.acceptedResult=()=>receipt;
 assert.equal(p.acceptTaskResult(r,wait.taskId),true);
 p.afterSupervisor(r,[]);
 p.acknowledge(r,p.pending(r));
 const version='b'.repeat(40);
 update({...wait,version});
 const corrected={...wait,replaceVersion:version};
 for(const change of [{taskId:'other'},{accepted:false},{version:'f'.repeat(40)},{evidenceId:' '}]){
  p.acceptedResult=()=>({...receipt,...change});
  assert.throws(()=>update(corrected),/не подтверждена/);
  assert.equal(w.resultWaits[0].version,version);
  assert.equal(w.resultCorrections,undefined);
 }
 p.acceptedResult=()=>receipt;
 update(corrected);
 update(wait);
 assert.equal(w.resultWaits.length,0);
 assert.equal(w.resultCorrections.length,1);
 assert.deepEqual(w.resultHistory,[{...wait,evidenceId:receipt.evidenceId}]);
 p.afterSupervisor(r,[]);
 p.afterSupervisor(r,[]);
 assert.equal(p.pending(r).length,1);
});

for(const legacy of [false,true])test('pending delivery rechecks exact evidence after restart, legacy='+legacy,t=>{
 const {p,r,w,wait,receipt}=resultFixture(t);
 p.acceptedResult=()=>receipt;
 p.acceptTaskResult(r,wait.taskId);
 if(legacy){delete w.pendingResults;p.save(r);}
 p.projects.delete(r);p.resume(r);
 p.acceptedResult=()=>({...receipt,evidenceId:'changed'});
 p.afterSupervisor(r,[]);
 assert.equal(p.pending(r).length,0);
 const restored=p.work(r,w.id);
 assert.deepEqual(restored.resultWaits,[wait]);
 assert.deepEqual(restored.resultHistory,[{...wait,evidenceId:receipt.evidenceId}]);
 p.acceptedResult=()=>receipt;
 p.afterSupervisor(r,[]);
 assert.equal(p.pending(r).length,1);
 assert.equal(restored.resultHistory.length,1);
 assert.equal(restored.pendingResults,undefined);
});

test('a later successful supervisor turn expires only superseded retry questions',t=>{
 const {pipeline,root}=setup(t);
 const make=(id,createdAt)=>({
   id,createdAt:new Date(createdAt).toISOString(),recovery:true,status:'open'
 });
 const startedAt=100;
 const retry=make('dispatch-error-old',50);
 const uncertain=make('dispatch-uncertain-old',50);
 const current=make('turn-error-current',150);
 const pending=make('dispatch-error-pending',50);
 pending.answerDelivery={status:'unknown'};
 pipeline.resume(root);
 const state=pipeline.state(root);
 state.decisions.push(retry,uncertain,current,pending);
 state.activeDispatch={status:'sending'};
 pipeline.expireRecoveredSupervisorDecisions(root,startedAt);
 assert.equal(retry.status,'open');
 state.activeDispatch=null;
 pipeline.expireRecoveredSupervisorDecisions(root,startedAt);
 assert.equal(retry.status,'expired');
 assert.equal(uncertain.status,'open');
 assert.equal(current.status,'open');
 assert.equal(pending.status,'open');
 assert.deepEqual(pipeline.snapshot(root).decisions.map(decision=>decision.id),
   [uncertain.id,current.id,pending.id]);
});

test('report batches use a byte limit without skipping or modifying events',t=>{
 const {pipeline,root}=setup(t);
 pipeline.resume(root);
 const large='📋'.repeat(20000),oversized='Ж'.repeat(70000);
 pipeline.enqueue(root,{id:'first',kind:'reports',text:large});
 pipeline.enqueue(root,{id:'second',kind:'reports',text:large});
 pipeline.enqueue(root,{id:'single',kind:'reports',text:oversized});
 pipeline.enqueue(root,{id:'last',kind:'reports',text:'continue'});
 const take=()=>{
   const batch=pipeline.pending(root);
   pipeline.acknowledge(root,batch);
   return batch.map(({id,text})=>[id,text]);
 };
 assert.deepEqual(take(),[['first',large]]);
 assert.deepEqual(take(),[['second',large]]);
 assert.deepEqual(take(),[['single',oversized]]);
 assert.deepEqual(take(),[['last','continue']]);
 assert.deepEqual(take(),[]);
});

test('plan requests converge on one current snapshot and revision revokes approval',async t=>{
 const f=setup(t),w=f.pipeline.createWork(f.root,{title:'A',goal:'Feature'});
 for(const file of ['spec.md','plan.md'])f.kit.write(f.store,w,file,'Acceptance and technical constraints. '.repeat(4),null);
 const request=()=>f.pipeline.request(f.root,{kind:'plan',workId:w.id,question:'Approve?'});
 const first=request();assert.equal(request().id,first.id);
 const old=f.kit.read(f.store,w,'plan.md');f.kit.write(f.store,w,'plan.md',old.text+' Changed.',old.hash);
 const current=request();assert.equal(first.replacedBy,current.id);assert.equal(first.status,'expired');
 const answers={answer:'yes'};
 await assert.rejects(f.pipeline.answer(f.root,first.id,{answers,action:'approve'}));
 await assert.rejects(f.pipeline.answer(f.root,current.id,{answers,action:'answer'}));
 assert.equal(current.status,'open');
 await f.pipeline.answer(f.root,current.id,{answers,action:'approve'});
 f.pipeline.assertApproved(f.root,w.id);
 assert.equal(request().id,current.id);assert.equal(w.phase,'tasks');
 const latest=f.kit.read(f.store,w,'plan.md');f.kit.write(f.store,w,'plan.md',latest.text+' New scope.',latest.hash);
 const again=request();assert.throws(()=>f.pipeline.assertApproved(f.root,w.id));
 await f.pipeline.answer(f.root,again.id,{answers,action:'revise'});
 assert.throws(()=>f.pipeline.assertApproved(f.root,w.id));
});
test('identical pending supervisor question is reused only in the same scope',t=>{
 const f=setup(t),work=()=>f.pipeline.createWork(f.root,{title:'A',goal:'Feature'}).id;
 const q={question:'Which?',workId:work(),context:'A'};
 const ask=extra=>f.pipeline.request(f.root,{...q,...extra}).id;
 const id=ask();assert.equal(ask(),id);assert.notEqual(ask({context:'B'}),id);
 assert.notEqual(ask({workId:work()}),id);assert.notEqual(ask({native:true}),id);
});

test('worker technical question reaches only the supervisor once without changing approvals or pauses',t=>{
 const f=setup(t),job={id:'worker',taskId:'task',workId:'work',status:'running'};
 const send=(extra={},j=job)=>f.pipeline.askSupervisor(f.root,j,{question:'Which fixture?',...extra});
 const first=send();assert.equal(send().id,first.id);assert.equal(first.authorized,false);
 assert.equal(f.pipeline.pending(f.root).length,0);f.pipeline.resume(f.root);
 const events=f.pipeline.pending(f.root);assert.equal(events.length,1);
 assert.equal(events[0].kind,'worker_question');assert.equal(f.pipeline.state(f.root).decisions.length,0);
 f.pipeline.acknowledge(f.root,events);send();assert.equal(f.pipeline.pending(f.root).length,0);
 assert.throws(()=>send({taskId:'other'}));assert.throws(()=>send({kind:'plan'}));
 assert.throws(()=>send({},{...job,reviewId:'review'}));assert.throws(()=>send({},{...job,status:'done'}));
 assert.throws(()=>send({context:'a'.repeat(4001)}));
});

test('direct instructions precede queued reports without reordering an in-flight batch',t=>{
 const {pipeline:p,root:r}=setup(t);p.resume(r);
 const put=(id,kind)=>p.enqueue(r,{id,kind,text:id});
 for(let i=0;i<40;i++)put('r'+i,'reports');
 put('a','portfolio_assignment');put('b','user');put('a','portfolio_assignment');
 const first=p.pending(r);assert.deepEqual(first.slice(0,4).map(e=>e.id),['a','b','r0','r1']);
 const ledger=require('../lib/dispatch-ledger.cjs'),d=ledger.begin(p,r,first);
 put('c','user');assert.deepEqual(p.pending(r),first);
 ledger.sending(p,r,d.id,'thread');ledger.accepted(p,r,d.id,'turn');ledger.finish(p,r);
 put('a','portfolio_assignment');
 const rest=p.pending(r);assert.equal(rest[0].id,'c');
 assert.deepEqual([...first,...rest].filter(e=>e.kind==='reports').map(e=>e.id),Array.from({length:40},(_,i)=>'r'+i));
});

test('plan grant cannot follow changed execution settings, nor can a question duplicate uncertain delivery',async t=>{
 const f=setup(t),w=f.pipeline.createWork(f.root,{title:'A',goal:'Feature'});
 for(const file of ['spec.md','plan.md'])f.kit.write(f.store,w,file,'Acceptance and technical constraints. '.repeat(4),null);
 let mode='isolated';f.pipeline.planAccess=()=>({mode});
 const request=()=>f.pipeline.request(f.root,{kind:'plan',workId:w.id,question:'Approve?'});
 const first=request();
 await f.pipeline.answer(f.root,first.id,{answers:{answer:'yes'},action:'approve'});
 mode='local';assert.throws(()=>f.pipeline.assertApproved(f.root,w.id),/Режим/);
 const second=request();assert.notEqual(first.id,second.id);
 f.pipeline.deliver=async()=>{throw Error('offline')};
 await assert.rejects(f.pipeline.answer(f.root,second.id,{answers:{answer:'yes'},action:'approve'}));
 assert.throws(request,/доставку/);
});

test('resolved task dependency retires just its question even on late delivery',async t=>{
 let sent=0;
 const {store,pipeline:p,root}=setup(t,async()=>{sent++});
 const dep=store.saveTask({title:'Prepare tools'}),task=store.saveTask({title:'Build',dependsOn:[dep.id]});
 const input={taskId:task.id,question:'Which tools?'};
 const wait=p.request(root,{...input,waitForTaskId:dep.id}),other=p.request(root,input);
 assert.throws(()=>p.request(root,{...input,waitForTaskId:task.id}),/зависимость/);
 store.saveTask({...dep,status:'done'});
 await assert.rejects(p.answer(root,wait.id,{answers:{[wait.questions[0].id]:'yes'}}),/обработан/);
 assert.equal(sent,0);assert.match(wait.reason,/Зависимость/);
 assert.deepEqual(p.snapshot(root).decisions.map(d=>d.id),[other.id]);
 store.saveTask({...task,status:'done'});
 assert.equal(p.snapshot(root).decisions.length,0);
 assert.equal(p.state(root).decisions.length,2);
});

for(const action of ['continue','done'])test('historical replacement rechecks proof before '+action,t=>{
 const {p,r,w,wait,receipt}=resultFixture(t);
 p.acceptedResult=()=>receipt;
 p.acceptTaskResult(r,wait.taskId);
 p.afterSupervisor(r,[]);
 p.acknowledge(r,p.pending(r));
 const version='b'.repeat(40);
 p.updateWork(r,w.id,{resultWait:{...wait,version}});
 p.updateWork(r,w.id,{resultWait:{...wait,replaceVersion:version}});
 p.updateWork(r,w.id,{resultWait:wait});
 p.projects.delete(r);p.resume(r);
 p.acceptedResult=()=>null;
 if(action==='done')assert.throws(()=>p.updateWork(r,w.id,{status:'done',summary:'готово'}),/Ожидается приёмка/);
 else p.afterSupervisor(r,[]);
 p.projects.delete(r);p.resume(r);
 assert.equal(p.pending(r).length,0);
 assert.deepEqual(p.work(r,w.id).resultWaits,[wait]);
 assert.equal(p.work(r,w.id).status,'active');
});

test('append follows the previous report hash without retransmitting, losing or duplicating rounds',t=>{
 const {store,kit}=setup(t),work={specDir:'specs/001-case'};
 const add=(text,hash)=>store.transaction(()=>kit.append(store,work,'report.md',text,hash));
 const first=add('Итог 🌟',null);
 assert.equal(add('Итог 🌟',null).replayed,true);
 let current=first;
 for(let i=0;i<5;i++)current=add('я'.repeat(4096),current.hash);
 assert.equal(current.bytes,first.bytes+40960);
 assert.equal(current.text,undefined);
 assert.throws(()=>add('other',first.hash),/изменился/);
 const saved=add('последний',current.hash);
 assert.equal(add('последний',current.hash).replayed,true);
 assert.equal(kit.read(store,work,'report.md').hash,saved.hash);
 assert.throws(()=>add('я'.repeat(4097),saved.hash),/8192/);
 assert.throws(()=>kit.append(store,work,'plan.md','x',null),/только/);
 assert.equal(kit.read(store,work,'report.md').text,'Итог 🌟'+'я'.repeat(20480)+'последний');
});

test('a blocked integration with a known ticket yields after one follow-up and wakes on new evidence',t=>{
 const {pipeline:p,root:r}=setup(t),w=p.createWork(r,{title:'A',goal:'A'});
 let proof='blocked-1';p.blockedReview=()=>proof;p.resume(r);
 Object.assign(w,{phase:'review',status:'active',remediationTaskId:'known'});
 function turn(expected){
  p.afterSupervisor(r,[]);
  assert.equal(p.pending(r).length,expected);
  p.acknowledge(r,p.pending(r));
 }
 turn(1);
 for(let i=0;i<8;i++)turn(0);
 assert.match(w.waitReason,/known/);
 p.projects.delete(r);p.resume(r);turn(0);
 proof='updated';turn(1);turn(0);
 proof=null;turn(1);
 assert.equal(p.state(r).decisions.length,0);
});

test('Work27 technicalScope is a supervisor note, never delegated permission',t=>{
 const f=setup(t),job={id:'worker',taskId:'task',workId:'work',status:'running'};
 const args={target:'supervisor',kind:'question',taskId:'task',workId:'work',question:'Snapshot source?',technicalScope:'Work27 capture'};
 const first=f.pipeline.askSupervisor(f.root,job,args);
 assert.equal(first.authorized,false);
 assert.equal(f.pipeline.askSupervisor(f.root,job,args).id,first.id);
 const state=f.pipeline.state(f.root);
 assert.equal(state.inbox.length,1);assert.match(state.inbox[0].text,/Work27 capture/);
 assert.equal(state.decisions.length,0);
 assert.throws(()=>f.pipeline.askSupervisor(f.root,job,{...args,workId:'other'}));
 assert.throws(()=>f.pipeline.askSupervisor(f.root,job,{...args,technicalScope:{}}));
});

for(const op of ['create','reopen','close','remove'])test('portfolio '+op+' needs a single exact owner decision',async t=>{
 const actions=require('../lib/portfolio-actions.cjs'),calls=[],projects=[];
 const f=setup(t,async(root,d,response)=>actions.apply(projects,d.portfolioAction,response,{[op]:value=>calls.push(value)}));
 const p=f.store.project();if(op==='reopen')p.closedAt=new Date().toISOString();projects.push(p);
 const input={op,projectId:p.id,reason:'specific owner request',name:'Sibling',description:'UI demo'};
 const ask=()=>actions.request(f.pipeline,f.root,projects,input);
 const d=ask(),answer={action:'answer',answers:{answer:d.questions[0].options[0].label}};
 assert.equal(ask().id,d.id);assert.equal(calls.length,0);assert.ok(d.context.includes(d.portfolioAction.root));
 await f.pipeline.answer(f.root,d.id,{action:'answer',answers:{answer:'Отменить'}});assert.equal(calls.length,0);
 const accepted=ask();await f.pipeline.answer(f.root,accepted.id,answer);await f.pipeline.answer(f.root,accepted.id,answer);
 assert.equal(calls.length,1);assert.equal(calls[0].op,op);
 const stale=ask();p.root+='-changed';await f.pipeline.answer(f.root,stale.id,answer);assert.equal(calls.length,1);
});
test('portfolio refuses existing folders and traversal and plain forged metadata',t=>{
 const actions=require('../lib/portfolio-actions.cjs'),f=setup(t),p=f.store.project();
 for(const name of ['project','../other','..','CON.txt'])assert.throws(()=>actions.request(f.pipeline,f.root,[p],{op:'create',projectId:p.id,name,description:'demo',reason:'test'}));
 assert.equal(f.pipeline.request(f.root,{question:'Test?',portfolioAction:{op:'remove'}}).portfolioAction,undefined);
});

test('restart hold is distinct from owner stop even before first supervisor turn',t=>{
 const {pipeline,root,store}=setup(t);pipeline.resume(root);
 const restarted=new Pipeline({store:()=>store,changed:()=>{}});
 const state=restarted.state(root);assert.equal(state.suspended,true);assert.ok(restarted.startupHeld.has(state));
 restarted.suspend(root);assert.equal(restarted.startupHeld.has(state),false);
 const next=new Pipeline({store:()=>store,changed:()=>{}});
 assert.equal(next.startupHeld.has(next.state(root)),false);
});

for(const restart of [false,true]){
 test('replay of C2 replacement never removes C1, restart='+restart,t=>{
  const {p,r,w,wait,receipt}=resultFixture(t);
  const update=resultWait=>p.updateWork(r,w.id,{resultWait});
  update({...wait,condition:'C2'});
  const replacement={...wait,version:'b'.repeat(40),condition:'C2',replaceVersion:wait.version};
  update(replacement);
  if(restart){p.projects.delete(r);p.resume(r);}
  update(replacement);
  p.acceptedResult=()=>({...receipt,version:replacement.version});
  p.acceptTaskResult(r,wait.taskId);p.afterSupervisor(r,[]);
  assert.deepEqual(p.work(r,w.id).resultWaits,[wait]);
  assert.equal(p.work(r,w.id).resultCorrections.length,1);
  assert.equal(p.pending(r).length,0);
 });
 for(const action of ['continue','done'])test('sequential conditions restored together before '+action+', restart='+restart,t=>{
  const {p,r,w,wait,receipt}=resultFixture(t);
  p.acceptedResult=()=>receipt;p.acceptTaskResult(r,wait.taskId);
  const second={...wait,condition:'C2'};
  p.updateWork(r,w.id,{resultWait:second});p.acceptTaskResult(r,wait.taskId);
  if(restart){p.projects.delete(r);p.resume(r);}
  p.acceptedResult=()=>null;
  if(action==='done')assert.throws(()=>p.updateWork(r,w.id,{status:'done',summary:'result'}),/Ожидается/);
  else p.afterSupervisor(r,[]);
  assert.deepEqual(p.work(r,w.id).resultWaits,[wait,second]);
 });
}

test('portfolio status leaves unrelated technical waits in place and targeted evidence reaches one supervisor once',t=>{
 const {pipeline:p,root:r}=setup(t);p.resume(r);
 const [a,b]=['A','B'].map(title=>p.createWork(r,{title,goal:'Receive route',kind:'general'}));
 for(const w of [a,b])p.updateWork(r,w.id,{waitForReply:'missing capability',blockerKey:'tools.offline'});
 const stale=p.request(r,{id:'stalled-auto',kind:'question',workId:a.id,recovery:true,question:'continue?'});
 const real=p.request(r,{workId:b.id,question:'Select product?'});
 p.expireTaskQuestions(r);assert.equal(stale.status,'expired');assert.equal(real.status,'open');
 p.enqueue(r,{kind:'portfolio_assignment',text:'overview'});
 assert.ok(a.waitForReply&&b.waitForReply);
 const e={id:'proof-a',kind:'portfolio_assignment',workId:a.id,text:'report available'};
 p.enqueue(r,e);p.enqueue(r,e);
 assert.equal(a.waitForReply,undefined);assert.ok(b.waitForReply);
 assert.equal(p.state(r).inbox.filter(x=>x.id===e.id).length,1);
 p.projects.delete(r);assert.equal(p.work(r,b.id).waitForReply,'missing capability');
 assert.ok(p.work(r,b.id).remediationTaskId);
});

for(const restart of [true,false])test('replay of a chain cannot consume the wrong condition or resurrect an intermediate version '+restart,t=>{
 const {p,r,w,wait,receipt}=resultFixture(t);
 const update=resultWait=>p.updateWork(r,w.id,{resultWait});
 const start={...wait,condition:'C2'},a={...start,version:'a'.repeat(40),replaceVersion:start.version},d={...start,version:'d'.repeat(40),replaceVersion:a.version};
 update(start);update(a);update(d);
 if(restart){p.projects.delete(r);p.resume(r);}
 update(start);update(a);update(d);
 const work=p.work(r,w.id);
 assert.equal(work.resultCorrections.length,2);
 assert.equal(work.resultWaits.length,2);
 assert.throws(()=>update({...a,condition:'other'}),/заменяемого/);
 p.acceptedResult=()=>({...receipt,version:d.version});p.acceptTaskResult(r,wait.taskId);p.afterSupervisor(r,[]);
 assert.deepEqual(work.resultWaits,[wait]);assert.equal(p.pending(r).length,0);
 assert.throws(()=>p.updateWork(r,w.id,{status:'done',summary:'done'}),/Ожидается/);
});

for(const restart of [false,true])test('replaying the full registration cannot resume or rewrite work '+restart,t=>{
 const {p,r,w,wait,store}=resultFixture(t);
 const replacement={...wait,version:'a'.repeat(40),replaceVersion:wait.version};
 p.updateWork(r,w.id,{resultWait:replacement});
 p.updateWork(r,w.id,{status:'paused',phase:'review',summary:'owner pause'});
 if(restart)p.projects.delete(r);
 const original=structuredClone(p.work(r,w.id)),count=store.list('tasks').length;
 for(const resultWait of [wait,replacement,{...wait,version:replacement.version}]){
  const res=p.updateWork(r,w.id,{resultWait,status:'active',phase:'plan',summary:'stale',
   waitForReply:'obsolete request',blockerKey:'stale.request'});
  assert.deepEqual(res,original);
  assert.equal(store.list('tasks').length,count);
 }
 p.projects.delete(r);assert.deepEqual(p.work(r,w.id),JSON.parse(JSON.stringify(original)));
});

test('explicit source condition is exact across delivery and restart',t=>{
 const {p,r,w,wait}=resultFixture(t);
 const update=resultWait=>p.updateWork(r,w.id,{resultWait});
 const sibling={...wait,condition:'C2'};
 const change={...sibling,version:'a'.repeat(40),replaceVersion:wait.version,replaceCondition:wait.condition};
 update(sibling);update(change);p.projects.delete(r);update(change);
 const restored=p.work(r,w.id);assert.equal(restored.resultCorrections.length,1);
 assert.deepEqual(restored.resultWaits,[sibling,{...sibling,version:change.version}]);
 assert.throws(()=>update({...change,replaceCondition:'missing'}),/заменяемого/);
 assert.throws(()=>update({...sibling,replaceCondition:'C2'}),/условие/);
});
test('late receipt registration cannot re-open completed work',t=>{
 const {p,r,w,wait,receipt}=resultFixture(t);
 p.acceptedResult=()=>receipt;p.acceptTaskResult(r,wait.taskId);p.afterSupervisor(r,[]);
 p.updateWork(r,w.id,{status:'done',summary:'saved'});p.projects.delete(r);
 const original=structuredClone(p.work(r,w.id));
 assert.deepEqual(p.updateWork(r,w.id,{resultWait:wait,status:'active',summary:'late'}),original);
});

for(const restart of [false,true])test('reopened waits require explicit generation for repeating a prior correction '+restart,t=>{
 const {p,r,w,wait,view}=resultFixture(t);
 const update=resultWait=>p.updateWork(r,w.id,{resultWait});
 const a={...wait,version:'a'.repeat(40)},first={...a,replaceVersion:wait.version},back={...wait,replaceVersion:a.version};
 update(first);update(back);if(restart)p.projects.delete(r);
 update(first);assert.deepEqual(view().resultWaits,[wait]);
 assert.throws(()=>update({...first,replaceGeneration:1}),/Ревизия/);
 const second={...first,replaceGeneration:view().correctionGeneration};
 update(second);assert.deepEqual(view().resultWaits,[a]);
 update({...back,replaceGeneration:view().correctionGeneration});update(second);
 assert.deepEqual(view().resultWaits,[wait]);assert.equal(view().correctionGeneration,4);
});

test('automatic stall reconciliation yields without asking the owner or repeating unchanged work',t=>{
 const f=setup(t),p=f.pipeline,r=f.root,w=p.createWork(r,{title:'P4',goal:'Check'});p.resolveStalls=true;p.resume(r);
 let messages=[];for(let i=0;i<10;i++){p.afterSupervisor(r,[]);messages.push(...p.pending(r));p.acknowledge(r,p.pending(r));}
 assert.equal(messages.length,4);assert.match(messages[3].text,/техническую задачу/);
 assert.equal(p.state(r).decisions.length,0);assert.match(w.waitReason,/сверки/);
 p.afterSupervisor(r,[{id:'updated',status:'done',workId:w.id}]);assert.equal(p.pending(r).length,1);
 p.acknowledge(r,p.pending(r));p.request(r,{workId:w.id,question:'Choose access'});p.afterSupervisor(r,[]);
 assert.equal(p.pending(r).length,0);assert.equal(p.state(r).decisions.filter(x=>x.status==='open').length,1);
});

test('review verdict waits only for its own final turn and never delays a user message',t=>{
 const {root,pipeline:p}=setup(t);p.resume(root);
 let running=['a'];p.runningReviews=()=>running;
 for(const id of ['a','b'])p.enqueue(root,{id:'review-report-'+id,kind:'review_report',text:'verdict'});
 p.enqueue(root,{id:'user-1',kind:'user',text:'now'});
 assert.deepEqual(p.pending(root).map(e=>e.id),['user-1','review-report-b']);
 p.acknowledge(root,p.pending(root));
 assert.equal(p.pending(root).length,0);
 assert.equal(p.state(root).inbox.length,1);
 running=[];
 assert.deepEqual(p.pending(root).map(e=>e.id),['review-report-a']);
 p.acknowledge(root,p.pending(root));assert.equal(p.pending(root).length,0);
});
for(const variant of ['timeout','future','invalid','claimed'])test('verdict remains deliverable after '+variant,t=>{
 const {root,pipeline:p}=setup(t);p.resume(root);p.runningReviews=()=>['r'];
 const id=p.enqueue(root,{id:'review-report-r',kind:'review_report',text:'verdict'}),state=p.state(root);
 if(variant==='claimed')state.activeDispatch={eventIds:[id]};
 else state.inbox[0].createdAt=variant==='invalid'?'unknown':new Date(Date.now()+(variant==='future'?120000:-31000)).toISOString();
 assert.deepEqual(p.pending(root).map(e=>e.id),[id]);
});

test('a late dependency removes only the stale automatic instruction, including after reload',t=>{
 const {root:r,pipeline:p}=setup(t);p.resume(r);
 const [a,b]=['First','Other'].map(title=>p.createWork(r,{title,goal:'Verify',kind:'general'}));
 p.afterSupervisor(r,[]);
 const id=p.pending(r)[0].id;
 p.enqueue(r,{kind:'user',text:'mention '+a.id});
 p.updateWork(r,a.id,{waitForReply:'missing capability',blockerKey:'tools.a'});
 p.projects.delete(r);assert.deepEqual(p.pending(r),[]);assert.equal(p.work(r,b.id).continuationAttempts,1);p.resume(r);
 const events=p.pending(r),next=events.find(e=>e.id===id);
 assert.equal(events.length,2);assert.equal(events[0].text,'mention '+a.id);
 assert.ok(next.text.includes(b.id)&&!next.text.includes(a.id));
 assert.equal(p.work(r,b.id).continuationAttempts,0); // explicit resume resets the budget
 p.updateWork(r,b.id,{status:'paused'});
 assert.deepEqual(p.pending(r).map(x=>x.kind),['user']);
 p.acknowledge(r,p.pending(r));p.afterSupervisor(r,[]);
 assert.equal(p.pending(r).length,0);
});
test('a claimed batch retains its original identity and message',t=>{
 const {pipeline:p,root:r}=setup(t);p.resume(r);
 const a=p.createWork(r,{title:'A',goal:'Observe',kind:'general'});
 p.afterSupervisor(r,[]);const [event]=p.pending(r);
 p.state(r).activeDispatch={eventIds:[event.id]};
 p.updateWork(r,a.id,{waitForReply:'missing capability',blockerKey:'tools.a'});
 assert.deepEqual(p.pending(r),[event]);
});

test('receipt delivery checks current inputs and survives pause with no automatic resume',t=>{
 for(const valid of [true,false]){
  const {root:r,pipeline:p}=setup(t);p.resume(r);
  const w=p.createWork(r,{title:'Check',goal:'Wait',kind:'general'});
  const job={id:'run',workId:w.id,receiptId:require('node:crypto').randomUUID(),status:'completed',exitCode:0,projectId:'desk'};
  p.afterSupervisor(r,[],job);
  assert.equal(p.buildFinished(r,{...job,workId:'another'}),false);
  assert.equal(w.waitBuildId,job.id);
  p.state(r).suspended=true;
  const verify=()=>{if(!valid)throw Error('changed');return {id:job.receiptId,jobId:job.id,projectId:job.projectId,exitCode:0,version:2}};
  assert.equal(p.buildFinished(r,job,verify),false);
  assert.deepEqual(p.pending(r),[]);p.projects.delete(r);p.resume(r);
  assert.equal(p.buildFinished(r,job,verify),false);
  const events=p.pending(r);assert.equal(events.length,1);assert.equal(events[0].text.includes(job.receiptId),valid);
  if(!valid)assert.match(events[0].text,/не подтверждена/);
 }
});

test('the chosen process stays frozen on each work and ordinary code still needs approval',t=>{
 const {root:r,pipeline:p}=setup(t);p.workflowMode=()=> 'auto';
 const fields={title:'Update',goal:'Adjust label',complexity:'simple',scopeSize:1,risk:'low'};
 const a=p.createWork(r,{...fields,kind:'general'}),b=p.createWork(r,{...fields,kind:'code'}),c=p.createWork(r,{...fields,scopeSize:8});
 assert.equal(a.phase,'tasks');assert.equal(b.phase,'plan');assert.equal(c.phase,'specify');
 assert.throws(()=>p.assertApproved(r,b.id));assert.throws(()=>p.assertApproved(r,c.id));
 p.workflowMode=()=> 'light';p.projects.delete(r);assert.equal(p.work(r,c.id).workflowMode,'strict');
});

test('code work cannot wait for its own integration to supply an operator report',t=>{
 const {pipeline:p,store,root:r}=setup(t);
 const w=p.createWork(r,{title:'UI validation',goal:'Verify local results',kind:'code'});
 const task=store.saveTask({title:'Own result',status:'done',workId:w.id});
 p.acceptedResult=()=>null;
 const wait={taskId:task.id,version:'a'.repeat(40),condition:'Need log'};
 assert.throws(()=>p.updateWork(r,w.id,{resultWait:wait}),/waitForReply/);
 assert.equal(w.resultWaits?.length||0,0);
 assert.equal(p.snapshot(r).works.find(a=>a.id===w.id).executionStatus,w.status);
});

test('reject new self waits and archive old ones only after full, current acceptance',t=>{
 const {pipeline:p,store,root:r}=setup(t);
 const w=p.createWork(r,{title:'Internal',goal:'Check',kind:'code'});
 const task=store.saveTask({workId:w.id,title:'Internal task',status:'done'});
 const wait={taskId:task.id,condition:'previous action',version:'a'.repeat(40)};
 p.acceptedResult=()=>null;
 assert.throws(()=>p.updateWork(r,w.id,{resultWait:wait}),/этого же направления/);
 w.resultWaits=[wait];
 const snapshot=()=>p.snapshot(r).works.find(x=>x.id===w.id);
 assert.equal(snapshot().status,'active');
 p.assertApproved=()=>{};
 p.reviewEvidence=()=>true;
 const finish=()=>p.updateWork(r,w.id,{status:'done',phase:'done',summary:'Final'});
 p.acceptanceGate=()=>{throw Error('Missing final review')};
 assert.throws(finish,/Missing final review/);
 assert.equal(w.resultWaits.length,1);
 p.acceptanceGate=()=>{};
 const goal={workId:w.id,status:'review'},proposal={workId:w.id,workerId:'worker',commit:wait.version,status:'staged'};
 const job={id:'worker',workId:w.id,taskId:task.id,status:'done'},stages=[];
 p.internalWaitProof=(root,work,waits)=>require('../lib/internal-waits.cjs')(store,work,waits,
   {goals:[goal],proposals:[proposal]},[job],stages);
 assert.throws(finish,/зависимого/);
 goal.status='integrated';goal.integratedCommit='b'.repeat(40);
 proposal.status='conflict';assert.throws(finish,/зависимого/);
 proposal.status='staged';job.status='cancelled';assert.throws(finish,/зависимого/);
 stages.push({workId:w.id,boundary:{completed:[[task.id,task.revision]]}});
 const other=store.saveTask({title:'outside',status:'done'});
 w.resultWaits.push({...wait,taskId:other.id});assert.throws(finish,/зависимого/);
 assert.equal(w.resultWaits.length,2);
 w.resultWaits.pop();finish();
 assert.equal(w.retiredInternalWaits[0].version,wait.version);
 assert.equal(w.resultWaits.length,0);
 assert.equal(w.resultHistory?.length||0,0);
});

test('manual Work17 export requires fixed script, full scope and offline operator',()=>{
 const api=require('../lib/work-test.cjs'),source='files/work17-readonly-source/checkout';
 const name='scripts/w17-retention-report.cjs',recipe={source,args:[name],command:'$node',output:'dist',
  network:false,agentAllowed:false,metricStage:'test'};
 const rows=[{path:name,sha256:'e2d14f68b452293ece684bd9ccbc667fb7452fe043811d091684619f5005ca0e'},{path:'tests/build-evidence-retention.test.cjs'}];
 assert.ok(api.validate(recipe,[source],rows));
 for(const patch of [{local:true},{network:true},{agentAllowed:true},{args:[name,'x']},{source:'files/other'}])
  assert.throws(()=>api.validate({...recipe,...patch},[source],rows));
 assert.throws(()=>api.validate(recipe,[source+'/'+name],rows));
 assert.throws(()=>api.validate(recipe,[source],rows.slice(0,1)));
 rows[0].sha256='0'.repeat(64);assert.throws(()=>api.validate(recipe,[source],rows));
});
