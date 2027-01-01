const {_electron:electron}=require('playwright-core');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {Store,atomic}=require('../lib/store.cjs');
const {GlobalLibrary}=require('../lib/global-library.cjs');
const fixture=path.resolve('.work','chat-layout-'+randomUUID());
const profile=path.join(fixture,'profile');
const projectStore=new Store(path.join(fixture,'project'));
const project=projectStore.create('Проект Атлас');
projectStore.writeDocument('notes/План.md','# План запуска');projectStore.writeArtifact('files/Отчёт.txt','Проверка');const chosen=projectStore.saveTask({title:'Подготовить сборку интерфейса',priority:'urgent'});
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
 const exe=process.env.DESK_SECTIONS_EXECUTABLE;
 const app=await electron.launch({...exe?{executablePath:exe,args:[]}:{args:[path.resolve('.')]},env});
 const page=await app.firstWindow(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 try{

  page.setDefaultTimeout(5000);
  await page.locator('[data-portfolio-project]').first().waitFor();
  const output=path.resolve('.work',process.argv[2]||'panels');
  fs.mkdirSync(output,{recursive:true});
  const all='home overview board task task-status files notes search history requests reviews results briefs connections runtime tools memory backups diagnostics settings globals codex-archive day'.split(' ');
  for(const name of all){
    if(process.argv[3]&&!process.argv[3].split(',').includes(name))continue;
    if(name==='codex-archive'){
      await page.locator('#codex-archive-nav').click();
      await page.locator('.archive-list').waitFor();
      await page.locator('.archive-list [role=status]').waitFor({state:'hidden'});
    }else await page.evaluate(async name=>{
      const p=state.projects[0];
      await navigate(name==='task'?'board':name,['codex-archive','day'].includes(name)?state.coordinator:p);
    },name);
    if(name==='task-status')await page.locator('[data-status-task]').first().waitFor();
    if(name==='settings')await page.locator('.settings-jumps').waitFor();
    if(name==='task'){await page.locator('[data-task]').first().click();await page.locator('#task-title').waitFor();}
    for(const width of [1320,1000]){
      await page.setViewportSize({width,height:width===1000?720:830});
      await page.waitForTimeout(240);
      const m=await page.evaluate(()=>{
        const e=document.querySelector('.content');
        return [e.scrollWidth-e.clientWidth,document.documentElement.scrollWidth-innerWidth,e.innerText.slice(0,40).replaceAll('\n',' ')];
      });
      if(width===1000||m[0]||m[1])console.log(name,width,...m);
      assert.ok(m[0]<=1&&m[1]<=1,name+' '+width+' '+m.join(' '));
      await page.screenshot({path:path.join(output,name+'-'+width+'.png')});
    }
    if(name==='task')await page.locator('#cancel-dialog').click();
    if(name==='board'){
      const jumps=page.locator('.column-jumps button');
      assert.equal(await jumps.count(),6);
      await jumps.last().click();
      assert.equal(await page.evaluate(()=>document.activeElement.dataset.status),'superseded');
    }
    if(name==='settings'){
      await page.locator('.settings-jumps').getByText('Обновления',{exact:true}).click();
      assert.equal(await page.evaluate(()=>document.activeElement.id),'update-panel');
      await page.keyboard.press('Control+Shift+P');
      await page.locator('#section-picker input').fill('Все задачи');
      await page.keyboard.press('Alt+ArrowLeft');
      await page.keyboard.press('Control+k');
      assert.equal(await page.evaluate(()=>state.page),'settings');
      await page.screenshot({path:path.join(output,'picker-1000.png')});
      await page.keyboard.press('Enter');
      await page.locator('#task-status-query').waitFor();
    }
    if(name==='task-status'){
      await page.locator('#task-status-query').fill('zzzzz_без_результата');
      await page.locator('#task-status-results').getByText(/Совпадений нет/).waitFor();
      await page.locator('#task-status-reset').click();
      await page.locator('[data-status-task]').first().waitFor();
      assert.equal(await page.locator('#task-status-query').inputValue(),'');
    }
  }
  assert.deepEqual(errors,[]);
  console.log('SECTIONS_OK');
 }finally{await app.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
