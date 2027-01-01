const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {Store}=require('../lib/store.cjs'),{Pipeline}=require('../lib/pipeline.cjs'),ledger=require('../lib/dispatch-ledger.cjs');
function fixture(t){const base=fs.mkdtempSync(path.resolve(__dirname,'../.work/dispatch-')),store=new Store(path.join(base,'project'));store.create('Delivery');t.after(()=>fs.rmSync(base,{recursive:true,force:true}));const make=()=>new Pipeline({store:()=>store,changed:()=>{},specHash:()=>null});const pipeline=make();pipeline.resume(store.root);pipeline.enqueue(store.root,{id:'event-one',kind:'user',text:'Work once'});return {store,pipeline,root:store.root,make};}
test('uncertain send survives restart, reserves legacy replay IDs and does not authorize another send',t=>{
 const f=fixture(t),record=ledger.begin(f.pipeline,f.root,f.pipeline.pending(f.root));ledger.sending(f.pipeline,f.root,record.id,'thread');
 assert.equal(require('../lib/event-receipts.cjs').has(f.store,'event-one'),true);
 const restored=f.make();restored.resume(f.root);const same=ledger.begin(restored,f.root,restored.pending(f.root));assert.equal(same.status,'sending');assert.equal(same.id,record.id);assert.equal(restored.pending(f.root).length,1);assert.throws(()=>ledger.sending(restored,f.root,same.id,'thread'),/сверки/);assert.throws(()=>ledger.finish(restored,f.root),/не подтверждена/);
});
test('accepted delivery recovers an interrupted acknowledgement without repeating the external call',t=>{
 const f=fixture(t),record=ledger.begin(f.pipeline,f.root,f.pipeline.pending(f.root));ledger.sending(f.pipeline,f.root,record.id,'thread');ledger.accepted(f.pipeline,f.root,record.id,'turn');
 f.pipeline.enqueue(f.root,{id:'new-event',text:'Keep this event'});const ack=f.pipeline.acknowledge.bind(f.pipeline);f.pipeline.acknowledge=(...args)=>{ack(...args);throw Error('crash after ack');};assert.throws(()=>ledger.finish(f.pipeline,f.root),/crash/);
 const restored=f.make();restored.resume(f.root);assert.equal(restored.state(f.root).activeDispatch.status,'accepted');ledger.finish(restored,f.root);assert.deepEqual(restored.pending(f.root).map(e=>e.id),['new-event']);assert.equal(restored.state(f.root).activeDispatch,undefined);
 assert.equal(JSON.parse(fs.readFileSync(f.store.resolve('.orchestrator/dispatch-receipts/'+record.id+'.json'))).turnId,'turn');
});
test('history reconciliation matches an exact message marker and missing history never means safe replay',async t=>{
 const f=fixture(t),record=ledger.begin(f.pipeline,f.root,f.pipeline.pending(f.root));ledger.sending(f.pipeline,f.root,record.id,'thread');const calls=[];
 const client={call:async(method,args)=>{calls.push(method);if(method==='thread/read')return {thread:{id:'thread'}};if(method==='thread/turns/list')return {data:[{id:'turn',status:'completed'}]};return {data:[{turnId:'turn',item:{type:'userMessage',id:'native-id',content:[{type:'text',text:ledger.marker(record)+'\nWork once'}]}}]};}};
 assert.deepEqual(await ledger.reconcile(client,record),{found:true,turnId:'turn',scope:'delivery-observed-in-history'});assert.ok(!calls.includes('turn/start'));
 client.call=async(method)=>method==='thread/read'?{thread:{id:'thread'}}:{data:[]};assert.equal((await ledger.reconcile(client,record)).found,false);assert.equal(record.status,'sending');
});

test('uncertain initial delivery checks once without sending or releasing a manual pause',async t=>{
 const f=fixture(t),record=ledger.begin(f.pipeline,f.root,f.pipeline.pending(f.root)),state=f.pipeline.state(f.root);
 let count=0;const miss=()=>{count++;return false};
 assert.equal(await ledger.confirmAfterLoss(state,undefined,miss),false);assert.equal(count,0);
 ledger.sending(f.pipeline,f.root,record.id,'thread');f.pipeline.suspend(f.root);
 assert.equal(await ledger.confirmAfterLoss(state,'sending',miss),false);assert.equal(count,0);
 assert.equal(await ledger.confirmAfterLoss(state,'prepared',miss),false);assert.equal(count,1);
 assert.equal(await ledger.confirmAfterLoss(state,'prepared',()=>{throw Error('unavailable')}),false);
 assert.equal(await ledger.confirmAfterLoss(state,'prepared',()=>{ledger.accepted(f.pipeline,f.root,record.id,'turn');ledger.finish(f.pipeline,f.root);return true}),true);
 assert.equal(state.suspended,true);assert.equal(state.activeDispatch,undefined);assert.equal(state.inbox.length,0);
});
