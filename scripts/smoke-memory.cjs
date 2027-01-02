/* Isolated lifecycle regression: no real projects, profile or model calls. */
const {_electron:electron}=require('playwright-core');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {Store,atomic}=require('../lib/store.cjs');
const {GlobalLibrary}=require('../lib/global-library.cjs');
const rounds=Number(process.env.DESK_MEMORY_ROUNDS||5);if(!Number.isInteger(rounds)||rounds<5||rounds>50)throw Error('DESK_MEMORY_ROUNDS must be 5..50');
const startedAt=Date.now();
const base=path.resolve(__dirname,'../.work');fs.mkdirSync(base,{recursive:true});
const home=fs.mkdtempSync(path.join(base,'memory-smoke-'));
const profile=path.join(home,'profile'),control=path.join(home,'control.json'),log=path.join(home,'turns.jsonl');
const store=new Store(path.join(home,'project'));store.create('Memory lifecycle fixture');
const globals=new GlobalLibrary(path.join(profile,'global')),config=globals.config();config.importResult={skills:0};globals.save(config);
atomic(control,{});atomic(path.join(profile,'settings.json'),{projects:[store.project()],backupEnabled:false,limitEnabled:false,codexPath:path.join(home,'missing-codex.exe')});
const env={...process.env,PROJECT_DESK_TEST_IN_PROCESS:'1',PROJECT_DESK_TEST_HIDE_WINDOW:'1',PROJECT_DESK_USER_DATA:profile};delete env.ELECTRON_RUN_AS_NODE;
const wait=async(fn,label)=>{const end=Date.now()+25000;while(Date.now()<end){if(await fn())return;await new Promise(r=>setTimeout(r,100));}throw Error('Timeout: '+label);};
(async()=>{
 const launch=process.env.DESK_MEMORY_INSTALLED?{executablePath:process.env.DESK_MEMORY_INSTALLED,args:[]}:process.env.DESK_MEMORY_PACKAGED==='1'?{executablePath:path.join(require('./package-location.cjs'),'ProjectDesk.exe'),args:[]}:{args:[path.resolve(__dirname,'..')]};
 const app=await electron.launch({...launch,env});
 try{
  const page=await app.firstWindow(),errors=[];await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(w=>w.showInactive()));page.on('pageerror',e=>errors.push(e.message));
  const api=(name,...args)=>page.evaluate(({name,args})=>window.desk.invoke(name,...args),{name,args});
  await app.evaluate(({},opts)=>{
   const {Codex}=process.mainModule.require('./lib/codex.cjs'),{spawn}=process.mainModule.require('node:child_process');
   // Deterministic scheduler resources, not a bypass for real user jobs.
   const {Orchestrator}=process.mainModule.require('./lib/orchestrator.cjs');
   const reason=Orchestrator.prototype.reason;
   Orchestrator.prototype.reason=function(...args){const prior=this.resources;this.resources=()=>({freeMB:16384,cpu:8,gpu:{freeMB:8192,usage:0}});try{return reason.apply(this,args);}finally{this.resources=prior;}};
   // Model a pending request that clears just after turn/completed: the immediate
   // cleanup pass must defer, and the periodic pass must release the worker.
   const residents=process.mainModule.require('./lib/resident-agents.cjs'),eligible=residents.releasable,blockedUntil=new WeakMap();
   residents.releasable=function(agent,options){if(!eligible(agent,options))return false;if(!blockedUntil.has(agent))blockedUntil.set(agent,Date.now()+100);return Date.now()>=blockedUntil.get(agent);};
   global.memoryFixturePids=[];
   Codex.prototype.launch=function(){const child=spawn(process.execPath,[opts.fixture],{windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,ELECTRON_RUN_AS_NODE:'1',DESK_TEAM_CONTROL:opts.control,DESK_TEAM_LOG:opts.log}});global.memoryFixturePids.push(child.pid);return child;};
  },{fixture:path.join(__dirname,'fixtures/team-server.cjs'),control,log});
  await page.locator('[data-project="'+store.project().id+'"]').click();
  await api('chat',store.root,'Keep this main conversation available.');
  await wait(async()=>!(await api('memoryState')).agents.busy,'main chat completion');
  const baseline=await api('memoryState'),samples=[];
  for(let i=0;i<rounds;i++){
   const task=await api('taskSave',store.root,{title:'Memory round '+i,execution:{writePaths:['files/round-'+i]}});
   await api('teamDispatch',store.root,[task.id]);
   await wait(async()=>(await api('teamState',store.root)).jobs.some(j=>j.taskId===task.id&&j.status==='running'),'worker start');
   atomic(control,{[task.id]:'complete'});
   try{await wait(async()=>{const m=await api('memoryState');const row=fs.readFileSync(log,'utf8').trim().split(/\r?\n/).map(x=>JSON.parse(x)).find(x=>x.taskId===task.id&&x.pid);if(!row||m.agents.busy)return false;try{process.kill(row.pid,0);return false;}catch{return true;}},'worker eviction');}catch(e){atomic(path.join(home,'failure.json'),{round:i,baseline,current:await api('memoryState'),team:await api('teamState',store.root),samples});throw e;}
   samples.push(await api('memoryState'));
  }
  await wait(async()=>(await api('memoryState')).agents.resident===0,'main idle expiry');
  const trimmed=await api('memoryTrim');assert.equal(trimmed.agents.resident,0);
  const pids=await app.evaluate(()=>global.memoryFixturePids);
  const alive=pids.filter(pid=>{try{process.kill(pid,0);return true;}catch{return false;}});
  const turns=fs.readFileSync(log,'utf8').trim().split(/\r?\n/).map(x=>JSON.parse(x));
  const workerPids=[...new Set(turns.filter(x=>x.taskId).map(x=>x.pid))];
  assert.equal(workerPids.length,rounds,'every round must exercise a distinct worker process');
  assert.ok(workerPids.every(pid=>!alive.includes(pid)),'every completed worker process exited');
  const main=turns.find(x=>!x.taskId&&x.pid);assert.ok(!alive.includes(main.pid),'idle chat process exited');
  await api('chat',store.root,'Resume this conversation');await wait(async()=>!(await api('memoryState')).agents.busy,'main chat resume');
  const resumed=fs.readFileSync(log,'utf8').trim().split(/\r?\n/).map(x=>JSON.parse(x)).filter(x=>!x.taskId&&x.pid).at(-1);assert.equal(resumed.thread,main.thread);assert.notEqual(resumed.pid,main.pid);
  await page.locator('[data-nav=settings]').click();await page.locator('#resource-memory > details > summary').click();await page.locator('#memory-refresh').click();
  await page.locator('#resource-memory').getByText(/Служба:/).waitFor();
  await page.locator('#memory-processes').click();await page.locator('#resource-memory').getByText(/Всего в измеренных процессах/).waitFor();
  await page.locator('#resource-memory').screenshot({path:path.join(home,'memory-panel.png')});
  assert.deepEqual(errors,[]);
  const report={ok:true,rounds,durationMs:Date.now()-startedAt,baseline,samples,createdProcesses:pids.length,remainingProcesses:alive.length,completedWorkerProcesses:workerPids.length};
  atomic(path.join(home,'result.json'),report);console.log(JSON.stringify(report));
 }finally{await app.close();require('../lib/sqlite-store.cjs').trim();}
})().catch(e=>{console.error(e);process.exitCode=1;});
