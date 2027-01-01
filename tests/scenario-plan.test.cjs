const test=require('node:test'),assert=require('node:assert/strict'),{plan}=require('../lib/scenario-plan.cjs');
const item=id=>({id,test:'test-v1',input:'a'.repeat(64),profile:'b'.repeat(64)});
test('bad configuration, cycles or missing dependency affect only their own descendants',()=>{
 const scenarios=[{id:'bad'}, {...item('child'),needs:['bad']},{...item('cycle'),needs:['cycle']},{...item('missing'),needs:['x']},item('A'),item('B')];
 const r=plan(null,{scenarios});assert.deepEqual(r.batches[0].ids,['A','B']);assert.equal(r.scenarios.filter(x=>x.status==='blocked').length,4);
});
test('reuse a matching onboarding observation, never replay partial or ambiguous operations',()=>{
 const setup=item('setup'),next={...item('test'),needs:['setup']},scenarios=[setup,next];
 const scope=plan(null,{scenarios}).scenarios[0].scope;
 const record={id:'setup',scope,snapshot:'e'.repeat(64),verdict:'pass',committed:true};
 const store={readChunk:()=>({text:JSON.stringify(record),nextOffset:null,hash:'d'.repeat(64)})};
 setup.record='files/setup.json';assert.deepEqual(plan(store,{scenarios}).batches[0].ids,['test']);
 for(const v of ['failed','partial','blocked']){record.verdict=v;assert.deepEqual(plan(store,{scenarios}).batches,[])}
 record.verdict='pass';setup.input='f'.repeat(64);assert.equal(plan(store,{scenarios}).scenarios[0].reason,'input-changed');
 assert.equal(plan(null,{scenarios}).scenarios[0].reason,'unknown-outcome');
});

const {inspect,finalize}=require('../lib/scenario-result.cjs');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
function example(){
 const policy={parts:['player','chunk'],expected:{side:'north',server:true,item:'test:crystal',x:10}};
 const x={...item('craft'),policy};
 const scope=plan(null,{scenarios:[x]}).scenarios[0].scope;
 const operation={event:'consume-1',object:'entity-42',spent:1,applied:true};
 const save={event:operation.event,generation:'g1',complete:true,parts:policy.parts.map((name,i)=>({name,generation:'g1',sha256:String(i).repeat(64)}))};
 const r={format:2,id:x.id,scope,operation,save};
 const snapshot=inspect(r,policy).snapshot;
 r.checks={snapshot,event:operation.event,object:operation.object,actual:{...policy.expected}};
 x.record='files/craft.json';x.currentSnapshot=snapshot;
 const run=()=>plan({readChunk:()=>({text:JSON.stringify(r),hash:'d'.repeat(64),nextOffset:null})},{scenarios:[x,{...item('next'),needs:[x.id]}]});
 return {policy,x,r,run};
}
test('partial action is not rescheduled, recheck only the existing object',()=>{
 const {run,r}=example();
 r.checks.actual={side:'south',server:false,item:42};
 const row=run().scenarios[0];assert.equal(row.detail.spent,1);assert.equal(row.detail.object,'entity-42');
 assert.deepEqual(row.detail.mismatches.map(x=>x.code),['side','server','item','x']);
 assert.equal(row.detail.replayOperation,false);assert.deepEqual(run().batches,[]);
 r.checks.object='other';assert.equal(run().scenarios[0].reason,'unverified-snapshot');
 delete r.save;assert.equal(run().scenarios[0].detail.next,'save-existing-object');
 r.operation.applied=false;assert.equal(run().scenarios[0].reason,'operation-uncertain');
});
test('mixed, incomplete and stale snapshots never unlock dependent actions',()=>{
 const {run,r,x}=example();
 assert.deepEqual(run().batches[0].ids,['next']);
 r.save.parts[1].generation='old';assert.equal(run().scenarios[0].reason,'mixed-snapshot');
 r.save.parts[1].generation='g1';x.currentSnapshot='a'.repeat(64);
 assert.equal(run().scenarios[0].reason,'snapshot-changed');
 r.save.complete=false;assert.equal(run().scenarios[0].reason,'save-incomplete');
 r.format=undefined;r.verdict='pass';r.committed=true;assert.deepEqual(run().batches,[]);
 x.record='';assert.deepEqual(run().batches,[]);
});
test('repeat close publishes exactly once, conflicting or partial ticks cannot replace a result',t=>{
 const {policy,r}=example();
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pd-result-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const copy=structuredClone(r);
 assert.equal(finalize(dir,r,policy).reused,false);
 assert.equal(finalize(dir,copy,policy).reused,true);
 copy.operation.spent=2;assert.throws(()=>finalize(dir,copy,policy),/Конфликт/);
 copy.save.complete=false;assert.equal(finalize(dir,copy,policy).committed,false);
 assert.deepEqual(fs.readdirSync(dir),[r.scope+'.json']);
 assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir,r.scope+'.json'))),r);
});

function gameExample(){
 const {r,x,policy,run}=example();
 policy.lifecycle={launchMs:40000,saveMs:5000,preflightLimit:3};
 x.record=undefined;r.scope=plan(null,{scenarios:[x]}).scenarios[0].scope;x.record='files/craft.json';
 const job='launch-1',event=r.operation.event,generation=r.save.generation;
 const trace=r.trace={job,inputs:x.input,preflights:1,ended:true,events:[]};
 const launch={pid:1,born:10,job},java={pid:2,born:11,job},reload={pid:2,born:12,job};
 const push=(type,props)=>trace.events.push({type,ms:trace.events.length*1000,...props});
 push('launcherStarted',launch);push('metadataReady',{before:x.input,after:x.input,writable:true});
 push('javaStarted',{...java,exclusive:true});push('worldReady',java);push('testStarted',{...java,event});
 push('checkpoint',{...java,event,action:'pause',confirmed:true});push('saving',java);push('saved',{...java,generation});
 push('exited',{...java,code:0});push('reopened',reload);
 const snapshot=require('node:crypto').createHash('sha256').update(JSON.stringify([r.scope,event,r.operation.object,generation,r.save.parts.map(p=>[p.name,p.sha256]).sort()])).digest('hex');
 x.currentSnapshot=r.checks.snapshot=snapshot;
 push('verified',{...reload,snapshot,event,generation});
 return {r,x,trace,run};
}
test('preflight failure spends no gameplay attempt and cannot schedule a retry',()=>{
 const {trace,r,run}=gameExample();
 trace.events.length=1;trace.failure={stage:'launcherStarted',code:'metadata-missing'};
 delete r.operation;delete r.save;delete r.checks;
 const held=run().scenarios[0];
 assert.equal(held.reason,'preflight_failed');assert.equal(held.detail.attempt,0);
 assert.equal(held.detail.next,'wait-for-changed-inputs');
 assert.equal(run().batches.length,0);
 trace.preflights=3;assert.equal(run().scenarios[0].detail.next,'review-preflight-budget');
});
test('session job and birth time, checkpoint, generation, save deadline and second entry are required',()=>{
 assert.equal(gameExample().run().scenarios[0].reason,'snapshot-unavailable');
 for(const change of [
  x=>x.trace.events[3].born++,x=>x.trace.events[2].exclusive=false,x=>x.trace.events[1].writable=false,
  x=>x.trace.events[5].confirmed=false,x=>x.trace.events[7].generation='old',x=>x.trace.events[9].born=11,
  x=>x.trace.events.slice(7).forEach(e=>e.ms+=6000),x=>x.r.save.parts[0].generation='old',
  x=>x.trace.events.pop(),x=>x.trace.ended=false,x=>x.trace.inputs='0'.repeat(64)
 ]){
  const x=gameExample();change(x);assert.equal(x.run().scenarios[0].status,'review');assert.deepEqual(x.run().batches,[]);
 }
});

function stagedExample(dir,files){
 const {r,x,trace}=gameExample();
 const digest=b=>require('node:crypto').createHash('sha256').update(b).digest('hex');
 x.policy.lifecycle.files={player:'files/player.dat',chunk:'files/region.mca'};
 fs.mkdirSync(path.join(dir,'files'),{recursive:true});
 for(const p of r.save.parts){
  const source=files[p.name];
  p.sha256=digest(source);
  fs.writeFileSync(path.join(dir,x.policy.lifecycle.files[p.name]),source);
 }
 r.scope=plan(null,{scenarios:[{...x,record:undefined}]}).scenarios[0].scope;
 x.currentSnapshot=r.checks.snapshot=trace.events.at(-1).snapshot=digest(JSON.stringify([r.scope,r.operation.event,r.operation.object,r.save.generation,r.save.parts.map(p=>[p.name,p.sha256]).sort()]));
 fs.writeFileSync(path.join(dir,x.record),JSON.stringify(r));
 return {scenarios:[x,{...item('next'),needs:[x.id]}]};
}
test('closed staged save is verified from bytes, not just a matching JSON snapshot',t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'pd-save-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const s=new (require('../lib/store.cjs').Store)(dir);s.create('save');
 const input=stagedExample(dir,{player:Buffer.from('abc'),chunk:Buffer.from('123')});
 const run=()=>plan(s,input);
 assert.equal(run().scenarios[0].status,'recorded');
 assert.deepEqual(run().batches[0].ids,['next']);
 fs.writeFileSync(s.resolve('files/region.mca'),'124');
 assert.equal(run().scenarios[0].detail.next,'recover-snapshot');
 assert.deepEqual(run().batches,[]);
 fs.unlinkSync(s.resolve('files/region.mca'));
 assert.equal(run().scenarios[0].reason,'snapshot-unavailable');
 const {matches}=require('../lib/scenario-snapshot.cjs');
 const row={name:'chunk',sha256:require('crypto').createHash('sha256').update('abc').digest('hex')};
 for(const file of ['files/../player.dat','files/con.dat','files/.hidden/a.dat','files/a.dat:stream','files/player.dat']){
  const budget={bytes:1024n,count:3};
  assert.equal(matches(s,{chunk:file,player:'files/player.dat'},[row,{...row,name:'player'}],budget),false);
 }
});

test('visible UI requires the correct active scope, successful worker and failing negative control',()=>{
 const {policy,r}=example();
 policy.ui={scope:'results',target:'count',worker:true};
 const visible={scope:'results',target:'count',visible:true,active:true,applicationError:false,workerStarted:true};
 const before={...visible,applicationError:true,workerStarted:false};
 const result=(after,negative=before)=>inspect({...r,checks:{...r.checks,ui:{after,negative}}},policy);
 assert.equal(result(visible).committed,true);
 assert.equal(result(before).reason,'ui-result');
 for(const patch of [{visible:false},{active:false},{scope:'background'},{target:'wrong'},{workerStarted:false},{applicationError:true}])
  assert.equal(result({...visible,...patch}).committed,false);
 for(const negative of [null,visible,{...before,target:'other'},{...before,visible:false},{}])
  assert.equal(result(visible,negative).reason,'ui-control');
 assert.equal(inspect(r,policy).committed,false);
});
