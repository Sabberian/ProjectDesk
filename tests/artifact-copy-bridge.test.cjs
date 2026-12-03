'use strict';
// NOT RUN in T0. Real stdio MCP + HTTP bridge functions, fixture host state (not Electron startup).
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),http=require('node:http');
const {createRequire}=require('node:module');
const {Client}=require('@modelcontextprotocol/sdk/client/index.js');
const {StdioClientTransport}=require('@modelcontextprotocol/sdk/client/stdio.js');
const {Store}=require('../lib/store.cjs'),{sha}=require('../lib/artifact-copy-commit.cjs');
const sandbox=process.env.PD_COPY_TEST_ROOT||path.resolve(__dirname,'../.work/t0-copy-tests');
fs.mkdirSync(sandbox,{recursive:true});
if(!sandbox||!path.isAbsolute(sandbox))throw Error('Approved disposable PD_COPY_TEST_ROOT required');
test('real MCP list/call, actual bridge/guard/mapped IO, small request and fail closed',async t=>{
  const root=fs.mkdtempSync(path.join(sandbox,'bridge-')),original=new Store(root);
  original.create('Copy bridge fixture');
  const id='12345678-1234-1234-1234-123456789abc',workId='work';
  const base=path.join(root,'.history','workspaces','work'),worker=path.join(base,'w',id.replaceAll('-','').slice(0,20));
  fs.mkdirSync(path.join(worker,'files/in'),{recursive:true});
  const payload=Buffer.alloc(175446);for(let i=0;i<payload.length;i++)payload[i]=[255,0,13,10,128,65][i%6];
  fs.writeFileSync(path.join(worker,'files/in/a'),payload);
  const scopes=['files/in','files/out'],goal={repo:path.join(base,'r'),path:path.join(base,'s'),paths:scopes,status:'review'};
  const job={id,workId,status:'running',workspacePath:worker,workspaceBase:'fixture-base',plan:{readPaths:['files/in'],writePaths:['files/out']}};
  const session=root+'::fixture-worker',agent={busy:true,copyToken:'fixture-copy-token'},snapshot={suspended:false,decisions:[]};
  let activeGoal=goal,frozen=false,closed=false,approved=true;
  const requests=[];
  const context={Buffer,console,require:createRequire(path.join(__dirname,'../engine.cjs')),
    http:{createServer:fn=>http.createServer((req,res)=>{let n=0;req.on('data',b=>n+=b.length);req.on('end',()=>requests.push(n));return fn(req,res);})},
    bridge:null,bridgePort:null,bridgeToken:'fixture-token',store:()=>original,
    sessionInfo:key=>({root,workerId:key===session?id:null}),sessionKey:()=>session,
    assertProjectOpen:()=>{if(closed)throw Error('closed');},
    backups:{assertWritable:()=>{if(frozen)throw Error('frozen');}},
    agents:new Map([[session,agent]]),send:()=>{},
    orchestration:{job:()=>job,running:()=>[{root,job}]},
    pipeline:{snapshot:()=>snapshot,work:()=>({status:'active',kind:'code'}),
      assertApproved:()=>{if(!approved)throw Error('unapproved');}},
    workspaces:{goal:()=>activeGoal,info:()=>activeGoal?{path:worker,paths:scopes}:null},
    documentaryWorker:()=>false,settings:{projects:[{root}],sharedContextLinks:{}},codebases:{context:()=>({})},
    pipelineAction:()=>snapshot
  };
  const engine=fs.readFileSync(path.join(__dirname,'../engine.cjs'),'utf8');
  function section(start,end){const a=engine.indexOf(start),b=engine.indexOf(end,a);
    assert(a>=0&&b>a);return engine.slice(a,b);}
  vm.createContext(context);
  vm.runInContext(section('function agentMutation(s,data,copySession=null) {',"\nhandle('teamState'")+
    '\n'+section('async function startBridge(){','\nfunction binary(){'),context);
  await vm.runInContext('startBridge()',context);
  const client=new Client({name:'copy-test',version:'1'},{capabilities:{}});
  const transport=new StdioClientTransport({command:process.execPath,args:[path.join(__dirname,'../mcp.cjs'),root],
    env:{...process.env,ELECTRON_RUN_AS_NODE:'1',PROJECT_DESK_BRIDGE:'http://127.0.0.1:'+context.bridgePort+'/build',
      PROJECT_DESK_BRIDGE_TOKEN:'fixture-token',PROJECT_DESK_COPY_TOKEN:'fixture-copy-token',PROJECT_DESK_SESSION:session,
      PROJECT_DESK_WORKTREE:JSON.stringify({path:worker,paths:scopes})},stderr:'pipe'});
  t.after(async()=>{await client.close();context.bridge.closeAllConnections();await new Promise(r=>context.bridge.close(r));
    fs.rmSync(root,{recursive:true,force:true});});
  await client.connect(transport);
  assert((await client.listTools()).tools.some(x=>x.name==='artifact_copy'&&!x.annotations.readOnlyHint));
  const args={sourcePath:'files/in/a',path:'files/out/a',expectedSourceHash:sha(payload),expectedSize:payload.length,expectedHash:null};
  const call=()=>client.callTool({name:'artifact_copy',arguments:args});
  assert.equal((await call()).isError,true,'instruction gate');
  const cr=await client.callTool({name:'project_context',arguments:{}});
  assert(!cr.isError,JSON.stringify(cr));const overview=JSON.parse(cr.content[0].text);
  for(const entry of overview.requiresReading||[]){const p=typeof entry==='string'?entry:entry.path;let offset=0;
    do{const r=await client.callTool({name:'file_read',arguments:{path:p,offset,maxChars:12000}});
      assert(!r.isError);offset=JSON.parse(r.content[0].text).nextOffset;}while(offset!==null);}
  const result=await call();assert(!result.isError,JSON.stringify(result));
  assert.equal(JSON.parse(result.content[0].text).status,'created');
  assert.deepEqual(fs.readFileSync(path.join(worker,args.path)),payload);
  assert(!fs.existsSync(path.join(root,args.path)));
  args.expectedHash=args.expectedSourceHash;assert.equal(JSON.parse((await call()).content[0].text).status,'verified_noop');
  for(const [set,reset] of [
    [()=>agent.copyToken='rotated',()=>agent.copyToken='fixture-copy-token'],[()=>activeGoal=null,()=>activeGoal=goal],[()=>job.reviewId='r',()=>delete job.reviewId],
    [()=>job.followUp=true,()=>delete job.followUp],[()=>job.plan.readPaths=[],()=>job.plan.readPaths=['files/in']],
    [()=>job.plan.writePaths=[],()=>job.plan.writePaths=['files/out']],
    [()=>agent.busy=false,()=>agent.busy=true],[()=>frozen=true,()=>frozen=false],
    [()=>closed=true,()=>closed=false],[()=>approved=false,()=>approved=true],
    [()=>snapshot.suspended=true,()=>snapshot.suspended=false]]){
    set();try{assert.equal((await call()).isError,true);}finally{reset();}
    assert.deepEqual(fs.readFileSync(path.join(worker,args.path)),payload);
    assert(!fs.existsSync(path.join(root,args.path)));
  }
  assert(Math.max(...requests)<8192,'No file bytes through bridge');
});
