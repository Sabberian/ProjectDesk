'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {retryBeforeTurn,signal,update,report}=require('../lib/turn-health.cjs');
const {teamPage}=require('../lib/team-page.cjs');
function job(){return {id:'worker',taskId:'task',attemptId:'one',status:'starting',title:'work'};}
test('early exit retries once and never repeats a dispatched, cancelled or different attempt',()=>{
 const err=Error('Codex завершился (1)'),j=job();
 assert.equal(retryBeforeTurn(err,{},j,'one',0),true);
 assert.equal(retryBeforeTurn(err,{},j,'one',1),false);
 for(const key of ['turnId','sentTurn','busy','stopRequested','resetting'])assert.equal(retryBeforeTurn(err,{[key]:true},j,'one',0),false);
 for(const changed of [{attemptId:'two'},{status:'done'},{status:'paused'},{cancellation:{}}])
   assert.equal(retryBeforeTurn(err,{}, {...j,...changed},'one',0),false);
 assert.equal(retryBeforeTurn(Error('timeout'),{},j,'one',0),false);
});
test('hidden output does not stop work, retroactively change a tool result, or expose hidden text',()=>{
 const j=job();update(j,{phase:'working'});j.status='running';
 update(j,{tool:'artifact_write',outcome:'ok'});
 update(j,{display:signal({message:'Этот контент нельзя показать. PRIVATE'})});
 const view=teamPage({jobs:[j]}).jobs[0];
 assert.equal(view.turnHealth.display,'hidden');assert.equal(view.status,'running');
 assert.equal(view.turnHealth.lastAction.tool,'artifact_write');assert.equal(view.turnHealth.phase,'working');
 assert.ok(view.turnHealth.at&&!JSON.stringify(view).includes('PRIVATE'));
 update(j,{phase:'lost'});assert.equal(report(j).phase,'lost');
 assert.equal(report(j).lastAction.outcome,'ok');
 update(j,{phase:'stopped'});assert.equal(report(j).phase,'stopped');
 j.attemptId='another';assert.equal(report(j),null);
 update(j,{phase:'unknown'});assert.equal(report(j).display,'unknown');
 assert.equal(report(j).lastAction,null);
 update(j,{phase:'failed',display:signal({code:'content_filter'})});assert.equal(report(j).display,'blocked');
 assert.equal(signal({message:'timeout'}),null);
});
test('actual engine setup loop retries initialization only, keeping task and worker ID',async()=>{
 const source=require('fs').readFileSync(require('path').join(__dirname,'../engine.cjs'),'utf8');
 const start=source.indexOf('if(!a){\n      agents.delete(root);');
 const end=source.indexOf('a.job=job;',start);
 assert.ok(start>0&&end>start);
 const agents=new Map();
 const f=require('vm').runInNewContext('(async function(root,info,job,ensureAgent){let a;const s={chatPage:()=>({entries:[]})},orchestration={state:()=>({enabled:true,jobs:[job]})};'+source.slice(start,end)+'return a;})',
 {agents,require:require('module').createRequire(require('path').resolve(__dirname,'../engine.cjs')),assertProjectOpen(){},backups:{jobs:new Map()},orchestration:{state:()=>({enabled:true})},updateFrozen:false,disconnectAgent(){}});
 const j=job();let calls=0;
 const agent=await f('worker',{root:'test'},j,async r=>{agents.set(r,{});if(++calls===1){agents.delete(r);throw Error('Соединение Codex закрыто');}});
 assert.equal(calls,2);assert.equal(agent.starting,true);
 assert.equal(j.connectionRetry.attemptId,'one');assert.equal(j.taskId,'task');
 calls=0;agents.clear();
 await assert.rejects(f('worker',{root:'test'},job(),async r=>{calls++;agents.set(r,{});agents.delete(r);throw Error('Codex завершился (1)')}),/завершился/);
 assert.equal(calls,2);
});

test('saved evidence stays separate from a connection interruption and from another worker',()=>{
 const j={...job(),workId:'work',reviewId:'review'};
 const proposal={workerId:j.id,workId:'work',commit:'a'.repeat(40),status:'staged'};
 const run={workerId:j.id,workId:'work',id:'review',status:'submitted',verdict:'pass',evidence:[{kind:'execution',receiptId:'b'.repeat(36)}]};
 const {evidence}=require('../lib/turn-health.cjs');
 update(j,{phase:'lost'});
 const proof=evidence(j,[proposal],[run]);
 assert.match(proof,/aaaaaaaaaaaa/);assert.match(proof,/bbbbbbbb/);
 assert.equal(report(j,proof).phase,'lost');
 assert.equal(evidence({...j,id:'someone-else'},[proposal],[run]),'');
});

test('connection loss in the local transport before initialize versus after dispatch',async t=>{
 const net=require('node:net'),{once}=require('node:events');
 const {Codex}=require('../lib/codex.cjs'),{interrupted}=require('../lib/turn-health.cjs');
 for(const sent of [false,true]){
  const server=net.createServer(socket=>socket.once('data',()=>socket.destroy()));
  server.listen(0,'127.0.0.1');await once(server,'listening');
  try{
   const client=new Codex();
   const js="const s=require('node:net').connect("+server.address().port+",'127.0.0.1');s.on('close',()=>process.exit(7));s.on('error',()=>process.exit(7));require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);if(m.method==='initialize'&&"+sent+")console.log(JSON.stringify({id:m.id,result:{}}));else if(m.id)s.write('drop')})";
   client.launch=()=>require('node:child_process').spawn(process.execPath,['-e',js],{windowsHide:true,env:{...process.env,ELECTRON_RUN_AS_NODE:'1'}});
   const j=job(),agent={sentTurn:sent,busy:sent};
   try{
    await client.connect();await client.call('turn/start',{},5000);
    assert.fail('transport was not closed');
   }catch(e){
    assert.match(e.message,/Codex завершился \(7\)/);
    assert.equal(retryBeforeTurn(e,agent,j,j.attemptId,0),!sent);
    interrupted(j,agent,e);assert.deepEqual(report(j).interruption,{stage:sent?'dispatch':'connect',reason:'transport'});
   }finally{client.close();}
  }finally{server.close();}
 }
});
test('intentional close and late notifications cannot overwrite a final state',()=>{
 const {interrupted}=require('../lib/turn-health.cjs'),j=job();
 interrupted(j,{sentTurn:true,stopRequested:true},Error('Соединение Codex закрыто'));
 assert.equal(report(j).phase,'stopped');assert.doesNotMatch(report(j).summary,/разрыв связи/);
 j.attemptId='new';interrupted(j,{boundAttempt:'one'},Error());assert.equal(report(j),null);
 update(j,{phase:'completed'});interrupted(j,{},Error());assert.equal(report(j).phase,'completed');
});

test('a saved result, unconfirmed old process or a sibling dispatch prevents a blind retry',()=>{
 const {retryBlock}=require('../lib/turn-health.cjs'),j=job();
 assert.equal(retryBlock(j,{},[j],[],''),null);
 assert.ok(retryBlock(j,{},[j],[],'saved'));
 assert.ok(retryBlock(j,{client:{child:{pid:12}}},[j],[],''));
 assert.ok(retryBlock(j,{},[j,{...j,id:'other'}],[],''));
 assert.ok(retryBlock(j,{},[j],[{role:'assistant'}],''));
 update(j,{display:'blocked'});assert.ok(retryBlock(j,{},[j],[],''));
});

test('late text cannot erase platform refusal, stage or retry block within an attempt',()=>{
 const j=job(),{interrupted,retryBlock}=require('../lib/turn-health.cjs');
 assert.equal(signal({text:'Этот контент нельзя показать'}),'hidden');
 assert.equal(signal({delta:'This content cannot be shown'}),'hidden');
 update(j,{phase:'working',display:signal({codexErrorInfo:'other',code:'content_filter'})});
 interrupted(j,{},Error('Соединение Codex закрыто'));
 update(j,{display:'visible'});
 assert.equal(report(j).display,'blocked');
 assert.equal(report(j).interruption.stage,'running');
 assert.ok(retryBlock(j,{},[j],[],null));
 j.attemptId='fresh';update(j,{display:'visible'});
 assert.equal(report(j).display,'visible');
 assert.equal(report(j).interruption,undefined);
});
