const test=require('node:test'),assert=require('node:assert/strict');
const {projectTasks,page}=require('../lib/task-status.cjs');
const project={id:'p',name:'Project',root:'fixture'};
test('silent executors are visible without inventing terminal failure or restarting their work',()=>{
 const tasks=[{id:'a',title:'Long check',status:'active'}],queue={enabled:true,jobs:[{id:'j',taskId:'a',status:'running',updatedAt:new Date(1000).toISOString()}]};
 let rows=projectTasks(project,tasks,queue,{now:122000});assert.equal(rows[0].quiet,true);assert.equal(rows[0].status,'running');
 rows=projectTasks(project,tasks,queue,{now:122000,activity:()=>121000});assert.equal(rows[0].quiet,false);assert.equal(queue.jobs[0].status,'running');
});
test('status summaries exclude large task bodies and follow external edits and deletion',t=>{
 const fs=require('node:fs'),path=require('node:path'),{Store,atomic}=require('../lib/store.cjs');
 const base=path.resolve(__dirname,'../.work');fs.mkdirSync(base,{recursive:true});const root=fs.mkdtempSync(path.join(base,'task-summary-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const store=new Store(path.join(root,'project'));store.create('Summary');const task=store.saveTask({title:'Original',description:'x'.repeat(20000)});
 const file=store.resolve('tasks/'+task.id+'.json'),record=JSON.parse(fs.readFileSync(file));record.comments=[{text:'y'.repeat(200000)}];atomic(file,record);
 const rows=store.taskSummaries();assert.equal(rows.length,1);assert.ok(JSON.stringify(rows).length<1000);assert.equal(rows[0].description,undefined);
 fs.writeFileSync(file,JSON.stringify({...record,title:'External change'}));assert.equal(store.taskSummaries()[0].title,'External change');
 fs.unlinkSync(file);assert.deepEqual(store.taskSummaries(),[]);
});
test('idle tasks, paused queues, cancelled reviews and blocked dependencies have honest visible status',()=>{
 const tasks=[{id:'a',title:'Idle',status:'planned'},{id:'b',title:'Waiting on A',status:'planned',dependsOn:['a']},{id:'c',title:'Old review',status:'done'},{id:'d',title:'Queued',status:'active'}];
 const queue={enabled:false,jobs:[{id:'r',taskId:'c',status:'cancelled'},{id:'q',taskId:'d',status:'queued'}]};
 const rows=projectTasks(project,tasks,queue,{runs:[{workerId:'r',status:'superseded'}]});
 assert.deepEqual(rows.map(r=>r.status),['planned','blocked','superseded','paused']);
 assert.ok(rows.every(r=>r.nextAction));assert.equal(page(rows,{status:'paused'}).total,1);assert.equal(page(rows,{query:'Idle'}).total,2);
});
test('addressed worker remains visible as queued even with global queue disabled',()=>{
 const rows=projectTasks(project,[{id:'a',title:'A',status:'active'}],{enabled:false,jobs:[{id:'j',taskId:'a',status:'queued',explicitResume:true}]});assert.equal(rows[0].status,'queued');
});
test('coordinator receives semantic progress once, not repeated no-change chat summaries',t=>{
 const fs=require('node:fs'),path=require('node:path'),{Store}=require('../lib/store.cjs'),{publish}=require('../lib/coordinator-notice.cjs');
 const base=path.resolve(__dirname,'../.work');fs.mkdirSync(base,{recursive:true});const root=fs.mkdtempSync(path.join(base,'notice-')),s=new Store(path.join(root,'project'));s.create('Notice');
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const events=[],input={project:s.project(),works:[{id:'work',phase:'implement',status:'paused'}],decisions:[],jobs:[],summary:'Still waiting'};
 assert.equal(publish(s,e=>events.push(e),input),true);
 assert.equal(publish(s,e=>events.push(e),{...input,summary:'No change again'}),false);
 input.works[0].status='active';assert.equal(publish(s,e=>events.push(e),input),true);
 input.works[0].status='paused';assert.equal(publish(s,e=>events.push(e),input),true);
 assert.equal(new Set(events.map(e=>e.id)).size,3);
});

test('closing obsolete assignments preserves completed work and distinguishes ordinary replacements from reviews',()=>{
 const rows=projectTasks(project,[{id:'a',status:'done'},{id:'b',status:'superseded'}],{jobs:[
  {id:'w1',taskId:'a',status:'cancelled'},{id:'w2',taskId:'b',status:'cancelled',cancellation:{reason:'Replaced by the shipped route'}}
 ]});
 assert.equal(rows[0].status,'done');assert.equal(rows[1].status,'superseded');
 assert.equal(rows[1].reason,'Replaced by the shipped route');assert.doesNotMatch(rows[1].nextAction,/ревью/);
});

test('a reopened task is never reported done and only exact prior requirements get a hint',()=>{
 const api=require('../lib/accepted-tasks.cjs');
 const t={id:'a',title:'Verify',workId:'w',status:'done',description:'Object 1'};
 const store={task:()=>t},queue={jobs:[{id:'one',taskId:t.id,workId:t.workId,status:'done'}]};
 const history={tasks:api.capture(store,queue.jobs,'w')},accepted=[{workId:'w',hash:'abc',reviewIds:['r'],history}];
 t.status='planned';t.revision=7;
 const rows=()=>projectTasks(project,[t],queue,{matches:api.matches(store,[t],queue,accepted)});
 assert.equal(rows()[0].status,'planned');assert.match(rows()[0].reason,/abc/);
 t.description='Object 2';assert.doesNotMatch(rows()[0].reason,/abc/);
 t.dependsOn=['unknown'];assert.equal(rows()[0].status,'blocked');delete t.dependsOn;
 t.description='Object 1';queue.jobs[0].id='another';assert.doesNotMatch(rows()[0].reason,/abc/);
});
