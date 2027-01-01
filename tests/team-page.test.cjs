const test=require('node:test'),assert=require('node:assert/strict'),{teamPage}=require('../lib/team-page.cjs');
test('large team pages prioritize failures without losing filtered history or exposing assignments',()=>{
 const state={enabled:true,jobs:Array.from({length:317},(_,i)=>({id:String(i),taskId:'t'+i,createdAt:new Date(i*1000).toISOString(),status:i===316?'running':i===315?'failed':i===314?'queued':i>290?'failed':'done',assignment:'PRIVATE',reason:i===315?'missing scope':''}))};
 let reads=0;
 const page=teamPage(state,{},()=>{reads++;return {lastMessage:'a'.repeat(25000)}});
 assert.equal(reads,10);assert.equal(page.total,317);assert.equal(page.nextOffset,10);
 assert.ok(page.jobs.some(j=>j.status==='queued'));assert.equal(page.jobs[1].reason,'missing scope');assert.equal(page.jobs[0].messageTruncated,true);
 assert.ok(JSON.stringify(page).length<12000&&!JSON.stringify(page).includes('PRIVATE'));
 assert.equal(teamPage(state,{taskId:'t2'}).jobs[0].id,'2');
 assert.equal(teamPage(state,{status:'done',offset:310}).nextOffset,null);
 const ids=new Set();for(let n=0;n<317;n+=10)for(const j of teamPage(state,{offset:n}).jobs)ids.add(j.id);
 assert.equal(ids.size,317);assert.throws(()=>teamPage(state,{limit:13}));
});
test('supervisor sees available parallelism across pages without changing the queue',()=>{
 const state={enabled:true,autoAgents:true,nextBatch:[{taskId:'b'}],jobs:[{status:'running',taskId:'a'},{status:'queued',taskId:'b'}]};
 let view=teamPage(state,{limit:1},()=>({}));assert.equal(view.capacity.busy,1);assert.equal(view.capacity.additional,1);
 state.startHold='pause';view=teamPage(state,{},()=>({}));assert.equal(view.capacity.additional,0);
});
test('completed and follow-up assignments cannot take writes from team messages',()=>{
 const jobs=['done','running','queued','paused','running'].map((status,i)=>({
   id:String(i),taskId:'t'+i,status,followUp:i>0&&i<4,workspaceWritePaths:['private-path']
 }));
 const page=teamPage({enabled:true,jobs});
 for(const row of page.jobs)assert.equal(row.discussionOnly,row.id==='4'?undefined:true);
 assert.equal(page.jobs.length,5);
 assert.ok(!JSON.stringify(page).includes('private-path'));
});
