const test=require('node:test'),assert=require('node:assert/strict');
const {preflight,copyBlock}=require('../lib/execution-preflight.cjs');
test('preflight separates owner, agent and managed work',()=>{
 const w={id:'1',status:'active',kind:'general'},s={works:[w],decisions:[]};
 const p=preflight(s,[{id:'a',active:true,agentAllowed:true},{active:true},{id:'b',active:false,agentAllowed:true}],'restricted');
 assert.deepEqual(p.agentRecipes,['a']);assert.equal(p.ownerOnly,1);
 assert.equal(p.copy[0].blockedBy,'managed_code_work_required');
 w.kind='code';assert.equal(copyBlock(s,w),null);
 s.decisions.push({workId:'1'});assert.equal(copyBlock(s,w),'pending_work_decision');
 s.suspended=true;assert.equal(copyBlock(s,w),'project_suspended');
});

test('preflight matches the host even when UI displays an active work as waiting',()=>{
 const w={id:'a',kind:'code',status:'waiting_user',attention:'dependency'};
 const s={works:[w],decisions:[]};
 const check=status=>preflight(s,[],'restricted',id=>({...w,id,status})).copy[0].blockedBy;
 assert.equal(check('active'),null);
 assert.equal(check('paused'),'work_not_active');
 assert.equal(copyBlock(s,w),'work_not_active');
 s.decisions=[{workId:w.id}];assert.equal(check('active'),'pending_work_decision');
 s.suspended=true;assert.equal(check('active'),'project_suspended');
});
