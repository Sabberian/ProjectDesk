const {_electron:electron}=require('playwright-core');
const path=require('node:path');
const fs=require('node:fs');
const assert=require('node:assert/strict');
const {Store}=require('../lib/store.cjs');
const workspace=path.resolve(__dirname,'../.work');
const parent=path.join(workspace,'smoke-projects');fs.mkdirSync(parent,{recursive:true});
const {randomUUID}=require('node:crypto');
const run=randomUUID().slice(0,8),data=path.join(workspace,'smoke-user-'+run);
const name='Тихий остров '+run;
(async()=>{
  const env={...process.env,PROJECT_DESK_USER_DATA:data};delete env.ELECTRON_RUN_AS_NODE;
  const launch=process.argv.includes('--packaged')?{executablePath:path.join(require('./package-location.cjs'),'ProjectDesk.exe'),args:[]}:{args:[path.join(__dirname,'..')]};
  const app=await electron.launch({...launch,env,timeout:30000});
  const page=await app.firstWindow();const errors=[];page.on('pageerror',e=>errors.push(e.message));
  try{
    await app.evaluate(({dialog},parent)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[parent]});},parent);
    await page.getByRole('button',{name:'Создать первый проект'}).click();
    await page.locator('#project-name').fill(name);await page.locator('#project-description').fill('Тестовый проект: исследование острова и концепты персонажей.');await page.getByRole('button',{name:'Сохранить',exact:true}).click();
    await page.getByRole('heading',{name,exact:true}).waitFor();
    await page.getByRole('button',{name:'Задачи',exact:true}).click();await page.locator('#new-task').click();
    await page.locator('#task-title').fill('Концепт персонажа');await page.locator('#task-description').fill('Подготовить варианты для выбора');await page.locator('#task-priority').selectOption('high');await page.getByRole('button',{name:'Сохранить',exact:true}).click();
    await page.getByRole('heading',{name:'Концепт персонажа',exact:true}).click();await page.locator('#task-comment').fill('Сгенерируй 100 изображений, я выберу понравившееся');await page.getByRole('button',{name:'Сохранить',exact:true}).click();
    await page.getByRole('button',{name:'Заметки и контекст',exact:true}).click();await page.locator('#new-document').click();await page.locator('#doc-name').fill('Видение');await page.locator('#doc-body').fill('Тихий остров. Исследование и открытия.');await page.getByRole('button',{name:'Сохранить',exact:true}).click();
    await page.locator('#doc-editor').waitFor();assert.equal(await page.locator('#doc-editor').inputValue(),'Тихий остров. Исследование и открытия.');
    const root=path.join(parent,name),store=new Store(root);
    fs.writeFileSync(store.resolve('files/preview.html'),'<!doctype html><html lang="ru"><body style="background:#eee;color:#222;font:20px sans-serif;padding:40px"><h1>Тихий остров</h1><p>HTML просмотр работает</p><script>parent.document.body.innerHTML="BAD"</script></body></html>');
    fs.writeFileSync(store.resolve('files/reference.png'),Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aN1cAAAAASUVORK5CYII=','base64'));
    const stream='BT /F1 24 Tf 72 720 Td (Project Desk - PDF preview works) Tj ET';
    const objects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R] /Count 1 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`];let pdf='%PDF-1.4\n',offsets=[0];for(let i=0;i<objects.length;i++){offsets.push(Buffer.byteLength(pdf));pdf+=`${i+1} 0 obj\n${objects[i]}\nendobj\n`;}const xref=Buffer.byteLength(pdf);pdf+=`xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;fs.writeFileSync(store.resolve('files/test.pdf'),pdf);
    await page.getByRole('button',{name:'Файлы',exact:true}).click();await page.locator('[data-file="files/preview.html"]').click();await page.locator('iframe').waitFor();assert.equal(await page.frameLocator('iframe').getByRole('heading',{name:'Тихий остров'}).textContent(),'Тихий остров');assert.equal(await page.locator('.sidebar').count(),1);
    await page.locator('[data-file="files/test.pdf"]').click();await page.locator('object').waitFor();await new Promise(r=>setTimeout(r,1500));await page.screenshot({path:path.join(workspace,'pdf.png')});
    await page.locator('#file-to-chat').click();assert.match(await page.locator('#chat-input').inputValue(),/test.pdf/);
    await page.getByRole('button',{name:'Задачи',exact:true}).click();await page.screenshot({path:path.join(workspace,'board.png')});
    await page.setViewportSize({width:1000,height:720});await page.getByRole('button',{name:'Файлы',exact:true}).click();await page.screenshot({path:path.join(workspace,'files-small.png')});
    await page.setViewportSize({width:1440,height:940});
    if(process.argv.includes('--live')){
      await page.getByRole('button',{name:'Чат с агентом',exact:true}).click();await page.locator('#chat-input').fill('Это проверка приложения. Через MCP project_desk прочитай контекст проекта. Создай задачу «Проверка встроенного агента», закрой её как выполненную и создай files/smoke-result.txt со строкой «MCP работает». Затем обязательно прочитай этот файл инструментом artifact_read и измени через artifact_write с expectedHash: запиши точный текст «MCP работает. Версия 2». Сохрани контрольную точку и ответь кратко. Никакой генерации изображений и других действий.');await page.locator('#send-message').click();
      const started=Date.now();while(Date.now()-started<180000){await new Promise(r=>setTimeout(r,1500));if(!fs.existsSync(store.resolve('chats/runtime.json')))continue;const rt=JSON.parse(fs.readFileSync(store.resolve('chats/runtime.json')));if(fs.existsSync(store.resolve('files/smoke-result.txt'))&&store.list('tasks').some(t=>t.title==='Проверка встроенного агента'&&t.status==='done')&&rt.status!=='working')break;if(Date.now()-started>10000&&rt.status!=='working'&&!fs.existsSync(store.resolve('files/smoke-result.txt')))throw Error('Агент завершил работу без ожидаемого артефакта');}
      const runtime=JSON.parse(fs.readFileSync(store.resolve('chats/runtime.json')));console.log('runtime',runtime);assert.equal(fs.existsSync(store.resolve('files/smoke-result.txt')),true,'live MCP artifact missing');assert.equal(store.list('tasks').find(t=>t.title==='Проверка встроенного агента')?.status,'done');console.log('LIVE_AGENT_OK');
      assert.match(store.text('files/smoke-result.txt'),/Версия 2/);assert.equal(store.history('files/smoke-result.txt').length,1);console.log('LIVE_EDIT_OK');
      await page.screenshot({path:path.join(workspace,'chat.png')});
    }
    await page.getByRole('button',{name:'Настройки',exact:true}).click();await page.locator('#refresh-account').click();await page.screenshot({path:path.join(workspace,'settings.png')});
    assert.deepEqual(errors,[]);console.log('UI_SMOKE_OK',root);
  }catch(e){console.log('FRAMES',await Promise.all(page.frames().map(async f=>({url:f.url(),body:await f.locator('body').innerText().catch(()=>'?')}))));await page.screenshot({path:path.join(workspace,'failure.png')});throw e;}finally{await app.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
