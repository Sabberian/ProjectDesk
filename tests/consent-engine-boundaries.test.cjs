const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {randomUUID}=require('node:crypto'),{Codex}=require('../lib/codex.cjs'),{createTrace}=require('../lib/consent-trace.cjs');
const {Store}=require('../lib/store.cjs'),{Pipeline}=require('../lib/pipeline.cjs'),{sessionInfo}=require('../lib/orchestrator.cjs'),fixtures=[];
test.after(()=>{for(const root of fixtures)fs.rmSync(root,{recursive:true,force:true});});
const source=fs.readFileSync(path.join(__dirname,'../engine.cjs'),'utf8').replaceAll('\r\n','\n');
function section(start,end){const from=source.indexOf(start),to=source.indexOf(end,from+start.length);assert.ok(from>=0&&to>from,'Engine registration boundary changed');return source.slice(from,to);}
// Execute the actual engine registrations, with transport and UI notifications isolated.
// This deliberately does not reimplement the request/token/thread guards in a fixture.
function harness(enabled,role='project',agents=new Map(),trace=createTrace({enabled,write:()=>{}})){
 const root=role==='worker'?'fixture::worker:worker':'fixture',wire=[],handlers=new Map(),c=new Codex();
 c.child={stdin:{writable:true,write:value=>wire.push(JSON.parse(value))}};c.consentTrace=enabled?trace.connection():null;
 const a={client:c,threadId:'active-thread',busy:true,stopRequested:false,consent:null};agents.set(root,a);
 fs.mkdirSync(path.resolve(__dirname,'../.work'),{recursive:true});const folder=fs.mkdtempSync(path.resolve(__dirname,'../.work/consent-engine-'));fixtures.push(folder);const persistent=new Store(path.join(folder,'project'));persistent.create('Consent fixture');let context;const pipeline=new Pipeline({store:()=>persistent,changed:()=>{},specHash:()=>null,deliver:(...args)=>context.deliverDecision(...args)});
 context=vm.createContext({c,a,root,agents,require:require('node:module').createRequire(path.resolve(__dirname,'../engine.cjs')),consent:require('../lib/agent-consent.cjs'),ownsConnection:require('../lib/agent-state.cjs').ownsConnection,id:randomUUID,s:{},store:()=>persistent,send:()=>{},updateActivity:()=>{},record:()=>{},message:()=>{},sessionInfo,questionScope:key=>({session:key}),sessionKey:()=>root,isCoordinator:r=>r==='coordinator',pipeline,handle:(name,fn)=>handlers.set(name,fn)});
 vm.runInContext(section("  c.on('notification',m=>{","  c.on('disconnected'"),context);
 vm.runInContext(section("handle('consentAnswer'","\n"),context);
 vm.runInContext(section("handle('workerConsent'","\nasync function drainSupervisor"),context);
 vm.runInContext(section('function permissionLink(','\nfunction captureDecisions'),context);
 vm.runInContext(section('function legacyAnswer(','\nasync function deliverDecision'),context);
 vm.runInContext(section('async function deliverDecision(','\nfunction pipelineSnapshot('),context);
 const answer=async(token,action='accept',options,content={allow:true})=>{
  if(role==='worker')return handlers.get('workerConsent')('fixture','worker',token,action,content,options);
  if(role==='coordinator')return context.deliverDecision('coordinator',{id:'fixture-decision',kind:'permission',session:root,token},{action,content,options});
  return handlers.get('consentAnswer')(root,token,action,content,options);
 };
 return {c,a,wire,agents,answer,pipeline};
}
const request=(threadId='active-thread')=>({id:17,method:'mcpServer/elicitation/request',params:{threadId,mode:'form',serverName:'fixture',message:'fixture only',requestedSchema:{type:'object',properties:{allow:{type:'boolean'}},required:['allow']}}});
for(const role of ['project','worker','coordinator'])for(const action of ['accept','decline','cancel'])test(role+' engine rejects foreign thread/stale answers; trace preserves '+action+' wire',async()=>{
 const runs=[];
 for(const enabled of [false,true]){
  const h=harness(enabled,role);h.c.receive(request('foreign-thread'));
  assert.equal(h.a.consent,null);assert.deepEqual(h.wire,[{id:17,result:{action:'cancel',content:null}}]);
  h.c.receive(request());const old=h.a.consent.token,count=h.wire.length;
  await assert.rejects(h.answer('stale-token'),/неактуален|устарело/);assert.equal(h.wire.length,count);
  h.c.receive({method:'serverRequest/resolved',params:{requestId:17,threadId:'active-thread'}});
  assert.equal(h.a.consent,null);await assert.rejects(h.answer(old),/неактуален|устарело/);assert.equal(h.wire.length,count);
  h.c.receive(request());await h.answer(h.a.consent.token,action);if(role!=='coordinator'){const saved=h.pipeline.state('fixture').decisions.at(-1);assert.equal(saved.answerDelivery.status,'sent');assert.deepEqual(saved.response,{action});}
  assert.deepEqual(h.wire.at(-1),{id:17,result:{action,content:action==='accept'?{allow:true}:null}});
  await assert.rejects(h.answer(old),/неактуален|устарело/);assert.equal(h.wire.length,count+1);runs.push(h.wire);
 }
 assert.deepEqual(runs[0],runs[1]);
});
for(const role of ['project','worker','coordinator'])test(role+' actual engine transmits only explicit offered session metadata',async()=>{
 const h=harness(true,role),m=request();Object.assign(m.params,{serverName:'node_repl',requestedSchema:{type:'object',properties:{}},_meta:{codex_approval_kind:'mcp_tool_call',connector_id:'computer-use',persist:['session','always'],tool_params:{app:'test.exe'}}});
 h.c.receive(m);const token=h.a.consent.token;
 await assert.rejects(h.answer('stale','accept',{persist:'session'},{}));assert.equal(h.wire.length,0);
 await assert.rejects(h.answer(token,'accept',{persist:'always'},{}));assert.equal(h.wire.length,0);
 await h.answer(token,'accept',{persist:'session'},{});assert.deepEqual(h.wire.at(-1),{id:17,result:{action:'accept',content:{},_meta:{persist:'session'}}});
 await assert.rejects(h.answer(token,'accept',{persist:'session'},{}));assert.equal(h.wire.length,1);
 // The next native request is still presented; Project Desk does not cache or autoaccept.
 h.c.receive({...m,id:18});assert.ok(h.a.consent);assert.equal(h.wire.length,1);
 await h.answer(h.a.consent.token,'cancel',{persist:'session'},{});assert.deepEqual(h.wire.at(-1),{id:18,result:{action:'cancel',content:null}});
 h.c.receive(request());await assert.rejects(h.answer(h.a.consent.token,'accept',{persist:'session'}));assert.equal(h.wire.length,2);
});
for(const enabled of [false,true])test('reused RPC id on replacement connection rejects old token, trace='+enabled,async()=>{
 const agents=new Map(),rows=[],trace=createTrace({enabled,write:s=>rows.push(JSON.parse(s))}),old=harness(enabled,'project',agents,trace);
 old.c.receive(request());const oldToken=old.a.consent.token;
 const next=harness(enabled,'project',agents,trace);next.c.receive(request());const newToken=next.a.consent.token;
 old.c.receive({method:'serverRequest/resolved',params:{requestId:17,threadId:'active-thread'}});
 assert.equal(next.a.consent.token,newToken);await assert.rejects(next.answer(oldToken),/неактуален/);
 assert.equal(old.wire.length,0);assert.equal(next.wire.length,0);await next.answer(newToken);
 assert.equal(old.wire.length,0);assert.deepEqual(next.wire,[{id:17,result:{action:'accept',content:{allow:true}}}]);
 if(enabled){const incoming=rows.filter(r=>r.state==='received');assert.equal(incoming.length,2);assert.notEqual(incoming[0].connectionId,incoming[1].connectionId);assert.notEqual(incoming[0].correlationId,incoming[1].correlationId);}
});
