const test=require('node:test'),assert=require('node:assert/strict');
const {Codex}=require('../lib/codex.cjs'),{createTrace}=require('../lib/consent-trace.cjs');
const consent=require('../lib/agent-consent.cjs');
for(const action of ['accept','decline','cancel'])test('wire remains exact for '+action,()=>{
  const c=new Codex(),wire=[],rows=[];
  c.child={stdin:{writable:true,write:s=>wire.push(s)}};
  c.consentTrace=createTrace({enabled:true,write:s=>rows.push(JSON.parse(s))}).connection();
  const request={id:17,method:'mcpServer/elicitation/request',params:{threadId:'fixture-thread',mode:'form',serverName:'fixture',message:'SECRET_MESSAGE',requestedSchema:{type:'object',properties:{input:{type:'string'}},required:[]}}};
  const before=JSON.stringify(request);let received;
  c.on('request',m=>{received=m});c.receive(request);
  const answer=consent.answer(consent.describe(request.params),action,{input:'SECRET_INPUT'});
  c.respond(request.id,answer);
  assert.equal(received,request);assert.equal(JSON.stringify(request),before);
  assert.equal(wire[0],JSON.stringify({id:request.id,result:answer})+'\n');
  assert.ok(!JSON.stringify(rows).includes('SECRET'));
  assert.equal(rows.at(-1).state,'write');
});
test('trace disk failure cannot change the explicit RPC reply',()=>{
  const c=new Codex(),wire=[];c.child={stdin:{writable:true,write:s=>wire.push(s)}};
  c.consentTrace=createTrace({enabled:true,write:()=>{throw Error('disk full')}}).connection();
  c.receive({id:1,method:'mcpServer/elicitation/request',params:{}});
  assert.doesNotThrow(()=>c.respond(1,{action:'decline',content:null}));
  assert.equal(wire[0],'{"id":1,"result":{"action":"decline","content":null}}\n');
});
test('explicit session metadata survives Codex transport without exposing app identity in trace',()=>{
 const c=new Codex(),wire=[],rows=[];c.child={stdin:{writable:true,write:s=>wire.push(JSON.parse(s))}};
 c.consentTrace=createTrace({enabled:true,write:s=>rows.push(JSON.parse(s))}).connection();
 const request={id:52,method:'mcpServer/elicitation/request',params:{threadId:'fixture',serverName:'node_repl',message:'SECRET_APP_LABEL',mode:'form',requestedSchema:{type:'object',properties:{}},_meta:{codex_approval_kind:'mcp_tool_call',connector_id:'computer-use',persist:['session','always'],tool_params:{app:'SECRET_APP_ID'}}}};
 c.receive(request);c.respond(request.id,consent.answer(consent.describe(request.params),'accept',{}, {persist:'session'}));
 assert.deepEqual(wire,[{id:52,result:{action:'accept',content:{},_meta:{persist:'session'}}}]);assert.ok(!JSON.stringify(rows).includes('SECRET'));
});
