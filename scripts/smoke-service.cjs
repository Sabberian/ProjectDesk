const {_electron:electron}=require('playwright-core'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');const {Store,atomic}=require('../lib/store.cjs'),{GlobalLibrary}=require('../lib/global-library.cjs');
const profile=path.resolve(__dirname,'../.work/service-'+randomUUID()),s=new Store(path.join(profile,'project'));s.create('Background demo');const g=new GlobalLibrary(path.join(profile,'global')),cfg=g.config();cfg.importResult={skills:0};g.save(cfg);const control=path.join(profile,'control.json'),log=path.join(profile,'turns.jsonl');atomic(control,{});atomic(path.join(profile,'settings.json'),{projects:[s.project()],backupEnabled:false,limitEnabled:false});const env={...process.env,PROJECT_DESK_USER_DATA:profile,PROJECT_DESK_TEST_MODE:'1',PROJECT_DESK_TEST_FIXTURE:path.join(__dirname,'fixtures/service-server.cjs'),DESK_SERVICE_CONTROL:control,DESK_SERVICE_LOG:log};delete env.ELECTRON_RUN_AS_NODE;delete env.PROJECT_DESK_TEST_IN_PROCESS;
async function wait(fn,label){const until=Date.now()+30000;while(Date.now()<until){if(await fn())return;await new Promise(r=>setTimeout(r,150));}throw Error('Service timeout: '+label);}
(async()=>{const executable=process.env.DESK_SERVICE_INSTALLED,options=executable?{executablePath:executable,args:[]}:{args:[path.join(__dirname,'..')]};let app=await electron.launch({...options,env}),page=await app.firstWindow();const api=(name,...args)=>page.evaluate(({name,args})=>window.desk.invoke(name,...args),{name,args});try{await page.locator('#global-orchestrator-nav').waitFor();const initial=await api('serviceStatus');assert.equal(initial.background,true);await page.locator('#runtime-nav').click();await page.locator('[data-priority]').waitFor();await page.locator('[data-priority]').selectOption('4');await page.locator('#runtime-max').selectOption('2');
await wait(async()=> (await api('runtimeOverview')).budget===2,'budget committed');
await page.locator('#worker-mb').fill('2048');
await page.locator('#worker-budget button').click();
await wait(async()=> (await api('runtimeOverview')).memory.workerBudgetMB===2048,'save worker budget');
await page.locator('[data-expand="reserve"] summary').click();
await page.locator('#ram-number').fill('4096');

assert.equal(await page.locator('#ram-slider').inputValue(),'4096');
await page.locator('#ram-form button').click();
await wait(async()=> (await api('runtimeOverview')).memory.floorMB===4096,'save memory minimum');
await page.locator('[data-expand^="rules-"] summary').first().click();
await page.locator('[data-skip-editors]').first().check();
await wait(async()=> (await api('runtimeOverview')).projects[0].skipEditors===true,'save project editor preference');
const weekly=page.locator('[data-weekly]').first();
await weekly.locator('summary').click();
await weekly.locator('input[type=number]').fill('35');
await weekly.locator('button').first().click();
await wait(async()=> (await api('runtimeOverview')).projects[0].weekly?.percent===35,'save project weekly rule');
if(!(await weekly.evaluate(d=>d.open)))await weekly.locator('summary').click();
await weekly.locator('button[data-off]').click();
await wait(async()=> (await api('runtimeOverview')).projects[0].weekly===null,'disable weekly rule');
const ownerTask=await api('taskSave',s.root,{title:'Owner note'});
const delivery={key:'owner-smoke',revision:ownerTask.revision};
for(let i=0;i<2;i++)assert.equal((await api('comment',s.root,ownerTask.id,'once',delivery)).status,'delivered');
const revised=await api('taskSave',s.root,{id:ownerTask.id,revision:ownerTask.revision+1,title:'New title',appendComment:'twice'});
assert.deepEqual(revised.comments.map(c=>[c.author,c.text]),[['user','once'],['user','twice']]);
const memory=await api('memoryProcessState');
assert.ok(memory.breakdown.ui.workingSetMB>0);
assert.ok(memory.breakdown.service.workingSetMB>0);
assert.equal(new Set(memory.processes.map(p=>p.pid)).size,memory.processes.length);

await wait(async()=>{const state=await api('runtimeOverview');return state.budget===2&&state.projects[0].priority===4;},'priority and shared budget');await page.setViewportSize({width:1000,height:800});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await page.screenshot({path:path.join(profile,'runtime-panel.png')});await api('chat',s.root,'Keep working while I close the interface');await wait(async()=>(await api('snapshot',s.root)).runtime.status==='working','agent started');if(executable){
 const hold=await api('updateBegin','local','30.1.1',true);
 const pending=await api('updateState');assert.equal(pending.reservation.id,hold.id);assert.ok(pending.reservation.waiting.length);
 await api('updateCancel',hold.id);assert.equal((await api('updateState')).reservation,null);
 assert.equal((await api('snapshot',s.root)).runtime.status,'working');
}
const firstClosing=app.close();await new Promise(r=>setTimeout(r,800));process.kill(initial.pid,0);atomic(control,{finish:true});await wait(()=>s.snapshot().runtime.status==='idle','background finished');assert.ok(s.chatPage().entries.some(m=>m.text.includes('Background task completed')));
app=await electron.launch({...options,env});page=await app.firstWindow();await page.locator('#global-orchestrator-nav').waitFor();assert.equal((await api('serviceStatus')).pid,initial.pid);assert.equal((await api('snapshot',s.root)).runtime.status,'idle');assert.equal(fs.readFileSync(log,'utf8').trim().split('\n').length,1);atomic(control,{});await api('chat',s.root,'Second controlled task');await wait(async()=>(await api('snapshot',s.root)).runtime.status==='working','second task started');require('node:child_process').execFileSync('taskkill.exe',['/PID',String(initial.pid),'/T','/F'],{windowsHide:true,stdio:'ignore'});await wait(async()=>{try{const status=await api('serviceStatus');return status.connected&&status.pid!==initial.pid;}catch{return false;}},'service reconnect after crash');await wait(async()=>(await api('snapshot',s.root)).runtime.status==='paused','interrupted task is paused');await new Promise(r=>setTimeout(r,1500));assert.equal(fs.readFileSync(log,'utf8').trim().split('\n').length,2);assert.ok(s.latestCheckpoint());assert.equal((await api('runtimeOverview')).memory.floorMB,4096);await api('serviceShutdown');await wait(async()=>!(await api('serviceStatus')).connected,'explicit stop remains stopped');await firstClosing;console.log('SERVICE_UI_CLOSE_CRASH_RECOVERY_PAUSE_NO_REPLAY_RUNTIME_UI_OK',JSON.stringify({profile,pid:initial.pid}));}finally{try{await api('serviceShutdown');}catch{}await app.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
