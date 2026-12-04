const {_electron:electron}=require('playwright-core');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {Store,atomic}=require('../lib/store.cjs');
const {GlobalLibrary}=require('../lib/global-library.cjs');
const work=path.resolve(__dirname,'../.work'),id=randomUUID().slice(0,8);
const profile=path.join(work,'team-profile-'+id),control=path.join(work,'team-control-'+id+'.json'),log=path.join(work,'team-log-'+id+'.jsonl');
const store=new Store(path.join(work,'team-project-'+id));
store.create('Оркестратор разработки');
const {Pipeline}=require('../lib/pipeline.cjs');const pipeline=new Pipeline({store:()=>store,changed:()=>{},specHash:()=> 'f'.repeat(64)}),direction=pipeline.createWork(store.root,{title:'Unapproved implementation',goal:'Scope guard'});direction.approvedHash='0'.repeat(64);pipeline.save(store.root);
const task=store.saveTask({title:'Documentary task',workId:direction.id,execution:{authority:'documentary'}}),implementation=store.saveTask({title:'Code requires current approval',workId:direction.id,execution:{writePaths:['files/product.js']}});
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
      Codex.prototype.launch=function(){return spawn(process.execPath,[fixture],{windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,ELECTRON_RUN_AS_NODE:'1',DESK_TEAM_CONTROL:control,DESK_TEAM_LOG:log,DESK_TEAM_DOCUMENTARY:'1'}});};
    },{fixture:path.join(__dirname,'fixtures/team-server.cjs'),control,log});

    await assert.rejects(api('teamDispatch',store.root,[implementation.id]),/утверждение/);
    await api('teamDispatch',store.root,[task.id]);
    await wait(async()=> (await api('teamState',store.root)).jobs.some(j=>j.taskId===task.id&&j.status==='running'));
    await api('teamConfigure',store.root,{enabled:false});atomic(control,{[task.id]:'doc-probe'});
    await wait(async()=> (await api('teamState',store.root)).jobs.some(j=>j.taskId===task.id&&j.status==='done'));
    const records=fs.readFileSync(log,'utf8').trim().split('\n').map(JSON.parse),scope=records.find(r=>r.taskId===task.id&&r.scope).scope,probe=records.find(r=>r.documentaryProbe).documentaryProbe;
    assert.equal(scope.role,'worker:documentary');assert.equal(scope.sandbox,'read-only');assert.deepEqual(scope.servers,['project_desk']);assert.equal(scope.features.shell_tool,false);assert.equal(scope.features.apps,false);assert.equal(probe.written,true);assert.ok(probe.denied.every(Boolean));
    assert.equal(fs.readFileSync(store.resolve('notes/tasks/'+task.id+'/report.md'),'utf8'),'Documentary result; runtime NOT_RUN');assert.equal(fs.existsSync(store.resolve('files/product.js')),false);
    assert.equal((await api('pipelineState',store.root)).works.find(w=>w.id===direction.id).approvedHash,'0'.repeat(64));
    assert.deepEqual(errors,[]);console.log('DOCUMENTARY_SCOPE_OK',profile);
  }finally{await app.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
