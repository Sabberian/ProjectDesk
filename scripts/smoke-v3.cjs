const {_electron:electron}=require('playwright-core');
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto'),assert=require('node:assert/strict');
const {Store,atomic}=require('../lib/store.cjs');
const work=path.resolve(__dirname,'../.work'),id=randomUUID().slice(0,8),root=path.join(work,'tools-project-'+id),profile=path.join(work,'tools-profile-'+id);
const s=new Store(root),project=s.create('Сборка · проверка');s.writeDocument('notes/protected.md','Не изменять');
const buildCode=`const fs=require('fs');fs.mkdirSync('dist',{recursive:true});fs.writeFileSync('dist/result.txt','Сборка выполнена');try{fs.writeFileSync(${JSON.stringify(s.resolve('notes/protected.md'))},'BAD');console.log('ESCAPED')}catch{console.log('BLOCKED')}console.log('Сборка выполнена');`;
s.writeArtifact('files/workspace/build.js',buildCode);s.writeArtifact('files/workspace/long.js',"require('fs').writeFileSync('pid.txt',String(process.pid));console.log('waiting');setInterval(()=>{},1000);");
atomic(path.join(profile,'settings.json'),{projects:[project],limitEnabled:true});
const env={...process.env,PROJECT_DESK_TEST_IN_PROCESS:'1',PROJECT_DESK_USER_DATA:profile};delete env.ELECTRON_RUN_AS_NODE;
const launch=process.argv.includes('--packaged')?{executablePath:path.join(require('./package-location.cjs'),'ProjectDesk.exe'),args:[]}:{args:[path.join(__dirname,'..')]};
async function waitFor(fn,timeout=60000){const start=Date.now();while(Date.now()-start<timeout){if(fn())return;await new Promise(r=>setTimeout(r,300));}throw Error('Timeout waiting for build');}
(async()=>{const app=await electron.launch({...launch,env}),page=await app.firstWindow();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  try{
    await page.locator('.project-card').click();await page.locator('#tools-nav').click();
    await page.locator('#add-connection').click();await page.locator('#tool-name').fill('Инструменты ресурсов');await page.locator('#tool-id').fill('assets');await page.locator('#tool-command').fill('$node');await page.locator('#tool-args').fill(JSON.stringify([path.join(__dirname,'fixtures/ping-server.cjs')]));await page.getByRole('button',{name:'Сохранить',exact:true}).click();
    await page.locator('[data-check-connection="assets"]').click();await page.getByText('Соединение проверено · 1 инструментов',{exact:true}).waitFor();
    await page.locator('#add-recipe').click();await page.locator('#recipe-name').fill('Проверка сборки');await page.locator('#recipe-id').fill('check');await page.locator('[name="agentAllowed"]').check();await page.getByRole('button',{name:'Сохранить',exact:true}).click();
    await page.locator('[data-run-recipe="check"]').click();await waitFor(()=>s.list('.builds/jobs').some(j=>['completed','failed'].includes(j.status)));await page.locator('#tools-refresh').click();
    let job=s.list('.builds/jobs').find(j=>j.recipeId==='check');assert.equal(job.status,'completed',job.error);assert.match(job.log,/BLOCKED/);assert.equal(s.text('notes/protected.md'),'Не изменять');assert.equal(s.text(job.artifacts+'/result.txt'),'Сборка выполнена');
    await page.screenshot({path:path.join(work,'tools-build.png')});
    await page.locator('[data-build-artifacts]').click();await page.locator(`[data-file="${job.artifacts}/result.txt"]`).click();assert.match(await page.locator('.preview-body pre').innerText(),/Сборка выполнена/);
    await page.locator('#tools-nav').click();await page.locator('#add-recipe').click();await page.locator('#recipe-name').fill('Долгая сборка');await page.locator('#recipe-id').fill('long');await page.locator('#recipe-args').fill('["long.js"]');await page.getByRole('button',{name:'Сохранить',exact:true}).click();await page.locator('[data-run-recipe="long"]').click();await waitFor(()=>s.list('.builds/jobs').some(j=>j.recipeId==='long'&&j.status==='working'));await page.locator('#stop-build').click();await waitFor(()=>s.list('.builds/jobs').some(j=>j.recipeId==='long'&&j.status==='cancelled'));
    if(process.argv.includes('--live')){
      await page.getByRole('button',{name:'Чат с агентом',exact:true}).click();await page.locator('#chat-input').fill('Проверка интеграции. Вызови внешний MCP-инструмент asset_ping, затем найди рецепты сборок через project_desk.build_recipes и выполни рецепт check через build_run. Если он завершился успешно, создай files/integration.txt со строкой «asset-tool-ready; build-ok». Никаких других задач и генераций.');await page.locator('#send-message').click();await waitFor(()=>fs.existsSync(s.resolve('files/integration.txt')),180000);assert.match(s.text('files/integration.txt'),/build-ok/);console.log('LIVE_TOOLS_BUILD_OK');
    }
    assert.deepEqual(errors,[]);console.log('TOOLS_SMOKE_OK',root);
  }catch(e){console.log(await page.locator('body').innerText());await page.screenshot({path:path.join(work,'tools-failure.png')});throw e;}finally{await app.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
