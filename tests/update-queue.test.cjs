const test=require('node:test'),assert=require('node:assert/strict');
const {capture,restore}=require('../lib/update-queue.cjs');
function fixture(){
 const launch={id:'update',nonce:'nonce'},project={id:'project',root:'root'},flow={},state={enabled:false,jobs:[{id:'one',taskId:'task',status:'queued'}]};
 const task={revision:1},inspect=()=>({flow,state,task:()=>task});
 const job={id:launch.id,launchNonce:launch.nonce,toVersion:'new',state:'installed',mode:'update',completedAt:new Date().toISOString(),
  resumeQueues:[{id:project.id,digest:capture(project,state,flow,()=>task)}]};
 let count=0;
 const options={read:()=>job,save:x=>assert.ok(x.queuesClaimedAt),launch,version:'new',projects:[project],inspect,enable:()=>count++};
 return {state,task,project,job,flow,options,execute(){restore(options);return count;}};
}
test('only an exact successful update may resume queued work exactly once',()=>{
 const f=fixture();assert.equal(f.execute(),1);assert.equal(f.execute(),1);
});
for(const [what,edit] of Object.entries({
 automatic:f=>f.state.autoAgents=true,pause:f=>f.flow.suspended=true,manual:f=>f.state.startHold='manual',version:f=>f.options.version='stale',
 changed:f=>f.task.revision++,rollback:f=>f.job.mode='rollback',stale:f=>f.job.completedAt='2020-01-01',
 closed:f=>f.project.closedAt='today',replay:f=>f.job.queuesClaimedAt='earlier',running:f=>f.state.jobs[0].status='running',
 uncertain:f=>f.flow.activeDispatch={},unrelated:f=>f.options.launch.nonce='bad',failed:f=>f.job.state='failed'
}))test('no automatic queue restoration after '+what,()=>{const f=fixture();edit(f);assert.equal(f.execute(),0)});
test('failed claim starts nothing',()=>{const f=fixture();f.options.save=()=>{throw Error('disk')};assert.throws(f.execute);assert.equal(f.execute(),0)});

test('previous digest only resumes unchanged defaults, unknown versions stop',()=>{
 for(const mode of ['old','newSlot','unknown','changed','modern']){
  const f=fixture(),row=f.job.resumeQueues[0];f.job.fromVersion='3.0.68';
  row.digest=require('node:crypto').createHash('sha256').update(JSON.stringify(['project','root',null,[],[['one','task',null,null,null,null,null,{revision:1}]]])).digest('hex');
  if(mode==='newSlot')f.state.preparationSlots=1;
  if(mode==='unknown')row.schema=3;
  if(mode==='changed')f.task.revision++;
  if(mode==='modern')row.schema=2;
  assert.equal(f.execute(),mode==='old'?1:0);
 }
});

test('idle queue resumes only with unchanged active directions and no unresolved decision',()=>{
 for(const mode of ['idle','new','manual','closed','unknown','open','changed']){
  const f=fixture();f.state.jobs=[];f.flow.works=[{id:'same',status:'active'}];
  const row=f.job.resumeQueues[0];row.schema=2;
  row.digest=capture(f.project,f.state,f.flow,()=>null);
  assert.ok(row.digest);
  if(mode==='new')f.state.jobs.push({status:'queued'});
  if(mode==='manual')f.flow.suspended=true;
  if(mode==='closed')f.flow.works[0].status='done';
  if(mode==='changed')f.flow.works[0].updatedAt='later';
  if(mode==='unknown')f.flow.decisions=[{answerDelivery:{status:'unknown'}}];
  if(mode==='open')f.flow.decisions=[{status:'open'}];
  assert.equal(f.execute(),mode==='idle'?1:0);
 }
});

test('passive listeners never restore pending dispatches or remove manual holds',()=>{
 const {passive}=require('../lib/update-queue.cjs');
 const state={jobs:[{status:'paused'}]},flow={works:[{status:'active',waitForReply:'proof'}],inbox:[],decisions:[]};
 assert.equal(passive(state,flow),true);
 for(const change of [{startHold:'manual'},{reviewError:'error'},{jobs:[{status:'queued'}]}])
  assert.equal(passive({...state,...change},flow),false);
 for(const change of [{works:[]},{inbox:[{}]},{activeDispatch:{}},{decisions:[{status:'open'}]},{works:[...flow.works,{status:'active'}]}])
  assert.equal(passive(state,{...flow,...change}),false);
});
