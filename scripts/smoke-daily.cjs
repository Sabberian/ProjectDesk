const {_electron:electron}=require('playwright-core');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {Store,atomic}=require('../lib/store.cjs');
const {GlobalLibrary}=require('../lib/global-library.cjs');
const fixture=path.resolve('.work','daily-'+randomUUID());
const profile=path.join(fixture,'profile');
const projectStore=new Store(path.join(fixture,'project'));
const project=projectStore.create('Проект Атлас');
const chosen=projectStore.saveTask({title:'Подготовить сборку интерфейса',priority:'urgent'});
projectStore.saveTask({title:'Сверить документацию',priority:'normal'});
projectStore.saveTask({title:'Проверить после сборки',dependsOn:[chosen.id]});
projectStore.saveTask({title:'Проверка прошла',status:'done'});
atomic(projectStore.resolve('.orchestrator/pipeline.json'),{version:1,works:[],decisions:[{id:'qa-choice',status:'open',kind:'question',
 session:project.root,createdAt:new Date().toISOString(),questions:[{id:'answer',question:'Какой вариант интерфейса выбрать?',options:[{label:'Светлый'},{label:'Тёмный'}]}]}],inbox:[],processed:[]});
const library=new GlobalLibrary(path.join(profile,'global')),config=library.config();config.importResult={};library.save(config);
atomic(path.join(profile,'settings.json'),{projects:[project],limitEnabled:false,backupEnabled:false,codexPath:path.join(fixture,'missing.exe')});
const env={...process.env,PROJECT_DESK_TEST_IN_PROCESS:'1',PROJECT_DESK_USER_DATA:profile};
delete env.ELECTRON_RUN_AS_NODE;
(async()=>{
 const exe=process.env.DESK_DAILY_EXECUTABLE;
 const app=await electron.launch({...exe?{executablePath:exe,args:[]}:{args:[path.resolve('.')]},env});
 const page=await app.firstWindow(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{
  await page.locator('#day-chat-entry').click();
  await page.getByRole('heading',{name:'Готовы к работе'}).waitFor();
  await page.setViewportSize({width:1440,height:940});
  await page.screenshot({path:path.join(fixture,'day-desktop.png')});
  await page.setViewportSize({width:1000,height:800});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  await page.screenshot({path:path.join(fixture,'day-compact.png')});
  await page.getByRole('checkbox',{name:/Подготовить сборку/}).check();
  await page.getByRole('button',{name:'Утвердить выбранное'}).click();
  await page.getByRole('heading',{name:'Передача супервизорам'}).waitFor();
  const handoff=await page.evaluate(()=>window.desk.invoke('dayState'));
  assert.deepEqual(handoff.applied.map(t=>t.taskId),[chosen.id]);
  await page.getByRole('button',{name:'Итоги',exact:true}).click();
  await page.getByText('Проверка прошла',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Уведомления',exact:true}).click();
  await page.locator('input[name=morning]').fill('08:30');
  await page.getByRole('button',{name:'Сохранить',exact:true}).click();
  await page.locator('#modal').waitFor({state:'hidden'});
  assert.equal((await page.evaluate(()=>window.desk.invoke('dayState'))).options.morning,'08:30');
  await app.evaluate(({BrowserWindow},id)=>BrowserWindow.getAllWindows()[0].webContents.send('deskRoute',{request:id}),project.id+'::qa-choice');
  await page.locator('.day-focused-request').getByText('Какой вариант интерфейса выбрать?').waitFor();
  assert.deepEqual(errors,[]);
  console.log('DAILY_PLAN_REPORT_DEEP_LINK_AND_LAYOUT_OK',fixture);
 }finally{await app.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
