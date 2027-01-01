
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const {Store,atomic,json}=require('../lib/store.cjs');
const {Workspaces,git}=require('../lib/workspaces.cjs'),sync=require('../lib/workspace-scope-sync.cjs');
const {SpecKit}=require('../lib/spec-kit.cjs');
function fixture(t){
 const parent=path.resolve(__dirname,'../.work');fs.mkdirSync(parent,{recursive:true});
 const base=fs.mkdtempSync(path.join(parent,'desk-worktree-')),s=new Store(path.join(base,'project'));s.create('Scope fixture');
 t.after(()=>require('./remove-git-fixture.cjs')(base));
 for(const name of ['a','b','read'])atomic(s.resolve('files/code/'+name+'.txt'),name.toUpperCase());
 const work={id:randomUUID(),kind:'code',status:'active',workflowMode:'standard',specDir:'specs/001-fixture'};
 for(const name of ['spec.md','plan.md'])atomic(s.resolve(work.specDir+'/'+name),'Fixture approval: isolated deterministic project, no external inputs. '+name);
 work.approvedHash=SpecKit.prototype.hash(s,work);assert.match(work.approvedHash,/^[a-f0-9]{64}$/);
 const pipeline={works:[work],decisions:[],suspended:false},queue={version:1,enabled:false,jobs:[]};
 const savePipeline=()=>atomic(s.resolve('.orchestrator/pipeline.json'),pipeline),saveQueue=()=>atomic(s.resolve('.orchestrator/state.json'),queue);
 savePipeline();saveQueue();
 const ws=new Workspaces({store:()=>s,work:()=>work,jobs:()=>queue.jobs,saveJobs:saveQueue,changed:()=>{},enabled:()=>true});
 function task(paths=['files/code/a.txt']){return s.saveTask({title:'Scope task',workId:work.id,status:'active',execution:{writePaths:paths,readPaths:['files/code'],authority:'implementation'}});}
 function worker(assigned=task()){
  const job={id:randomUUID(),taskId:assigned.id,projectId:s.project().id,workId:work.id,status:'waiting',explicitResume:false,plan:assigned.execution};
  queue.jobs.push(job);saveQueue();ws.prepare(s.root,job,assigned);return job;
 }
 function update(job,writePaths){const current=s.task(job.taskId);return s.saveTask({id:current.id,revision:current.revision,execution:{...current.execution,writePaths}});}
 const write=(job,name,value)=>atomic(path.join(job.workspacePath,'files/code/'+name+'.txt'),value);
 const saved=job=>json(s.resolve('.orchestrator/state.json')).jobs.find(j=>j.id===job.id);
 const preview=job=>ws.recoveryPreview(s.root,job.id);
 const apply=(job,p=preview(job))=>ws.recoveryApply(s.root,job.id,p.token);
 return {s,work,pipeline,queue,ws,task,worker,update,write,saved,preview,apply,saveQueue,savePipeline};
}
function preserved(f,job){
 return {task:f.s.task(job.taskId),queue:json(f.s.resolve('.orchestrator/state.json')),pipeline:json(f.s.resolve('.orchestrator/pipeline.json')),
  canonical:f.s.text('files/code/a.txt'),proposals:f.ws.state(f.s.root).proposals,
  workerHead:git(job.workspacePath,['rev-parse','HEAD']),stagingHead:git(f.ws.goal(f.s.root,f.work.id).path,['rev-parse','HEAD'])};
}

const vm=require('node:vm'),http=require('node:http'),{createRequire}=require('node:module');
const {sessionInfo,sessionKey}=require('../lib/orchestrator.cjs');
const source=fs.readFileSync(path.join(__dirname,'../engine.cjs'),'utf8').replaceAll('\r\n','\n');
function section(start,end){const from=source.indexOf(start),to=source.indexOf(end,from+start.length);assert.ok(from>=0&&to>from,'engine boundary changed');return source.slice(from,to);}
function host(f){
 const flags={quota:false,closed:false,backup:false,coordinator:false,approved:true};
 const agents=new Map(),preparing=new Set(),key=j=>sessionKey(f.s.root,j.id);
 const context=vm.createContext({
  require:createRequire(path.join(__dirname,'../engine.cjs')),Store,store:()=>f.s,sessionInfo,sessionKey,
  agents,chatPreparing:preparing,settings:{limitEnabled:true},updateFrozen:false,lowQuota:()=>flags.quota,
  assertProjectOpen:()=>{if(flags.closed)throw Error('closed');},
  backups:{assertWritable:()=>{if(flags.backup)throw Error('backup');}},
  isCoordinator:()=>flags.coordinator,send:()=>{},
  builds:{receipts:new (require('../lib/runner-receipts.cjs').RunnerReceipts)(path.join(f.s.root,'.test-receipts'))},
  record:(type,root,error)=>{throw error;},
  pipeline:{state:()=>f.pipeline,snapshot:()=>f.pipeline,work:()=>f.work,assertApproved:()=>{if(!flags.approved)throw Error('approval');}},
  orchestration:{job:(root,id)=>f.queue.jobs.find(j=>j.id===id),state:()=>f.queue,running:()=>f.queue.jobs.filter(j=>j.status==='running').map(job=>({root:f.s.root,job}))},
  workspaces:f.ws
 });
 vm.runInContext(section('function workspaceRecoveryGuard(','\nhandle(\'memoryState\''),context);
 vm.runInContext(section('function assertWorkerPlan(','\nhandle(\'teamState\''),context);
 f.ws.recoveryGuard=context.workspaceRecoveryGuard;
 const call=(job,args={},session=f.s.root)=>context.workspaceAction(f.s,{op:'recover',session,args:{workerId:job.id,mode:'dry-run',...args}});
 return {context,flags,agents,preparing,key,call};
}
test('actual host validates session and arguments before recovery; supervisor dry-run reaches real worktree',t=>{
 const f=fixture(t),job=f.worker(),h=host(f);
 assert.equal(h.call(job).canApply,true);
 assert.throws(()=>h.call(job,{},sessionKey(f.s.root,job.id)),/супервизор/);
 assert.throws(()=>h.call(job,{},path.join(f.s.root,'foreign')),/супервизор/);
 h.flags.coordinator=true;assert.throws(()=>h.call(job),/супервизор/);h.flags.coordinator=false;
 for(const args of [{mode:''},{mode:'other'},{mode:null},{path:'files/code/a.txt'},{command:'arbitrary'},{workerId:''},{mode:'apply',token:''},{mode:'apply',token:'abc'}])
  assert.throws(()=>h.call(job,args));
 assert.equal(f.ws.state(f.s.root).proposals.length,0);
});
for(const flag of ['busy','starting','preparing','quota','update','backup','closed','approval','cached-paused','cached-running','suspended','neighbor'])
 test('actual host recovery guard rejects '+flag,t=>{
 const f=fixture(t),job=f.worker(),h=host(f),before=preserved(f,job);
 if(flag==='busy'||flag==='starting')h.agents.set(h.key(job),{[flag]:true});
 if(flag==='preparing')h.preparing.add(h.key(job));
 if(flag==='quota')h.flags.quota=true;
 if(flag==='update')h.context.updateFrozen=true;
 if(flag==='backup')h.flags.backup=true;
 if(flag==='closed')h.flags.closed=true;
 if(flag==='approval')h.flags.approved=false;
 if(flag==='cached-paused')job.status='paused';
 if(flag==='cached-running')job.status='running';
 if(flag==='suspended')f.pipeline.suspended=true;
 if(flag==='neighbor')f.queue.jobs.push({id:randomUUID(),workId:f.work.id,status:'starting'});
 assert.throws(()=>h.call(job));assert.deepEqual(preserved(f,job),before);
});
test('artifact_copy uses actual host outside Store transaction and rereads revoked grants under its own lock',t=>{
 const f=fixture(t),job=f.worker(f.task(['files/code/output.txt'])),h=host(f);
 job.status='running';f.saveQueue();h.agents.set(h.key(job),{busy:true});
 // Force authoritative records into SQLite before testing the non-reentrant copy lock.
 f.ws.currentScope(f.s.root,job);
 const payload=fs.readFileSync(path.join(job.workspacePath,'files/code/read.txt'));
 const args={sourcePath:'files/code/read.txt',path:'files/code/output.txt',expectedSize:payload.length,expectedSourceHash:createHash('sha256').update(payload).digest('hex'),expectedHash:null};
 const original=f.ws.currentScope.bind(f.ws);let unlocked=0,locked=0;
 t.mock.method(f.ws,'currentScope',(root,j,opts)=>{
  if(fs.existsSync(f.s.resolve('.history/write.lock')))locked++;else unlocked++;
  return original(root,j,opts);
 });
 const transaction=t.mock.method(Store.prototype,'transaction',()=>{throw Error('nested Store transaction in artifact_copy');});
 const result=h.context.agentMutation(f.s,{tool:'artifact_copy',session:h.key(job),args},h.key(job));
 assert.equal(result.status,'created');assert.ok(locked>0);assert.ok(unlocked>0);
 assert.deepEqual(fs.readFileSync(path.join(job.workspacePath,args.path)),payload);assert.equal(fs.existsSync(f.s.resolve(args.path)),false);
 transaction.mock.restore();
 f.update(job,[]);assert.deepEqual(job.plan.writePaths,['files/code/output.txt'],'long-lived cache deliberately stale');
 const again=t.mock.method(Store.prototype,'transaction',()=>{throw Error('nested Store transaction in artifact_copy');});
 assert.throws(()=>h.context.agentMutation(f.s,{tool:'artifact_copy',session:h.key(job),args:{...args,expectedHash:args.expectedSourceHash}},h.key(job)));
 again.mock.restore();assert.deepEqual(fs.readFileSync(path.join(job.workspacePath,args.path)),payload);
 assert.equal(fs.existsSync(f.s.resolve('.history/write.lock')),false);
 f.update(job,['files/code/output.txt']);let revoked=false,checkedAfterRevoke=false;
 t.mock.method(f.ws,'currentScope',(root,j,opts)=>{
  const held=fs.existsSync(f.s.resolve('.history/write.lock')),snapshot=original(root,j,opts);
  if(!held&&!revoked){revoked=true;f.update(job,[]);}
  else if(held&&revoked){checkedAfterRevoke=true;assert.deepEqual(snapshot.writePaths,[]);}
  return snapshot;
 });
 assert.throws(()=>h.context.agentMutation(f.s,{tool:'artifact_copy',session:h.key(job),args:{...args,expectedHash:args.expectedSourceHash}},h.key(job)),/assignment_scope/);
 assert.equal(checkedAfterRevoke,true);assert.deepEqual(fs.readFileSync(path.join(job.workspacePath,args.path)),payload);
 assert.equal(fs.existsSync(f.s.resolve('.history/write.lock')),false);
});
const {Client}=require('@modelcontextprotocol/sdk/client/index.js'),{StdioClientTransport}=require('@modelcontextprotocol/sdk/client/stdio.js');
for(const role of ['worker','worker:documentary','reviewer:code','coordinator','', 'unknown','supervisor'])
 test('real MCP list and direct call enforce recovery role '+JSON.stringify(role),async t=>{
 const f=fixture(t),job=f.worker(),requests=[];
 const server=http.createServer((req,res)=>{let body='';req.on('data',b=>body+=b);req.on('end',()=>{
  const data=JSON.parse(body);requests.push(data);res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({ok:true,value:{fixture:true}}));
 });});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const client=new Client({name:'scope-role-fixture',version:'1'});
 const env={...Object.fromEntries(Object.entries(process.env).filter(([name])=>!name.startsWith('PROJECT_DESK_'))),ELECTRON_RUN_AS_NODE:'1',PROJECT_DESK_ROLE:role,PROJECT_DESK_SESSION:f.s.root,
  PROJECT_DESK_BRIDGE:'http://127.0.0.1:'+server.address().port+'/build',PROJECT_DESK_BRIDGE_TOKEN:'fixture'};
 // Do not inherit the owner's workspace mapping or worker copy capability.
 delete env.PROJECT_DESK_WORKTREE;delete env.PROJECT_DESK_COPY_TOKEN;
 const transport=new StdioClientTransport({command:process.execPath,args:[path.resolve(__dirname,'../mcp.cjs'),f.s.root],env,stderr:'pipe'});
 try{
  if(role==='unknown'){await assert.rejects(client.connect(transport));assert.equal(requests.length,0);return;}
  await client.connect(transport);
  const names=(await client.listTools()).tools.map(x=>x.name);
  assert.equal(names.includes('workspace_recover'),role==='supervisor');
  const overview=await client.callTool({name:'project_context',arguments:{}});assert.ok(!overview.isError,JSON.stringify(overview));
  const parsed=JSON.parse(overview.content[0].text);
  for(const entry of parsed.requiresReading||[]){const p=typeof entry==='string'?entry:entry.path;let offset=0;
   do{const r=await client.callTool({name:'file_read',arguments:{path:p,offset,maxChars:12000}});assert.ok(!r.isError);offset=JSON.parse(r.content[0].text).nextOffset;}while(offset!==null);
  }
  const args={workerId:job.id,mode:'dry-run'},result=await client.callTool({name:'workspace_recover',arguments:args});
  if(role==='supervisor'){
   assert.ok(!result.isError,JSON.stringify(result));const routed=requests.filter(r=>r.op==='recover');assert.equal(routed.length,1);
   assert.equal(routed[0].action,'workspace');assert.deepEqual(routed[0].args,args);
  }else{assert.equal(result.isError,true);assert.equal(requests.filter(r=>r.op==='recover').length,0);}
 }finally{await client.close();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
