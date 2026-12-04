const {test}=require('node:test'),assert=require('node:assert/strict'),{describe,answer}=require('../lib/agent-consent.cjs');const p={serverName:'test',message:'Allow?',mode:'form',requestedSchema:{type:'object',properties:{allow:{type:'boolean'},count:{type:'integer',minimum:1,maximum:3}},required:['allow']}};
test('consent requires explicit valid answer, never applies schema defaults',()=>{const v=describe(p);assert.throws(()=>answer(v,'accept',{}));assert.throws(()=>answer(v,'accept',{allow:'true'}));assert.throws(()=>answer(v,'accept',{allow:true,count:4}));assert.deepEqual({...answer(v,'accept',{allow:false,unexpected:'ignored'}).content},{allow:false});assert.deepEqual(answer(v,'decline'),{action:'decline',content:null});assert.deepEqual(answer(v,'cancel'),{action:'cancel',content:null});});
test('unsupported constraints and unsafe URL forms are declined',()=>{assert.throws(()=>describe({...p,requestedSchema:{type:'object',properties:{x:{type:'string',pattern:'x'}}}}));assert.throws(()=>describe({...p,mode:'url',url:'javascript:alert(1)'}));assert.equal(describe({...p,mode:'url',url:'https://example.com/'}).mode,'url');});
const native={serverName:'node_repl',message:'Allow test app?',mode:'form',requestedSchema:{type:'object',properties:{}},_meta:{codex_approval_kind:'mcp_tool_call',connector_id:'computer-use',persist:['session','always'],tool_params:{app:'test.exe'}}};
test('native session consent is explicit, never inferred from an empty form',()=>{
 const v=describe(native);assert.equal(v.sessionAllowed,true);
 for(const options of [undefined,null,{}])assert.deepEqual(JSON.parse(JSON.stringify(answer(v,'accept',{},options))),{action:'accept',content:{}});
 assert.deepEqual(JSON.parse(JSON.stringify(answer(v,'accept',{}, {persist:'session'}))),{action:'accept',content:{},_meta:{persist:'session'}});
 for(const action of ['decline','cancel'])assert.deepEqual(answer(v,action,{}, {persist:'session'}),{action,content:null});
 for(const options of [{persist:'always'},{persist:'turn'},{persist:true},{persist:'session',extra:true},[],true])assert.throws(()=>answer(v,'accept',{},options));
});
test('session scope requires exact native provider, empty form and offered capability',()=>{
 const rejected=[{serverName:'arbitrary-mcp'},{mode:'url',url:'https://example.com'},{requestedSchema:p.requestedSchema},...[
  {...native._meta,persist:['always']},{...native._meta,persist:['session','unexpected']},{...native._meta,persist:['session','session','always']},
  {...native._meta,connector_id:'other'},{...native._meta,codex_approval_kind:'other'},{...native._meta,tool_params:{app:''}},null
 ].map(_meta=>({_meta}))];
 for(const patch of rejected){const v=describe({...native,...patch});assert.equal(v.sessionAllowed,undefined);assert.throws(()=>answer(v,'accept',{}, {persist:'session'}));}
 assert.equal(describe({...native,serverName:'cua_repl',_meta:{...native._meta,persist:'session'}}).sessionAllowed,true);
 assert.throws(()=>answer({mode:'approval'},'accept',{}, {persist:'session'}));
});
