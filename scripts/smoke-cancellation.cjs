const {_electron:electron}=require('playwright-core');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {Store,atomic}=require('../lib/store.cjs');
const {GlobalLibrary}=require('../lib/global-library.cjs');
const work=path.resolve(__dirname,'../.work'),id=randomUUID().slice(0,8);
const profile=path.join(work,'team-profile-'+id),control=path.join(work,'team-control-'+id+'.json'),log=path.join(work,'team-log-'+id+'.jsonl');
const store=new Store(path.join(work,'team-project-'+id));
store.create('Оркестратор разработки');
const tasks=[
  store.saveTask({title:'Код инвентаря',description:'Независимая реализация инвентаря',execution:{writePaths:['files/inventory']}}),
  store.saveTask({title:'Концепция интерфейса',description:'Независимое исследование интерфейса',execution:{writePaths:['files/design']}})
];
tasks.push(store.saveTask({title:'Интеграция инвентаря',dependsOn:[tasks[0].id],execution:{writePaths:['files/inventory']}}));
atomic(control,{});
const globals=new GlobalLibrary(path.join(profile,'global')),config=globals.config();config.importResult={skills:0};globals.save(config);
atomic(path.join(profile,'settings.json'),{projects:[store.project()],backupEnabled:false,limitEnabled:true,codexPath:path.join(work,'missing-team-codex.exe')});
const env={...process.env,PROJECT_DESK_TEST_IN_PROCESS:'1',PROJECT_DESK_TEST_HIDE_WINDOW:'1',PROJECT_DESK_USER_DATA:profile};delete env.ELECTRON_RUN_AS_NODE;
const wait=async fn=>{const until=Date.now()+20000;while(Date.now()<until){if(await fn())return;await new Promise(r=>setTimeout(r,80));}throw Error('Team scenario timeout');};
(async()=>{
  const executable=process.env.DESK_TEAM_INSTALLED || (process.argv.includes('--packaged')?path.join(require('./package-location.cjs'),'ProjectDesk.exe'):null);
  const app=await electron.launch({...executable?{executablePath:executable,args:[]}:{args:[path.join(__dirname,'..')]},env});
  const page=await app.firstWindow(),errors=[];await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(w=>w.showInactive()));page.on('pageerror',e=>errors.push(e.message));
  const api=(name,...args)=>page.evaluate(({name,args})=>window.desk.invoke(name,...args),{name,args});
  try{
    await app.evaluate(({ipcMain},{fixture,control,log})=>{
      const {Codex}=process.mainModule.require('./lib/codex.cjs'),{spawn}=process.mainModule.require('node:child_process');
      const {Orchestrator}=process.mainModule.require('./lib/orchestrator.cjs'),reason=Orchestrator.prototype.reason;Orchestrator.prototype.reason=function(...args){const previous=this.resources;this.resources=()=>({freeMB:16384,cpu:8,gpu:{freeMB:8192,usage:0}});try{return reason.apply(this,args);}finally{this.resources=previous;}};
      Codex.prototype.launch=function(){return spawn(process.execPath,[fixture],{windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,ELECTRON_RUN_AS_NODE:'1',DESK_TEAM_CONTROL:control,DESK_TEAM_LOG:log}});};
    },{fixture:path.join(__dirname,'fixtures/team-server.cjs'),control,log});

    const queued=await api('teamDispatch',store.root,tasks.slice(0,2).map(t=>t.id));
    await wait(async()=>{const state=await api('teamState',store.root);return state.jobs.filter(j=>j.status==='running').length===2;});
    await api('teamConfigure',store.root,{enabled:false});
    const before=await api('teamState',store.root),first=before.jobs[0],other=before.jobs[1],request={requestId:randomUUID(),reason:'Obsolete fixture revision'};
    let receipt=await api('teamCancel',store.root,first.id,request);
    if(receipt.status!=='confirmed')receipt=await api('teamCancel',store.root,first.id,request);
    assert.equal(receipt.status,'confirmed',JSON.stringify(receipt));assert.ok(receipt.owned.processes.length>0);assert.equal(receipt.proof.terminal,true);
    const duplicate=await api('teamCancel',store.root,first.id,request);assert.deepEqual(duplicate,receipt);
    const after=await api('teamState',store.root);assert.equal(after.enabled,false);assert.equal(after.jobs.find(j=>j.id===first.id).status,'cancelled');assert.equal(after.jobs.find(j=>j.id===other.id).status,'running');
    await assert.rejects(api('workerChat',store.root,first.id,'must not resume'),/отмен/);
    const overview=await api('taskOverview',{});assert.equal(overview.rows.find(t=>t.id===first.taskId).status,'cancelled');
    await api('teamPause',store.root,other.id);
    fs.writeFileSync(path.join(profile,'cancellation-result.json'),JSON.stringify({receipt,otherPreserved:true,queuePreserved:true},null,2));
    assert.deepEqual(errors,[]);console.log('NATIVE_CANCELLATION_OK',profile);
  }finally{await app.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
