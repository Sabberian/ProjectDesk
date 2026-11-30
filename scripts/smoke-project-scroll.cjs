const {_electron:electron}=require('playwright-core');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {Store,atomic}=require('../lib/store.cjs'),{GlobalLibrary}=require('../lib/global-library.cjs');
const profile=path.resolve(__dirname,'../.work/scroll-'+randomUUID());
const projects=Array.from({length:18},(_,i)=>new Store(path.join(profile,'project-'+i)).create('Проект '+(i+1)));
const projectStore=new Store(projects[0].root);
const messages=Array.from({length:60},(_,i)=>({id:'message-'+i,role:'assistant',text:'Сообщение '+i+'\n\n'+('Абзац для просмотра длинной переписки. '.repeat(16))}));
messages[54].text+='\n\n```text\n'+('Wide line '.repeat(60))+'\n```\n\n| A | B | C |\n| --- | --- | --- |\n| 1 | 2 | 3 |';
atomic(projectStore.resolve('chats/messages.json'),messages);
atomic(projectStore.resolve('chats/runtime.json'),{status:'working'});
for(let i=0;i<8;i++)projectStore.saveTask({title:'Тестовая задача '+i});
for(let i=0;i<30;i++)fs.writeFileSync(projectStore.resolve('files/document-'+i+'.txt'),'Long line\n'.repeat(120));
fs.writeFileSync(projectStore.resolve('files/long.html'),'<!doctype html><html><body>'+ '<p>Строка встроенного документа</p>'.repeat(150)+'</body></html>');
fs.writeFileSync(projectStore.resolve('notes/long.md'),'# Длинная заметка\n\n'+'Строка заметки.\n\n'.repeat(150));
const globals=new GlobalLibrary(path.join(profile,'global')),config=globals.config();
config.importResult={skills:0};globals.save(config);
atomic(path.join(profile,'settings.json'),{projects,backupEnabled:false,limitEnabled:false,codexPath:path.join(profile,'missing.exe')});
const env={...process.env,PROJECT_DESK_TEST_IN_PROCESS:'1',PROJECT_DESK_USER_DATA:profile};
delete env.ELECTRON_RUN_AS_NODE;
(async()=>{
 const executablePath=process.env.DESK_SCROLL_EXECUTABLE;
 const app=await electron.launch({...executablePath?{executablePath,args:[]}:{args:[path.resolve(__dirname,'..')]},env}),page=await app.firstWindow();
 try{
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.setViewportSize({width:1000,height:700});
  await page.locator('[data-portfolio-project]').last().waitFor({state:'attached'});
  await page.evaluate(()=>{const panel=document.querySelector('.team-rail');if(panel.hidden)document.querySelector('#team-visibility').click();});
  const check=await page.evaluate(()=>{
    const views=['.sidebar-scroll','.team-rail'];
    for(const s of views)document.querySelector(s).scrollTop=1e5;
    const before=views.map(s=>document.querySelector(s).scrollTop);
    for(let i=0;i<3;i++)render();
    return {before,after:views.map(s=>document.querySelector(s).scrollTop)};
  });
  assert.ok(check.before.every(top=>top>0));
  assert.deepEqual(check.after,check.before);
  const rail=page.locator('.team-rail');
  await rail.hover();
  await page.mouse.wheel(0,-165);
  await page.waitForFunction(top=>document.querySelector('.team-rail').scrollTop<top,check.after[1]);
  await page.evaluate(()=>render());
  assert.ok(await rail.evaluate(e=>e.scrollTop>0));
  const draft=Array.from({length:100},(_,i)=>`Строка черновика ${i+1}`).join('\n');
  await page.locator('#chat-input').fill(draft);
  const prompt=await page.evaluate(()=>{
    const read=()=>{
      const input=document.querySelector('#chat-input');
      return {top:input.scrollTop,value:input.value,focused:document.activeElement===input,
        start:input.selectionStart,end:input.selectionEnd,direction:input.selectionDirection};
    };
    const input=document.querySelector('#chat-input');
    input.setSelectionRange(8,16,'backward');
    input.scrollTop=260;
    const before=read();
    for(let i=0;i<3;i++)render();
    const after=read();
    document.querySelector('#chat-input').blur();
    document.querySelector('#chat-input').scrollTop=420;
    const blurred=read();
    render();
    return {before,after,blurred,afterBlur:read()};
  });
  assert.ok(prompt.before.top>0 && prompt.before.focused);
  assert.equal(prompt.before.value,draft);
  assert.deepEqual(prompt.after,prompt.before);
  assert.ok(prompt.blurred.top>0 && !prompt.blurred.focused);
  assert.equal(prompt.afterBlur.top,prompt.blurred.top);
  assert.equal(prompt.afterBlur.focused,false);
  await page.evaluate(()=>navigate('chat',state.projects[0]));
  assert.equal(await page.locator('#chat-input').evaluate(input=>input.scrollTop),0);
  const transcript=page.locator('.chat-messages');
  const stream=page.locator('#stream-live-answer');
  const send=(event,data)=>app.evaluate(({BrowserWindow},{event,data})=>BrowserWindow.getAllWindows()[0].webContents.send(event,data),{event,data:{root:projectStore.root,...data}});
  const measure=()=>transcript.evaluate(el=>({top:el.scrollTop,gap:el.scrollHeight-el.clientHeight-el.scrollTop}));
  assert.ok((await measure()).gap<=2);
  const beforeDelta=await transcript.evaluate(el=>{
    el.scrollTop=el.scrollHeight-el.clientHeight-40;
    return el.scrollTop;
  });
  await send('delta',{itemId:'live-answer',delta:'Начало ответа\n\n'+ 'Потоковый абзац.\n\n'.repeat(20)});
  await stream.waitFor();
  assert.equal((await measure()).top,beforeDelta);
  await send('delta',{itemId:'live-answer',delta:'Продолжение ответа\n\n'+ 'Еще абзац.\n\n'.repeat(20)});
  await stream.filter({hasText:'Продолжение ответа'}).waitFor();
  assert.equal((await measure()).top,beforeDelta);
  await transcript.evaluate(el=>el.scrollTop=el.scrollHeight);
  await send('delta',{itemId:'live-answer',delta:'Новый абзац в конце\n\n'+ 'Еще текст.\n\n'.repeat(20)});
  await stream.filter({hasText:'Новый абзац в конце'}).waitFor();
  assert.ok((await measure()).gap<=2);
  const nested=await page.evaluate(()=>{
    const box=$('.chat-messages'),message=$('[data-message="message-54"]');
    box.scrollTop+=message.getBoundingClientRect().top-box.getBoundingClientRect().top;
    const read=()=>{
      const current=$('[data-message="message-54"]');
      return [current.getBoundingClientRect().top-$('.chat-messages').getBoundingClientRect().top,
        current.querySelector('pre').scrollLeft,current.querySelector('.chat-table-scroll').scrollLeft];
    };
    message.querySelector('pre').scrollLeft=250;
    message.querySelector('.chat-table-scroll').scrollLeft=90;
    const before=read();
    const earlier=state.snapshot.chat.find(message=>message.id==='message-50');
    earlier.text+='\n\n'+ 'Новая строка.\n\n'.repeat(10);
    render();
    return {before,after:read()};
  });
  assert.ok(nested.before[1]>0 && nested.before[2]>0);
  assert.ok(Math.abs(nested.after[0]-nested.before[0])<=1);
  assert.deepEqual(nested.after.slice(1),nested.before.slice(1));
  await page.locator('#conversation-history > summary').click();
  await page.locator('#chat-older').click();
  await page.locator('[data-message="message-0"]').waitFor();
  assert.equal((await measure()).top,0);
  await page.locator('#chat-latest').click();
  assert.ok((await measure()).gap<=2);

  await page.evaluate(()=>navigate('overview',state.projects[0]));
  const overview=page.locator('.content');
  await overview.hover();
  await page.evaluate(()=>{
    window.scrollTestView=$('.content');
    window.scrollTestTimer=setInterval(requestLiveRender,25);
  });
  try{
    let previous=0;
    for(let i=0;i<5;i++){
      await page.mouse.wheel(0,40);
      await page.waitForFunction(top=>$('.content').scrollTop>top,previous);
      previous=await overview.evaluate(el=>el.scrollTop);
      assert.equal(await page.evaluate(()=>$('.content')===window.scrollTestView),true);
    }
    await page.waitForFunction(()=>$('.content')!==window.scrollTestView);
    assert.equal(await overview.evaluate(el=>el.scrollTop),previous);
  }finally{await page.evaluate(()=>clearInterval(window.scrollTestTimer));}

  const thumb=await overview.evaluate(el=>{
    el.scrollTop=0;
    const r=el.getBoundingClientRect(),bar=el.offsetWidth-el.clientWidth;
    return {x:r.right-bar/2,y:r.top+20,bar};
  });
  assert.ok(thumb.bar>0);
  await page.mouse.move(thumb.x,thumb.y);
  await page.mouse.down();
  try{
    await page.mouse.move(thumb.x,thumb.y+32,{steps:4});
    await page.waitForFunction(()=>$('.content').scrollTop>0);
    const first=await overview.evaluate(el=>el.scrollTop);
    await page.evaluate(()=>{window.scrollTestView=$('.content');requestLiveRender();});
    await page.waitForTimeout(250);
    assert.equal(await page.evaluate(()=>$('.content')===window.scrollTestView),true);
    await page.mouse.move(thumb.x,thumb.y+55,{steps:4});
    await page.waitForFunction(top=>$('.content').scrollTop>top,first);
  }finally{await page.mouse.up();}
  await page.waitForFunction(()=>$('.content')!==window.scrollTestView);

  await page.evaluate(()=>navigate('files',state.projects[0]));
  await page.locator('[data-file="files/document-0.txt"]').click();
  const file=await page.evaluate(()=>{
    const read=()=>[$('.file-browser').scrollTop,$('.preview-body').scrollTop];
    $('.file-browser').scrollTop=250;$('.preview-body').scrollTop=250;
    const before=read();render();return {before,after:read()};
  });
  assert.ok(file.before.every(top=>top>0));
  assert.deepEqual(file.after,file.before);
  await page.locator('[data-file="files/long.html"]').click();
  const html=page.frameLocator('.preview-body iframe').locator('body');
  await html.getByText('Строка встроенного документа').first().waitFor();
  assert.equal(await html.evaluate(()=>{
    document.scrollingElement.scrollTop=340;
    return document.scrollingElement.scrollTop;
  }),340);
  await page.evaluate(()=>render());
  assert.equal(await html.evaluate(()=>document.scrollingElement.scrollTop),340);

  await page.evaluate(()=>navigate('notes',state.projects[0]));
  await page.locator('[data-doc="notes/long.md"]').click();
  const note=page.locator('#doc-editor');
  const notePosition=await note.evaluate(el=>{
    el.scrollTop=300;
    return el.scrollTop;
  });
  assert.ok(notePosition>0);
  await page.evaluate(()=>render());
  assert.equal(await note.evaluate(el=>el.scrollTop),notePosition);
  await page.evaluate(()=>navigate('runtime',state.coordinator));
  await page.locator('[data-runtime-root]').last().waitFor({state:'attached'});
  const runtime=await page.evaluate(()=>{
    const area=document.querySelector('.content');area.scrollTop=800;const before=area.scrollTop;render();return [before,document.querySelector('.content').scrollTop];
  });
  assert.ok(runtime[0]>0);assert.equal(runtime[0],runtime[1]);
  assert.deepEqual(errors,[]);
  console.log('LIVE_CHAT_AND_WORKSPACE_SCROLL_PRESERVED');
 }catch(error){await page.screenshot({path:path.join(profile,'failure.png')});console.log((await page.locator('body').innerText()).slice(0,1400));throw error;}finally{await app.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
