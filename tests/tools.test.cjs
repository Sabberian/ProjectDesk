const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {cleanConfig,cleanConnection,cleanRecipe,fingerprint,connectionConfig,testConnection}=require('../lib/tools-config.cjs');
const {copyTree}=require('../lib/builds.cjs');
test('connections accept stdio and HTTP and reject reserved IDs or embedded passwords',()=>{
  assert.equal(cleanConnection({id:'asset',name:'Asset',type:'stdio',command:'node',args:['server.js']}).enabled,true);
  assert.equal(cleanConnection({id:'asset',name:'Asset',type:'http',url:'http://127.0.0.1:8000/mcp'}).type,'http');
  assert.throws(()=>cleanConnection({id:'project_desk',name:'Asset',type:'stdio',command:'node'}));
  assert.throws(()=>cleanConnection({id:'a',name:'A',type:'http',url:'https://user:secret@example.com'}));
  assert.throws(()=>cleanConfig({connections:[{id:'a',name:'A',type:'stdio',command:'node'},{id:'a',name:'B',type:'stdio',command:'node'}]}));
});
test('recipe paths and limits are normalized without shell splitting',()=>{
  const r=cleanRecipe({id:'build',name:'Build',command:'node',args:['script with spaces.js'],source:'files/workspace',output:'dist'});assert.deepEqual(r.args,['script with spaces.js']);
  assert.throws(()=>cleanRecipe({...r,source:'notes'}));assert.throws(()=>cleanRecipe({...r,output:'../notes'}));assert.throws(()=>cleanRecipe({...r,timeoutSec:601}));
  assert.equal(cleanRecipe({...r,workspaceMB:4096}).workspaceMB,4096);assert.throws(()=>cleanRecipe({...r,workspaceMB:-1}));assert.throws(()=>cleanRecipe({...r,workspaceMB:8193}));assert.throws(()=>cleanRecipe({...r,workspaceMB:'4096'}));
});
test('changes invalidate activation fingerprints and secrets remain environment references',()=>{
  const c=cleanConnection({id:'asset',name:'Asset',type:'http',url:'https://example.com/mcp',tokenEnv:'ASSET_TOKEN'});
  const compiled=connectionConfig(c,'node');assert.equal(compiled.bearer_token_env_var,'ASSET_TOKEN');assert.notEqual(fingerprint(c),fingerprint({...c,url:'https://different.example/mcp'}));
});
test('working copy excludes old build results and enforces file limit',t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'desk-copy-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const source=path.join(root,'src');fs.mkdirSync(path.join(source,'builds'),{recursive:true});fs.writeFileSync(path.join(source,'code.js'),'source');fs.writeFileSync(path.join(source,'builds','old.txt'),'old');
  const out=path.join(root,'out');copyTree(source,out,{excludeBuilds:true});assert.equal(fs.existsSync(path.join(out,'builds')),false);assert.equal(fs.readFileSync(path.join(out,'code.js'),'utf8'),'source');assert.throws(()=>copyTree(source,path.join(root,'limit'),{maxFiles:0}));
});
test('connection check speaks to a real local MCP server',async()=>{
  const result=await testConnection({id:'test',name:'Test',type:'stdio',command:process.execPath,args:[path.join(__dirname,'../scripts/fixtures/ping-server.cjs')]},process.execPath);assert.equal(result.ok,true);assert.deepEqual(result.tools.map(t=>t.name),['asset_ping']);
});
test('connection check supports streamable HTTP',async()=>{
  const http=require('node:http');const {Server}=require('@modelcontextprotocol/sdk/server/index.js');const {StreamableHTTPServerTransport}=require('@modelcontextprotocol/sdk/server/streamableHttp.js');const {ListToolsRequestSchema}=require('@modelcontextprotocol/sdk/types.js');
  const transport=new StreamableHTTPServerTransport({sessionIdGenerator:()=>require('node:crypto').randomUUID()});const mcp=new Server({name:'http-fixture',version:'1'},{capabilities:{tools:{}}});mcp.setRequestHandler(ListToolsRequestSchema,async()=>({tools:[{name:'http_ping',inputSchema:{type:'object',properties:{}}}]}));await mcp.connect(transport);
  const server=http.createServer((req,res)=>transport.handleRequest(req,res).catch(()=>{if(!res.headersSent)res.writeHead(500);res.end();}));await new Promise(resolve=>server.listen(Number(process.env.PROJECT_DESK_HTTP_FIXTURE_PORT)||0,'127.0.0.1',resolve));
  try{const result=await testConnection({id:'http',name:'HTTP',type:'http',url:`http://127.0.0.1:${server.address().port}/mcp`},process.execPath);assert.equal(result.tools[0].name,'http_ping');}finally{await mcp.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
