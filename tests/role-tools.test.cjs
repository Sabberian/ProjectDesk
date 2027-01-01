const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {Store}=require('../lib/store.cjs');
const {Client}=require('@modelcontextprotocol/sdk/client/index.js'),{StdioClientTransport}=require('@modelcontextprotocol/sdk/client/stdio.js');
test('reviewer catalog is smaller and hidden mutations cannot be invoked by name',async t=>{
 const base=path.resolve(__dirname,'../.work');fs.mkdirSync(base,{recursive:true});const root=fs.mkdtempSync(path.join(base,'role-tools-'));
 const store=new Store(root);store.create('Role fixture');t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const client=new Client({name:'role-test',version:'1'});
 await client.connect(new StdioClientTransport({command:process.execPath,args:[path.resolve(__dirname,'../mcp.cjs'),root],env:{...process.env,PROJECT_DESK_WORKTREE:'',PROJECT_DESK_TASK_ID:'',PROJECT_DESK_GLOBAL_ROOT:'',PROJECT_DESK_ROLE:'reviewer:code'}}));
 try{
  const names=(await client.listTools()).tools.map(x=>x.name);
  const snap={strict:{xp:30},inventory:{},research:[]};
  const match=await client.callTool({name:'migration_check',arguments:{before:snap,after:snap,allow:[]}});
  assert.equal(JSON.parse(match.content[0].text).matches,true);
  assert.ok(names.includes('project_context'));assert.ok(names.includes('review_submit'));assert.ok(names.includes('review_withdraw'));
  for(const name of ['task_save','review_accept','work_create','portfolio_message','build_run'])assert.ok(!names.includes(name),name);
  const denied=await client.callTool({name:'task_save',arguments:{title:'Forbidden'}});
  assert.equal(denied.isError,true);assert.match(denied.content[0].text,/недоступен/);assert.equal(store.list('tasks').length,0);
 }finally{await client.close();}
});

test('workspace recovery is supervisor-only even for broad/default catalogs',()=>{
 const {allowed,supervisorOnly}=require('../lib/role-tools.cjs');
 for(const role of ['worker','worker:documentary','reviewer:code','reviewer:requirements','reviewer:integration','coordinator','',undefined,'unknown']){
  assert.equal(supervisorOnly('workspace_recover',role),false);
  if(role!=='unknown'){const catalog=allowed(role);if(catalog)assert.equal(catalog.has('workspace_recover'),false);}
 }
 assert.equal(supervisorOnly('workspace_recover','supervisor'),true);
 assert.equal(supervisorOnly('project_context','worker'),true);
});
test('source methods override unrestricted roles and require distinct capabilities',()=>{
 const {allowed,sourceAllowed}=require('../lib/role-tools.cjs');
 for(const role of [undefined,'supervisor','worker:documentary','reviewer:code','reviewer:integration']){
  for(const name of ['source_list','source_read','source_configure','source_revoke'])
   assert.equal(sourceAllowed(role,name,{worker:true,admin:true}),false,role+':'+name);
 }
 assert.equal(allowed('coordinator'),null);assert.equal(allowed('supervisor'),null);
 for(const name of ['source_list','source_read']){
  assert.equal(allowed('worker').has(name),true);
  assert.equal(sourceAllowed('worker',name,{worker:true}),true);
  assert.equal(sourceAllowed('worker',name,{admin:true}),false);
  assert.equal(sourceAllowed('coordinator',name,{worker:true,admin:true}),false);
 }
 for(const name of ['source_configure','source_revoke']){
  assert.equal(sourceAllowed('coordinator',name,{admin:true}),true);
  assert.equal(sourceAllowed('coordinator',name,{worker:true}),false);
  assert.equal(sourceAllowed('worker',name,{admin:true}),false);
 }
});
test('unprivileged MCP roles cannot discover or call source methods',async t=>{
 const base=path.resolve(__dirname,'../.work');fs.mkdirSync(base,{recursive:true});
 const root=fs.mkdtempSync(path.join(base,'source-role-'));
 new Store(root).create('Source role fixture');t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 for(const role of ['supervisor','coordinator','worker:documentary','reviewer:code','']){
  const client=new Client({name:'source-role-test',version:'1'});
  await client.connect(new StdioClientTransport({command:process.execPath,args:[path.resolve(__dirname,'../mcp.cjs'),root],
   env:{...process.env,PROJECT_DESK_WORKTREE:'',PROJECT_DESK_TASK_ID:'',PROJECT_DESK_GLOBAL_ROOT:'',PROJECT_DESK_ROLE:role,PROJECT_DESK_SOURCE_TOKEN:'',PROJECT_DESK_SOURCE_ADMIN_TOKEN:'',PROJECT_DESK_BRIDGE:''}}));
  try {
   const names=(await client.listTools()).tools.map(x=>x.name);
   for(const name of ['source_list','source_read','source_configure','source_revoke']){
    assert.ok(!names.includes(name));assert.equal((await client.callTool({name,arguments:{}})).isError,true);
   }
  }finally{await client.close();}
 }
});
