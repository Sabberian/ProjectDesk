const test=require('node:test'),assert=require('node:assert/strict');
const {Orchestrator}=require('../lib/orchestrator.cjs');
const {budget}=require('../lib/memory-admission.cjs');
test('worker budget validates independently of system floor',()=>{
 for(const n of [0,128,4096])assert.equal(budget(n,4096),n);
 for(const n of [1,-1,4097,512.2,'512',null])assert.throws(()=>budget(n,4096));
});
test('shared budget holds a second project until a peak reservation is released',()=>{
 const limits={freeMB:8192,cpu:8,workerBudgetMB:1024};
 const ctx={state:()=>({jobs:[],maxAgents:4}),resources:()=>limits,store:()=>({task:()=>({execution:{memoryMB:512,writePaths:[]}})})};
 const check=held=>Orchestrator.prototype.reason.call(ctx,'second',{id:'new'},held);
 const busy=[{root:'first',job:{id:'old',plan:{memoryMB:512,cpu:1,exclusive:[],writePaths:[]},reservedPeakMB:768}}];
 assert.match(check(busy),/256 из 1024/);
 assert.equal(check([]),null);
 limits.workerBudgetMB=128;
 assert.match(check([]),/Увеличьте бюджет/);
 limits.workerBudgetMB=0;
 assert.equal(check(busy),null);
 limits.freeMB=900;
 assert.match(check([]),/Недостаточно свободной памяти/);
});
test('fresh thread has a readable status, other errors are preserved',()=>{
 const {summary}=require('../lib/network-errors.cjs');
 assert.match(summary('thread abc is not materialized yet; thread/turns/list is unavailable before first user message'),/первое сообщение/);
 assert.equal(summary('other'), 'other');
});
