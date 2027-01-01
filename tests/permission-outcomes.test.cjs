const test=require('node:test'),assert=require('node:assert/strict');
const {correlation,completed,outcomes}=require('../lib/permission-outcomes.cjs');
function d(action){return {kind:'permission',native:true,id:'a',workerId:'one',session:'session',status:'answered',
 response:{action,content:'SECRET'},answerDelivery:{status:'sent'},consent:{token:'SECRET'},
 permissionLink:correlation('thread','turn','item')};}
test('permission decisions expose only explicit response and separate delivery, scoped to worker',()=>{
 const rows=[d('accept'),d('decline'),d('cancel'),{...d('accept'),status:'expired'},{...d('accept'),status:'open'},{...d('accept'),workerId:'two'}];
 const events=outcomes(rows,'one');
 assert.deepEqual(events.map(x=>x.response),['accept','decline','cancel','expired']);
 assert.ok(events.every(e=>e.toolOutcome==='unconfirmed'));
 assert.ok(!JSON.stringify(events).includes('SECRET'));
 assert.equal(outcomes(rows,null).length,5);
});
test('reconnected or unrelated calls never infer success and exact result is recorded once',()=>{
 const rows=[d('accept')],p={threadId:'thread',turnId:'turn',item:{type:'mcpToolCall',id:'item',status:'completed',result:{isError:true}}};
 for(const x of [{...p,threadId:'other'},{...p,turnId:null},{...p,item:{...p.item,id:'another'}}])assert.equal(completed(rows,'session',x),false);
 assert.equal(completed(rows,'other',p),false);
 assert.equal(completed(rows,'session',p),true);
 assert.equal(completed(rows,'session',p),false);
 assert.equal(outcomes(rows)[0].toolOutcome,'failed');
 p.item.result.isError=false;
 const fresh=[d('accept')];completed(fresh,'session',p);
 assert.equal(outcomes(JSON.parse(JSON.stringify(fresh)))[0].toolOutcome,'completed');
 assert.equal(correlation('thread','turn',undefined),null);
});
