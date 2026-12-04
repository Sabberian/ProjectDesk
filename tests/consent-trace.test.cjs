const test=require('node:test'),assert=require('node:assert/strict');
const {createTrace}=require('../lib/consent-trace.cjs');
function request(id=7){return {id,method:'mcpServer/elicitation/request',params:{threadId:'SECRET_THREAD',turnId:'SECRET_TURN',mode:'form',requestedSchema:{type:'object',properties:{SECRET_KEY:{type:'string',default:'SECRET_DEFAULT'}}},_meta:{SECRET_META:'SECRET_VALUE'}}};}
test('trace never emits values or arbitrary keys; transport IDs become local aliases',()=>{
  let log='';const trace=createTrace({enabled:true,write:s=>log+=s}),c=trace.connection();
  c.received(request());c.record('explicit-answer',7,{action:'accept',content:{SECRET_CONTENT:'SECRET_VALUE'}});
  assert.ok(!log.includes('SECRET'));const rows=log.trim().split('\n').map(JSON.parse);
  assert.equal(rows[1].action,'accept');assert.equal(rows[0].correlationId,rows[1].correlationId);
  assert.notEqual(rows[0].requestId,7);
});
test('duplicate IDs retain connection boundaries and create fresh request correlations',()=>{
  const rows=[];const trace=createTrace({enabled:true,write:s=>rows.push(JSON.parse(s))});
  const a=trace.connection(),b=trace.connection();a.received(request());a.received(request());b.received(request());
  assert.equal(new Set(rows.map(r=>r.correlationId)).size,3);
  assert.equal(rows[0].connectionId,rows[1].connectionId);assert.notEqual(rows[0].connectionId,rows[2].connectionId);
});
test('off by default; disk errors never escape to permission path',()=>{
  const off=createTrace({write:()=>assert.fail('disabled trace wrote')});off.connection().received(request());
  const failed=createTrace({enabled:true,write:()=>{throw Error('disk full')}});
  assert.doesNotThrow(()=>failed.connection().received(request()));assert.equal(failed.stats().stopped,true);
});
test('session-wide event and byte caps cannot be raised',()=>{
  let count=0;const trace=createTrace({enabled:true,maxEvents:10000,write:()=>count++});
  const c=trace.connection();for(let i=0;i<2000;i++)c.received(request(i));
  assert.ok(count<=1000);assert.ok(trace.stats().bytes<=1048576);
  const tiny=createTrace({enabled:true,maxBytes:1,write:()=>assert.fail('exceeded cap')});tiny.connection().received(request());
});
test('resolved and disconnected requests cannot receive later trace answers',()=>{
  const rows=[];const t=createTrace({enabled:true,write:s=>rows.push(JSON.parse(s))}),c=t.connection();
  c.received(request());c.record('resolved',7);c.record('explicit-answer',7,{action:'accept'});
  assert.equal(rows.length,2);c.received(request(8));c.disconnect();c.record('write',8);assert.equal(rows.length,4);
});
