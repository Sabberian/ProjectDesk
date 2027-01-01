const {_electron:electron}=require('playwright-core');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {Store,atomic}=require('../lib/store.cjs');
const {GlobalLibrary}=require('../lib/global-library.cjs');
const profile=path.resolve(__dirname,'../.work/models-'+randomUUID());
const s=new Store(path.join(profile,'project')),project=s.create('Проверка моделей'),task=s.saveTask({title:'Задача с отдельной моделью'});
const control=path.join(profile,'control.json'),log=path.join(profile,'turns.jsonl');
const globals=new GlobalLibrary(path.join(profile,'global')),cfg=globals.config();
cfg.importResult={skills:0};globals.save(cfg);
atomic(control,{quota:20,silent:true});
atomic(path.join(profile,'settings.json'),{projects:[project],backupEnabled:false,limitEnabled:false});
const env={...process.env,PROJECT_DESK_TEST_IN_PROCESS:'1',PROJECT_DESK_USER_DATA:profile,
  PROJECT_DESK_TEST_MODE:'1',PROJECT_DESK_TEST_FIXTURE:path.resolve(__dirname,'fixtures/fault-server.cjs'),
  DESK_FAULT_CONTROL:control,DESK_FAULT_LOG:log};
delete env.ELECTRON_RUN_AS_NODE;
(async()=>{
 const app=await electron.launch({args:[path.resolve(__dirname,'..')],env});
 const page=await app.firstWindow();
 const invoke=(name,...args)=>page.evaluate(({name,args})=>window.desk.invoke(name,...args),{name,args});
 try{
  await app.evaluate(()=>{process.mainModule.require('./lib/resource-monitor.cjs').ResourceMonitor.prototype.snapshot=()=>({cpu:2,freeMB:8192,totalMB:16384,cpuUsage:0,gpu:null});});
  const boot=await invoke('bootstrap');
  await page.locator('#global-orchestrator-nav').click();
  await page.locator('#agent-model').waitFor({state:'attached'});
  await page.locator('.composer-settings summary').click();
  assert.match(await page.locator('label:has(#agent-model)').textContent(),/Модель оркестратора/);
  await page.locator('#agent-model').selectOption('test-b');
  await page.waitForFunction(()=>document.querySelector('#agent-effort')?.value==='high'&&!document.querySelector('#agent-effort').disabled);
  assert.equal((await invoke('models',boot.coordinator.root)).selection.model,'test-b');
  await page.locator('.project-nav').click();
  await page.locator('.nav[data-nav=chat]').click();
  await page.locator('#agent-model').waitFor({state:'attached'});
  await page.evaluate(()=>{const el=document.querySelector('.composer-settings');if(el)el.open=true;});
  await page.getByRole('button',{name:'Модели субагентов'}).click();
  await page.locator('#worker-model-role').selectOption('ux');
  await page.locator('[data-choice-model]').selectOption('test-b');
  await page.getByRole('button',{name:'Сохранить',exact:true}).click();
  await page.locator('#modal').waitFor({state:'hidden'});
  assert.equal((await invoke('models',project.root)).roles.ux.model,'test-b');
  assert.equal((await invoke('models',project.root)).selection,null);
  await invoke('workerModelSave',project.root,'executor',{model:'test-b'});
  await page.locator('.nav[data-nav=board]').click();
  await page.getByText(task.title,{exact:true}).click();
  await page.getByText('Модель исполнителя',{exact:true}).click();
  await page.locator('[data-choice-model]').selectOption('test-a');
  await page.locator('[data-choice-speed]').selectOption('priority');
  await page.getByRole('button',{name:'Сохранить',exact:true}).click();
  await page.locator('#modal').waitFor({state:'hidden'});
  assert.equal(s.task(task.id).agentModel.model,'test-a');
  await invoke('teamDispatch',project.root,[task.id]);
  const deadline=Date.now()+20000;
  let sent;
  while(Date.now()<deadline&&!sent){
   if(fs.existsSync(log))sent=fs.readFileSync(log,'utf8').split('\n').filter(Boolean).map(JSON.parse).find(x=>x.event==='model-selection');
   if(!sent)await new Promise(r=>setTimeout(r,100));
  }
  assert.deepEqual(sent,{event:'model-selection',model:'test-a',effort:'low',serviceTier:'priority'});
  console.log('GLOBAL_ROLE_TASK_MODEL_SELECTION_OK');
 }finally{await app.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
