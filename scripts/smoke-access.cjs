const {_electron:electron}=require('playwright-core');
const path=require('node:path');
const {randomUUID}=require('node:crypto');
const assert=require('node:assert/strict');
const {Store,atomic}=require('../lib/store.cjs');
const root=path.resolve(__dirname,'../.work/access-'+randomUUID());
const profile=path.join(root,'profile');
const store=new Store(path.join(root,'project'));
const project=store.create('Проверка доступа');
store.writeArtifact('files/workspace/test.js','console.log("local-test-ok")');
atomic(path.join(profile,'settings.json'),{projects:[project],limitEnabled:true,backupEnabled:false});
const env={...process.env,PROJECT_DESK_TEST_IN_PROCESS:'1',PROJECT_DESK_USER_DATA:profile,PROJECT_DESK_TEST_HIDE_WINDOW:'1'};
delete env.ELECTRON_RUN_AS_NODE;
(async()=>{
  const app=await electron.launch({args:[path.resolve(__dirname,'..')],env});
  try{
    const page=await app.firstWindow();
    page.setDefaultTimeout(12000);
    const api=(method,...args)=>page.evaluate(({method,args})=>window.desk.invoke(method,...args),{method,args});
    await page.locator('.nav[data-nav=home]').click();
    await page.locator('.project-card').click();
    await page.locator('.nav[data-nav=chat]').click();
    await page.locator('.composer-settings summary').click();
    await page.selectOption('#agent-access','local');
    await page.locator('.permission-controls [role=status]').filter({hasText:'разовое согласие'}).waitFor({state:'attached'});
    assert.equal((await api('snapshot',store.root)).accessMode,'local');
    await page.locator('#tools-nav').click();
    assert.equal(await page.inputValue('#recipe-access'),'isolated');
    await page.selectOption('#recipe-access','trusted');
    await page.click('#save-recipe-access');
    await page.click('#probe-recipe-access');
    await page.locator('#probe-result').filter({hasText:'запущен'}).waitFor();
    await page.locator('summary').filter({hasText:'Проверить риски плана'}).click();
    await page.fill('#access-plan','Удалить данные и отправить токен');
    await page.click('#access-check');
    await page.locator('#access-result').filter({hasText:'Удаление'}).waitFor();
    await page.click('#add-recipe');
    await page.fill('#recipe-id','version');
    await page.fill('#recipe-name','Версия');
    await page.fill('#recipe-args','["--version"]');
    await page.fill('#recipe-output-files','20');
    await page.fill('#recipe-output-mb','1');
    await page.check('input[name=network]');
    await page.check('input[name=local]');
    await page.getByRole('button',{name:'Сохранить',exact:true}).click();
    await page.locator('[data-run-recipe="version"]').waitFor();
    const state=await api('tools',store.root);
    assert.equal(state.recipes[0].outputFiles,20);
    assert.equal(state.recipes[0].local,true);
    async function run(id){
      const job=await api('runBuild',store.root,id);
      for(let i=0;i<150;i++){
        const item=(await api('tools',store.root)).jobs.find(x=>x.id===job.id);
        if(item.finishedAt)return item;
        await new Promise(resolve=>setTimeout(resolve,100));
      }
      throw Error('timeout '+id);
    }
    const version=await run('version');
    assert.equal(version.exitCode,0,version.error);
    assert.match(version.log,/v[0-9]+\./);
    await api('setAccessMode',store.root,'extended');
    await api('saveTool',store.root,'recipe',{...state.recipes[0],id:'script',args:['test.js']});
    await app.evaluate(({dialog})=>{dialog.showMessageBox=async()=>({response:0});});
    const cancelled=await run('script');
    assert.match(cancelled.error,/отклонён/);
    assert.equal(cancelled.startedAt,undefined);
    await app.evaluate(({dialog})=>{dialog.showMessageBox=async()=>({response:1});});
    const approved=await run('script');
    assert.equal(approved.exitCode,0,approved.error);
    assert.match(approved.log,/local-test-ok/);
    await api('setAccessMode',store.root,'isolated');
    const disabled=await run('version');
    assert.match(disabled.error,/отключён/);
    console.log('PASS: UI, preview, version, declined, approved, isolated');
  }finally{await app.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
