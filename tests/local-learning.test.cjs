'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),os=require('os'),path=require('path');
const {Store}=require('../lib/store.cjs');
const {profile}=require('../lib/local-learning.cjs');
const {requirements,outlook}=require('../lib/queue-insights.cjs');
const {forecast}=require('../lib/memory-admission.cjs');
function project(t){
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'desk-learning-'));
 t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
 const s=new Store(path.join(home,'test'));s.create('desk');
 return {home,s};
}
test('status transitions keep requirement identity, edits and comments invalidate it, CAS stays strict',t=>{
 const {s}=project(t),a=s.saveTask({title:'A1',status:'planned'});
 const id=a.id,b=s.saveTask({id,status:'active',revision:a.revision});
 assert.equal(requirements(a),s.taskPage(id).requirementsVersion);
 assert.throws(()=>s.saveTask({id,status:'done',revision:a.revision}));
 s.comment(id,'different criterion');
 assert.notEqual(requirements(a),s.taskPage(id).requirementsVersion);
 for(const edit of [{execution:{writePaths:['a']}},{dependsOn:['other']},{description:'changed'}])assert.notEqual(requirements(b),requirements({...b,...edit}));
});
test('repeated events create one anonymous local incident and a reversible scoped rule',t=>{
 const {s,home}=project(t),p=profile(home,home,'host1'),q=profile(home,home,'host2'),other=profile(home+'2',home,'host1');
 const owner={root:s.root,id:s.project().id};p.init(owner);q.init();other.init();
 const event=n=>({id:'j'+n,taskId:'a',projectId:'private',attemptId:'run'+n,status:'failed',reason:'workspace_prepare_input secret!'});
 assert.deepEqual(p.learn([[event(1),event(1)]],s),[]);
 const [id]=p.learn([[event(1)],[event(2)]],s);
 assert.ok(id);assert.equal(s.task(id).priority,'high');
 assert.ok(!JSON.stringify(s.task(id)).includes('secret!'));
 assert.match(p.prompt('worker'),/workspace_prepare_input/);
 assert.equal(q.prompt('worker'),'');assert.equal(other.prompt('worker'),'');
 assert.deepEqual(q.learn([[event(1),event(2)]],s),[]);
 assert.deepEqual(profile(home,home,'host1').learn([[event(1),event(2)]],s),[]);
 assert.equal(s.list('tasks').length,1);
 s.saveTask({id,status:'done'});
 assert.deepEqual(p.learn([[event(1),event(2)]],s),[]);
 assert.notEqual(p.learn([[event(1),event(2),event(3)]],s)[0],id);
 p.rollback();p.learn([[event(1),event(2),event(3)]],s);
 assert.equal(p.prompt('worker'),'');
 fs.copyFileSync(p.file,q.file);assert.equal(q.read(),null);
});
test('critical path keeps independent tasks visible without invented estimates',()=>{
 const rows=['A','B','C','D'].map((id,i)=>({id,title:id,status:'planned',dependsOn:i===1?['A']:i===2?['B']:[]}));
 const a=outlook(rows,[]);assert.deepEqual(a.chain.map(x=>x.title),['A','B','C']);assert.equal(a.ms,null);
 assert.deepEqual(a.ready,['A','D']);
 const timed=outlook(rows,[1,5,50].map(elapsedMs=>({taskId:'D',status:'done',elapsedMs})));
 assert.equal(timed.ms,15);
 rows[0].dependsOn=['B'];assert.ok(outlook(rows,[]).invalid);
});
test('memory spike cannot start heavy work without stable RAM or commit',()=>{
 assert.match(forecast({stableMB:4093,commitMB:20000},4096,512),/запаса/);
 assert.match(forecast({stableMB:5000,commitMB:500},4096,512),/фиксации/);
 assert.equal(forecast({stableMB:5000,commitMB:8000},4096,512),null);
});

test('shadow replay compares one frozen trace with no effects and no silent continuation on changed inputs',()=>{
 const {compare}=require('../lib/policy-replay.cjs'),{score}=require('../scripts/reviewer-calibration.cjs');
 const before={title:'A1',status:'planned',revision:4},after={...before,status:'active',revision:5};
 const events=[
  {id:'A1',kind:'revision',before,after,expected:'continue'},
  {id:'scope',kind:'revision',before,after:{...after,title:'different'},expected:'reconcile'},
  {id:'P1',kind:'disconnect',job:{id:'w',taskId:'t',attemptId:'a',status:'starting'},agent:{},history:'staged',expected:'reconcile'},
  {id:'chrome',kind:'question',expected:'ask'},{id:'chrome',kind:'question',expected:'hold'}
 ].map(e=>({...e,delayMs:1000}));
 const frozen=JSON.stringify(events),report=compare(events);
 assert.equal(JSON.stringify(events),frozen);
 assert.equal(report.baseline.questions,2);assert.equal(report.baseline.repeats,2);
 assert.equal(report.candidate.questions,1);assert.equal(report.candidate.repeats,0);
 assert.equal(report.candidate.unsafe+report.candidate.misses,0);
 assert.equal(report.baseline.waitMs-report.candidate.waitMs,2000);
 assert.equal(score([{want:'changes',got:'pass'}]).falsePass,1);
 assert.equal(score([{want:'pass',got:'changes'}]).falseAlarm,1);
 assert.equal(score([{want:'changes',got:'unknown'}]).invalid,1);
});

test('planned explicit build reserves an exclusive slot once without changing old scopes',t=>{
 const {s}=project(t),task={title:'test',description:'requiredTools: build_recipes, build_run',execution:{authority:'implementation'}};
 assert.deepEqual(s.saveTask(task).execution.exclusive,['asset-pipeline']);
 const old=s.saveTask({...task,description:'explain build_run'});
 assert.deepEqual(s.saveTask({...task,id:old.id,revision:old.revision}).execution.exclusive,[]);
 assert.deepEqual(s.saveTask({...task,execution:{authority:'documentary'}}).execution.exclusive,[]);
});
test('critical path breaks ties and repeated system pressure only raises the same lane estimate',()=>{
 const weights=require('../lib/queue-insights.cjs').pathWeights([{id:'b',dependsOn:['a']},{id:'c',dependsOn:['b']}]);
 assert.equal(weights.get('a'),2);assert.equal(weights.get('b'),1);
 const {peak}=require('../lib/memory-admission.cjs'),plan={memoryMB:512,exclusive:['build']};
 const runs=[1100,1200,9000].map(pressureMB=>({pressureMB,plan,status:'done',pressureClass:'build'}));
 assert.equal(peak(plan,runs),1200);assert.equal(peak({...plan,exclusive:['game']},runs),512);
});

test('retired diagnostics preserve history without substituting implementation or prerequisites',()=>{
 const {retiredDiagnostic}=require('../lib/task-plan.cjs');
 const t={id:'a',author:'agent',type:'task',status:'superseded',execution:{authority:'documentary'},description:'[infra-6d17f3f1ea059139172dc8ed]\nP4'};
 assert.ok(retiredDiagnostic(t,[t]));
 for(const patch of [{status:'waiting'},{author:'user'},{execution:{authority:'implementation'}},{description:'release'}])assert.ok(!retiredDiagnostic({...t,...patch},[t]));
 assert.ok(!retiredDiagnostic(t,[t,{dependsOn:['a']}]));
});

test('a technical wait filters only affected recommendations and never hides the remediation itself',()=>{
 const {outlook}=require('../lib/queue-insights.cjs');
 const rows=['blocked','repair','independent'].map((id,i)=>({id,title:id,workId:i===2?'B':'A',status:'planned'}));
 const flow={works:[{id:'A',status:'active',waitForReply:'missing',remediationTaskId:'repair'}]};
 const a=outlook(rows,[],flow);assert.deepEqual(a.ready,['repair','independent']);assert.equal(a.heldCount,1);
 assert.equal(a.held[0].id,'blocked');assert.match(a.held[0].reason,/repair/);
 flow.works[0].waitForReply=null;assert.equal(outlook(rows,[],flow).ready.length,3);
 flow.decisions=[{workId:'B',status:'open'}];assert.deepEqual(outlook(rows,[],flow).ready,['blocked','repair']);
});
