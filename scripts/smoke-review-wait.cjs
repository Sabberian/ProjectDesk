const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {randomUUID,createHash}=require('node:crypto'),{_electron:electron}=require('playwright-core');
const {Store,atomic}=require('../lib/store.cjs'),{Pipeline}=require('../lib/pipeline.cjs'),{GlobalLibrary}=require('../lib/global-library.cjs');
async function main(){
 const folder=fs.mkdtempSync(path.resolve('.work/review-wait-')),profile=path.join(folder,'profile'),s=new Store(path.join(folder,'project'));
 s.create('Проверка доступа к пакету');
 const globals=new GlobalLibrary(path.join(profile,'global')),cfg=globals.config();cfg.importResult={skills:0};globals.save(cfg);
 atomic(path.join(profile,'settings.json'),{projects:[s.project()],workspaceIsolation:{[s.root]:false},backupEnabled:false,codexPath:require('electron')});
 const pipeline=new Pipeline({store:()=>s,changed:()=>{}}),work=pipeline.createWork(s.root,{title:'Независимая проверка пакета',goal:'Проверить исходные материалы',kind:'general'});
 work.phase='review';pipeline.save(s.root);
 const primary='files/primary.txt';fs.writeFileSync(s.resolve(primary),'fixture');
 const plan={workId:work.id,title:work.title,paths:[primary],criteria:'Прочитать файл',expertise:'',roles:['code','requirements','integration','domain','ux'].map(role=>({role,selected:role==='requirements',reason:'Документальная проверка'}))};
 atomic(s.resolve('.orchestrator/reviews.json'),{version:1,plans:[plan],runs:[{id:randomUUID(),workId:work.id,round:1,status:'submitted',role:'requirements',verdict:'blocked'}],findings:[],acceptances:[]});
 const ref={path:'files/verified.json',sha256:createHash('sha256').update('pending').digest('hex')};
 const env={...process.env,PROJECT_DESK_TEST_IN_PROCESS:'1',PROJECT_DESK_TEST_MODE:'1',PROJECT_DESK_TEST_HIDE_WINDOW:'1',PROJECT_DESK_TEST_FIXTURE:path.resolve('scripts/fixtures/pipeline-server.cjs'),PROJECT_DESK_USER_DATA:profile,DESK_PIPELINE_CONTROL:path.join(folder,'control.json'),DESK_PIPELINE_LOG:path.join(folder,'events.jsonl')};atomic(env.DESK_PIPELINE_CONTROL,{});delete env.ELECTRON_RUN_AS_NODE;
 const app=await electron.launch({args:[path.resolve('.')],env});
 try{const page=await app.firstWindow();page.setDefaultTimeout(25000);
  await page.evaluate(({root,id,ref})=>window.desk.invoke('reviewWaitForScope',root,id,ref),{root:s.root,id:work.id,ref});
  await page.locator('#global-orchestrator-nav').waitFor();await page.locator('.nav[data-nav=home]').click();await page.locator('.project-card').click();await page.locator('.nav[data-nav=chat]').click();
  const chip=page.locator('[data-work="'+work.id+'"]');await chip.waitFor();assert.match(await chip.innerText(),/Ожидает проверенного манифеста/);
  assert.equal(await page.locator('form[data-decision]').count(),0);
  await chip.click();await page.locator('#close-work').waitFor();
  await page.screenshot({path:path.join(folder,'review-wait.png')});fs.writeFileSync(path.join(folder,'review-wait.html'),await page.content());
  console.log('REVIEW_WAIT_VISIBLE_NO_DECISION',folder);
 }finally{await app.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
