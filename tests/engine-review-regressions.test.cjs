const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const source=fs.readFileSync(path.resolve(__dirname,'../engine.cjs'),'utf8').replaceAll('\r\n','\n');
function section(start,end){const a=source.indexOf(start),b=source.indexOf(end,a+start.length);assert.ok(a>=0&&b>a);return source.slice(a,b);}
test('real global import reads native catalog, imports and saves it without worker-only variables',async()=>{
 const calls=[],skill={name:'fixture'},native={fixture:{enabled:false}};
 class Codex{async connect(){calls.push('connect');}async call(method){calls.push(method);return method==='skills/list'?{data:[{skills:[skill]}]}:{config:{mcp_servers:native}};}close(){calls.push('close');}}
 const context=vm.createContext({Codex,resetGlobalAgents:()=>calls.push('reset'),binary:()=>'',dataHome:'fixture',globals:{import:(skills,servers)=>{assert.deepEqual(Array.from(skills),[skill]);assert.equal(servers,native);calls.push('import');return {skills:1};},config:()=>({}),save:config=>{assert.equal(config.importResult.skills,1);calls.push('save');}}});
 vm.runInContext(section('async function importGlobals(','\nfunction resetAgent'),context);await context.importGlobals();assert.deepEqual(calls,['reset','connect','skills/list','config/read','reset','import','save','close']);
});
function harness(agent){
 const calls=[],handlers=new Map(),decision={id:'native-old',kind:'question',native:true,status:'open',session:'fixture::worker:old',workerId:'old',token:'old',questions:[{id:'choice',question:'Continue?'}]},agents=new Map(agent?[[decision.session,agent]]:[]),state={decisions:[decision]};
 const context=vm.createContext({agents,handle:(name,fn)=>handlers.set(name,fn),assertProjectOpen:()=>{},consent:require('../lib/agent-consent.cjs'),pipeline:{state:()=>state,save:()=>calls.push('save'),answer:()=>calls.push('answer'),enqueue:()=>calls.push('enqueue')},orchestration:{reply:()=>calls.push('reply'),state:()=>({jobs:[]})},store:()=>({list:()=>[],chatPage:()=>({entries:[]})}),isCoordinator:()=>false,message:()=>calls.push('message'),send:()=>{},questionScope:()=>({}),sessionKey:(_root,id)=>'fixture::worker:'+id});
 vm.runInContext(section('function nativeDecisionAgent(','\nfunction legacyAnswer'),context);vm.runInContext(section('async function deliverDecision(','\nfunction pipelineSnapshot'),context);vm.runInContext(section("handle('decisionAnswer'","\nhandle('specInit'"),context);return {context,calls,decision,handlers};
}
for(const [name,agent]of [['missing',null],['idle',{busy:false,question:{id:1},questionToken:'old'}],['changed token',{busy:true,question:{id:1},questionToken:'new'}],['stopping',{busy:true,stopRequested:true,question:{id:1},questionToken:'old'}]])test('stale native '+name+' never falls through to worker delivery',async()=>{
 const h=harness(agent);await assert.rejects(h.context.deliverDecision('fixture',h.decision,{answers:{choice:'Continue'}}),/устарел/);assert.deepEqual(h.calls,[]);assert.throws(()=>h.handlers.get('decisionAnswer')('fixture',h.decision.id,{answers:{choice:'Continue'}}),/устарел/);assert.equal(h.decision.status,'expired');assert.deepEqual(h.calls,['save']);
});
test('refresh expires a lost native question without replying or replaying it',()=>{const h=harness();h.context.captureDecisions('fixture');assert.equal(h.decision.status,'expired');assert.deepEqual(h.calls,['save']);});
test('live native answer uses exact request transport, never ordinary worker reply',async()=>{const wire=[],agent={busy:true,questionToken:'old',question:{id:17},client:{respond:(...args)=>wire.push(args)}},h=harness(agent);await h.context.deliverDecision('fixture',h.decision,{answers:{choice:'Continue'}});assert.equal(wire.length,1);assert.equal(wire[0][0],17);assert.deepEqual(JSON.parse(JSON.stringify(wire[0][1])),{answers:{choice:{answers:['Continue']}}});assert.equal(agent.question,null);assert.deepEqual(h.calls,['message','enqueue']);});
for(const status of ['completed','failed','interrupted','inProgress','unknown'])test('recovery handles confirmed '+status+' without replay or duplicate completion',async()=>{
 const calls=[],a={busy:true,threadId:'thread',turnId:'turn',client:{receive:event=>{calls.push(event);a.busy=false;}}},agents=new Map([['fixture',a]]),context=vm.createContext({agents,sessionInfo:()=>({root:'fixture'}),recovery:{inspect:async()=>({threadId:'thread',lastTurn:{id:'turn',status}})}});
 vm.runInContext(section('async function inspectActive(','\nfunction workspaceAction'),context);await context.inspectActive();await context.inspectActive();const terminal=['completed','failed','interrupted'].includes(status);assert.equal(calls.length,terminal?1:0);assert.equal(a.busy,!terminal);if(terminal)assert.equal(calls[0].params.turn.status,status);
});
test('late recovery result cannot settle a replaced session or a newer turn',async()=>{
 for(const replace of [a=>{a.turnId='new-turn';},(a,agents)=>agents.set('fixture',{...a}),a=>{a.threadId='new-thread';}]){
  const calls=[],a={busy:true,threadId:'thread',turnId:'turn',client:{receive:event=>calls.push(event)}},agents=new Map([['fixture',a]]),context=vm.createContext({agents,sessionInfo:()=>({root:'fixture'}),recovery:{inspect:async()=>{replace(a,agents);return {threadId:'thread',lastTurn:{id:'turn',status:'failed'}};}}});
  vm.runInContext(section('async function inspectActive(','\nfunction workspaceAction'),context);await context.inspectActive();assert.equal(calls.length,0);
 }
});
