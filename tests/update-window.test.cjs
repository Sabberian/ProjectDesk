const test=require('node:test'),assert=require('node:assert/strict');
const {UpdateWindow}=require('../lib/update-window.cjs');
function setup(){
 let running=2;const queue=['one','two'],started=[];
 const w=new UpdateWindow({interval:5,blockers:()=>running?[String(running)]:[],begin:(...args)=>started.push(args),changed:()=>{}});
 return {w,queue,started,finish:()=>running--,tick:()=>{if(!w.current&&queue.length)queue.shift();}};
}
test('queue stays intact until last active job finishes, only requested release is prepared once',async()=>{
 const x=setup(),a=x.w.reserve('local','3.0.65');assert.equal(x.w.view({}).busy,true);
 assert.throws(()=>x.w.reserve('local','3.0.66'));x.tick();x.finish();x.tick();
 assert.deepEqual(x.queue,['one','two']);x.finish();
 await new Promise(r=>setTimeout(r,40));assert.deepEqual(x.started,[['local','3.0.65']]);assert.equal(x.w.current,null);
 assert.throws(()=>x.w.cancel(a.id));x.w.tick(a.id);assert.equal(x.started.length,1);
});
test('cancelled callback cannot affect later reservation, failure releases unchanged queue',()=>{
 const x=setup(),a=x.w.reserve('online','3.0.65');x.w.cancel(a.id);x.tick();
 const b=x.w.reserve('local','3.0.66');x.w.tick(a.id);assert.equal(x.w.current.id,b.id);
 x.w.begin=()=>{throw Error('space')};x.finish();x.finish();x.w.tick(b.id);
 assert.equal(x.w.current,null);assert.equal(x.w.view({}).error,'space');assert.deepEqual(x.queue,['two']);x.tick();assert.deepEqual(x.queue,[]);
});
