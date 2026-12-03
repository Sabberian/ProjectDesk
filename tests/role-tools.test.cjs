const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {Store}=require('../lib/store.cjs');
const {Client}=require('@modelcontextprotocol/sdk/client/index.js'),{StdioClientTransport}=require('@modelcontextprotocol/sdk/client/stdio.js');
test('reviewer catalog is smaller and hidden mutations cannot be invoked by name',async t=>{
 const base=path.resolve(__dirname,'../.work');fs.mkdirSync(base,{recursive:true});const root=fs.mkdtempSync(path.join(base,'role-tools-'));
 const store=new Store(root);store.create('Role fixture');t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const client=new Client({name:'role-test',version:'1'});
 await client.connect(new StdioClientTransport({command:process.execPath,args:[path.resolve(__dirname,'../mcp.cjs'),root],env:{...process.env,PROJECT_DESK_ROLE:'reviewer:code'}}));
 try{
  const names=(await client.listTools()).tools.map(x=>x.name);
  assert.ok(names.includes('project_context'));assert.ok(names.includes('review_submit'));
  for(const name of ['task_save','review_accept','work_create','portfolio_message','build_run'])assert.ok(!names.includes(name),name);
  const denied=await client.callTool({name:'task_save',arguments:{title:'Forbidden'}});
  assert.equal(denied.isError,true);assert.match(denied.content[0].text,/недоступен/);assert.equal(store.list('tasks').length,0);
 }finally{await client.close();}
});
