'use strict';
// NOT RUN in T0. Real stdio MCP + HTTP bridge functions, fixture host state (not Electron startup).
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),http=require('node:http');
const {createRequire}=require('node:module');
const {Client}=require('@modelcontextprotocol/sdk/client/index.js');
const {StdioClientTransport}=require('@modelcontextprotocol/sdk/client/stdio.js');
const {Store,atomic}=require('../lib/store.cjs'),{sha}=require('../lib/artifact-copy-commit.cjs');
const {Workspaces}=require('../lib/workspaces.cjs'),{SpecKit}=require('../lib/spec-kit.cjs');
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
  const scopes=['files/in','files/out'],goal={workId,repo:path.join(base,'r'),path:path.join(base,'s'),paths:scopes,status:'review'};
  const work={id:workId,status:'active',kind:'code',workflowMode:'standard',specDir:'specs/001-fixture'};
  for(const name of ['spec.md','plan.md'])atomic(original.resolve(work.specDir+'/'+name),'Copy bridge fixture approval: isolated deterministic project with no external inputs. '+name);
  work.approvedHash=SpecKit.prototype.hash(original,work);
  assert.match(work.approvedHash,/^[a-f0-9]{64}$/);
  const task=original.saveTask({title:'Copy bridge assignment',workId,status:'active',
    execution:{authority:'implementation',readPaths:['files/in'],writePaths:['files/out']}});
  const job={id,taskId:task.id,projectId:original.project().id,workId,status:'running',
    workspacePath:worker,workspaceBase:'fixture-base',plan:task.execution};
  const queue={version:1,enabled:false,jobs:[job]};
  const session=root+'::fixture-worker',agent={busy:true,copyToken:'fixture-copy-token'},snapshot={works:[work],suspended:false,decisions:[]};
  atomic(original.resolve('.orchestrator/state.json'),queue);
  atomic(original.resolve('.orchestrator/pipeline.json'),snapshot);
  atomic(original.resolve('.orchestrator/workspaces.json'),{goals:[goal]});
  const ws=new Workspaces({store:()=>original});
  // Revocations change authoritative task records; the long-lived job.plan stays stale.
  const updatePaths=patch=>{const current=original.task(task.id);
    original.saveTask({id:current.id,revision:current.revision,execution:{...current.execution,...patch}});};
  let activeGoal=goal,frozen=false,closed=false,approved=true;
  const requests=[];
  const context={Buffer,console,sourceAPI:require('../lib/readonly-source-host.cjs'),require:createRequire(path.join(__dirname,'../engine.cjs')),
    http:{createServer:fn=>http.createServer((req,res)=>{let n=0;req.on('data',b=>n+=b.length);req.on('end',()=>requests.push(n));return fn(req,res);})},
    bridge:null,bridgePort:null,bridgeToken:'fixture-token',store:()=>original,
    sessionInfo:key=>({root,workerId:key===session?id:null}),sessionKey:()=>session,
    assertProjectOpen:()=>{if(closed)throw Error('closed');},
    backups:{assertWritable:()=>{if(frozen)throw Error('frozen');}},
    agents:new Map([[session,agent]]),send:()=>{},
    builds:{receipts:new (require('../lib/runner-receipts.cjs').RunnerReceipts)(path.join(root,'.test-receipts'))},
    record:(type,root,error)=>{throw error;},
    orchestration:{job:()=>job,running:()=>[{root,job}]},
    pipeline:{snapshot:()=>snapshot,work:()=>work,
      assertApproved:()=>{if(!approved||work.approvedHash!==SpecKit.prototype.hash(original,work))throw Error('unapproved');}},
    workspaces:{goal:()=>activeGoal,info:()=>activeGoal?{path:worker,paths:scopes}:null,
      currentScope:ws.currentScope.bind(ws)},
    documentaryWorker:()=>false,settings:{projects:[{root}],sharedContextLinks:{}},codebases:{context:()=>({})},
    pipelineAction:()=>snapshot
  };
  const engine=fs.readFileSync(path.join(__dirname,'../engine.cjs'),'utf8').replaceAll('\r\n','\n');
  function section(start,end){const a=engine.indexOf(start),b=engine.indexOf(end,a);
    assert(a>=0&&b>a);return engine.slice(a,b);}
  vm.createContext(context);
  vm.runInContext(section('function assertWorkerPlan(', "\nhandle('teamState'")+
    '\n'+section('async function startBridge(){','\nfunction binary('),context);
  await vm.runInContext('startBridge()',context);
  const client=new Client({name:'copy-test',version:'1'},{capabilities:{}});
  const transport=new StdioClientTransport({command:process.execPath,args:[path.join(__dirname,'../mcp.cjs'),root],
    env:{...Object.fromEntries(Object.entries(process.env).filter(([name])=>!name.startsWith('PROJECT_DESK_'))),
      ELECTRON_RUN_AS_NODE:'1',PROJECT_DESK_ROLE:'worker',PROJECT_DESK_BRIDGE:'http://127.0.0.1:'+context.bridgePort+'/build',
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
  const copy=JSON.parse(result.content[0].text);
  assert.equal(context.builds.receipts.read(copy.copyReceipt.id).sha256,copy.hash);
  assert.deepEqual(fs.readFileSync(path.join(worker,args.path)),payload);
  assert(!fs.existsSync(path.join(root,args.path)));
  args.expectedHash=args.expectedSourceHash;assert.equal(JSON.parse((await call()).content[0].text).status,'verified_noop');
  for(const [set,reset] of [
    [()=>agent.copyToken='rotated',()=>agent.copyToken='fixture-copy-token'],[()=>activeGoal=null,()=>activeGoal=goal],[()=>job.reviewId='r',()=>delete job.reviewId],
    [()=>job.followUp=true,()=>delete job.followUp],[()=>updatePaths({readPaths:[]}),()=>updatePaths({readPaths:['files/in']})],
    [()=>updatePaths({writePaths:[]}),()=>updatePaths({writePaths:['files/out']})],
    [()=>agent.busy=false,()=>agent.busy=true],[()=>frozen=true,()=>frozen=false],
    [()=>closed=true,()=>closed=false],[()=>approved=false,()=>approved=true],
    [()=>snapshot.suspended=true,()=>snapshot.suspended=false]]){
    set();try{assert.equal((await call()).isError,true);}finally{reset();}
    assert.deepEqual(fs.readFileSync(path.join(worker,args.path)),payload);
    assert(!fs.existsSync(path.join(root,args.path)));
  }
  assert(Math.max(...requests)<8192,'No file bytes through bridge');
});
