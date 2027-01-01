const {_electron:electron}=require('playwright-core');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {Store,atomic}=require('../lib/store.cjs');
const {GlobalLibrary}=require('../lib/global-library.cjs');
const fixture=path.resolve('.work','chat-layout-'+randomUUID());
const profile=path.join(fixture,'profile');
const projectStore=new Store(path.join(fixture,'project'));
const project=projectStore.create('Проект Атлас');
const chosen=projectStore.saveTask({title:'Подготовить сборку интерфейса',priority:'urgent'});
projectStore.saveTask({title:'Сверить документацию',priority:'normal'});
projectStore.saveTask({title:'Проверить после сборки',dependsOn:[chosen.id]});
projectStore.saveTask({title:'Проверка прошла',status:'done'});
atomic(projectStore.resolve('.orchestrator/pipeline.json'),{version:1,works:[],decisions:[{id:'qa-choice',status:'open',kind:'question',
 session:project.root,createdAt:new Date().toISOString(),questions:[{id:'answer',question:'Какой вариант интерфейса выбрать?',options:[{label:'Светлый'},{label:'Тёмный'}]}]}],inbox:[],processed:[]});
if(process.argv.includes('--message')) atomic(projectStore.resolve('chats/messages.json'),[{id:'test',role:'assistant',text:'Проверка завершена. Все три сценария пройдены.',createdAt:new Date().toISOString()}]);
const library=new GlobalLibrary(path.join(profile,'global')),config=library.config();config.importResult={};library.save(config);
atomic(path.join(profile,'settings.json'),{projects:[project,...['Мастерская ассетов','Технологии и исследования производительности','Сайт','Документы'].map((name,i)=>new Store(path.join(fixture,'p'+i)).create(name))],limitEnabled:false,backupEnabled:false,codexPath:path.join(fixture,'missing.exe')});
const env={...process.env,PROJECT_DESK_TEST_IN_PROCESS:'1',PROJECT_DESK_USER_DATA:profile};
delete env.ELECTRON_RUN_AS_NODE;
(async()=>{
 const exe=process.env.DESK_CHAT_LAYOUT_EXECUTABLE;
 const app=await electron.launch({...exe?{executablePath:exe,args:[]}:{args:[path.resolve('.')]},env});
 const page=await app.firstWindow(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{

  page.setDefaultTimeout(12000);
  await page.locator('[data-portfolio-project]').first().waitFor();
  const shot=async(name,width,height)=>{
   await page.setViewportSize({width,height});await page.evaluate(()=>document.fonts.ready);
   await page.screenshot({path:'.work/'+(process.argv.includes('--message')?'msg-':'')+name+'.png'});
   const result=await page.evaluate(()=>{
     const visible=el=>{
       const b=el.getBoundingClientRect();
       const c=el.closest('.chat-messages,.chat-layout').getBoundingClientRect();
       return b.height>0 && b.top>=c.top-1 && b.bottom<=Math.min(c.bottom,innerHeight)+1 && b.right<=innerWidth+1;
     };
     const prompts=[...document.querySelectorAll('.welcome-prompts button')];
     const controls=[...document.querySelectorAll('#chat-form .composer-footer button')].filter(b=>b.offsetHeight);
     return {controls:controls.length>=2&&controls.every(visible)&&visible(document.querySelector('#chat-input')),
       prompts:prompts.length===3&&prompts.every(visible),
       chat:document.querySelector('.chat-messages').clientHeight,
       width:document.documentElement.scrollWidth};
   });
   assert.ok(result.controls&&result.chat>=86&&result.width<=width,JSON.stringify(result));
   if(name==='collapsed'&&!process.argv.includes('--message'))assert.ok(result.prompts);
  };
  await shot('wide',1340,820);await shot('compact',1000,720);
  await page.locator('[data-portfolio-project]').first().click();await page.locator('#global-orchestrator-nav:not(.active)').waitFor();
  if(process.argv.includes('--message'))await page.getByText('Проверка завершена. Все три сценария пройдены.').waitFor();
  await shot('project',1100,760);
  await page.locator('#chat-input').fill('Черновик задачи');
  const summary=page.locator('.inline-requests summary').first();
  await summary.focus();
  await summary.press('Enter');
  await page.locator('.inline-requests:not([open])').waitFor();
  await shot('collapsed',1000,720);
  await page.locator('.inline-requests summary').first().click();
  assert.equal(await page.locator('#chat-input').inputValue(),'Черновик задачи');
  assert.deepEqual(errors,[]);console.log('CHAT_LAYOUT_OK');
 }finally{await app.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
