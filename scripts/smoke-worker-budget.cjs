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
atomic(projectStore.resolve('chats/messages.json'),[{id:'test',role:'assistant',text:'Готово **Подготовить сборку интерфейса**. `Сверить документацию` \nthread sample-thread is not materialized yet; thread/turns/list is unavailable before first user message',createdAt:new Date().toISOString()}]);const library=new GlobalLibrary(path.join(profile,'global')),config=library.config();config.importResult={};library.save(config);
atomic(path.join(profile,'settings.json'),{projects:[project,...['Мастерская ассетов','Технологии и исследования производительности','Сайт','Документы'].map((name,i)=>new Store(path.join(fixture,'p'+i)).create(name))],limitEnabled:false,backupEnabled:false,codexPath:path.join(fixture,'missing.exe')});
const env={...process.env,PROJECT_DESK_TEST_IN_PROCESS:'1',PROJECT_DESK_USER_DATA:profile};
delete env.ELECTRON_RUN_AS_NODE;
(async()=>{
 const app=await electron.launch({args:[path.resolve('.')],env});
 const page=await app.firstWindow(),errors=[];page.on('pageerror',e=>{errors.push(e.message);console.log(e.message)});
 try{

  page.setDefaultTimeout(5000);
  await page.locator('[data-portfolio-project]').first().waitFor();

  const rows=await page.evaluate(async()=> (await window.desk.invoke('portfolioState')).projects[0].taskLinks);
  assert(rows.some(t=>t.taskId===chosen.id&&t.title===chosen.title));
  await page.locator('[data-nav=settings]').click();
  await page.locator('#memory-budget-open').click();
  await page.locator('#worker-mb').fill('2048');
  await page.locator('#worker-budget button').click();
  await page.waitForFunction(()=>document.querySelector('#reserved-memory')?.innerText.includes('2048'));
  await page.screenshot({path:path.join(fixture,'budget.png')});
  const box=page.locator('[data-expand^="rules-"]').first();
  await box.locator('summary').click();
  for(const w of [1200,820]){
    await page.setViewportSize({width:w,height:770});
    await box.scrollIntoViewIfNeeded();
    await page.waitForTimeout(250);
    await page.screenshot({path:path.join(fixture,'runtime'+w+'.png')});
    assert(await box.evaluate(e=>e.scrollWidth<=e.clientWidth+1));
  }
  await page.locator('#global-orchestrator-nav').click();
  await page.locator('[data-portfolio-project]').first().click();
  await page.locator('.chat-markdown .task-reference').first().waitFor();
  assert.equal(await page.locator('.chat-markdown .task-reference').count(),1);
  assert.equal(await page.locator('.chat-markdown').filter({hasText:'not materialized'}).count(),0);
  await page.locator('.chat-markdown .task-reference').first().click();
  await page.locator('#task-title').waitFor();
  assert.equal(await page.locator('#task-title').inputValue(),chosen.title);
  assert.deepEqual(errors,[]);
  console.log('PASS',fixture);
 }finally{await app.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
