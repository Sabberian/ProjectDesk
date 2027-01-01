'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),path=require('path');
const {Store}=require('../lib/store.cjs');
const {materialize}=require('../lib/artifact-patch.cjs');
const {Client}=require('@modelcontextprotocol/sdk/client/index.js'),{StdioClientTransport}=require('@modelcontextprotocol/sdk/client/stdio.js');
function fixture(t){
 const base=path.resolve(__dirname,'../.work');fs.mkdirSync(base,{recursive:true});
 const dir=fs.mkdtempSync(path.join(base,'patch-')),store=new Store(dir);store.create('Patch');
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const file='files/source.cjs',content='// Проверка 🌐\r\nlet a=1;\r\nlet b=2;\r\n',expectedHash=store.writeArtifact(file,content).hash;
 const args={path:file,expectedHash,edits:[{before:'b=2',after:'b=3'},{before:'a=1',after:"a='$&'"}]};
 return {store,file,content,args};
}
test('exact simultaneous UTF-8 edits retain CRLF and reject stale, ambiguous, overlapping or binary input',t=>{
 const {store,file,content,args}=fixture(t),m=opts=>materialize(store,{...args,...opts});
 const out=m({});
 assert.equal(out.content,"// Проверка 🌐\r\nlet a='$&';\r\nlet b=3;\r\n");
 for(const bad of [{edits:[]},{expectedHash:'a'.repeat(64)},{path:'files/../a'},{edits:[{before:'let',after:'z'}]},{edits:[args.edits[0],{before:'b=',after:''}]},{edits:[{before:'wrong',after:'a'}]}])assert.throws(()=>m(bad));
 assert.equal(store.documentInfo(file).text,content);
 const data=store.writeArtifact('files/binary','/w==','base64');
 assert.throws(()=>m({path:data.path,expectedHash:data.hash}));
 store.writeArtifact(file,'new','utf8',args.expectedHash);
 assert.throws(()=>store.writeArtifact(file,out.content,out.encoding,out.expectedHash));
 assert.equal(store.documentInfo(file).text,'new');
});
test('real static worker sends patch through the normal artifact bridge and no stale second write',async t=>{
 const {store,file,args}=fixture(t);
 let writes=0;
 const server=require('http').createServer(async(req,res)=>{
  try{
   const call=await require('../lib/bridge-body.cjs').readRequest(req);
   let value={};
   if(call.action==='agentMutation'){
    assert.equal(call.tool,'artifact_write');assert.equal(call.args.path,file);
    const a=call.args;value=store.writeArtifact(a.path,a.content,a.encoding,a.expectedHash);writes++;
   }
   res.end(JSON.stringify({ok:true,value}));
  }catch(e){res.end(JSON.stringify({ok:false,error:e.message}))}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const client=new Client({name:'patch-test',version:'1'});
 try{
  await client.connect(new StdioClientTransport({command:process.execPath,args:[path.resolve(__dirname,'../mcp.cjs'),store.root],env:{...process.env,PROJECT_DESK_ROLE:'worker:static',PROJECT_DESK_BRIDGE:'http://127.0.0.1:'+server.address().port+'/build',PROJECT_DESK_BRIDGE_TOKEN:'fixture'}}));
  const tools=(await client.listTools()).tools.map(x=>x.name);
  assert.ok(tools.includes('artifact_patch')&&!tools.includes('build_run')&&!tools.includes('agent_local'));
  const invoke=(name,a)=>client.callTool({name,arguments:a});
  const ctx=await invoke('project_context',{});
  assert.ok(!ctx.isError,ctx.content[0].text.slice(0,120));
  for(const entry of store.instructionRequirements().files||[])await invoke('file_read',{path:entry.path});
  const result=await invoke('artifact_patch',args);
  assert.ok(!result.isError,result.content[0].text.slice(0,210));
  assert.ok((await invoke('artifact_patch',args)).isError);
  assert.equal(writes,1);assert.match(store.documentInfo(file).text,/b=3/);
 }finally{await client.close();server.close()}
});