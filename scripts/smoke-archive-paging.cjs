const {_electron:electron}=require('playwright-core'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{createHash}=require('node:crypto');
const {atomic}=require('../lib/store.cjs'),{GlobalLibrary}=require('../lib/global-library.cjs');
const root=fs.mkdtempSync(path.resolve(__dirname,'../.work/archive-ui-')),profile=path.join(root,'profile'),id='12345678-1234-1234-1234-123456789abc',folder=path.join(profile,'codex-archive',id);
const globals=new GlobalLibrary(path.join(profile,'global')),config=globals.config();config.importResult={};globals.save(config);
atomic(path.join(profile,'settings.json'),{projects:[],backupEnabled:false,limitEnabled:false,codexPath:path.join(root,'missing.exe')});
const messages=Array.from({length:85},(_,i)=>({id:String(i),role:i%2?'assistant':'user',text:'Сообщение '+String(i).padStart(3,'0')+'\n\nПолная история сохраняется. Проверка Unicode: ёжик 😀.',createdAt:'2026-01-01T00:00:00Z'}));
atomic(path.join(folder,'messages.json'),messages);atomic(path.join(profile,'codex-archive/index.json'),[{id,title:'Проверка страниц архива',cwd:'',messages:messages.length,updatedAt:'2026-01-01T00:00:00Z'}]);
const hash=()=>createHash('sha256').update(fs.readFileSync(path.join(folder,'messages.json'))).digest('hex'),original=hash();
const env={...process.env,PROJECT_DESK_TEST_IN_PROCESS:'1',PROJECT_DESK_TEST_HIDE_WINDOW:'1',PROJECT_DESK_USER_DATA:profile};delete env.ELECTRON_RUN_AS_NODE;
(async()=>{const app=await electron.launch({executablePath:path.join(require('./package-location.cjs'),'ProjectDesk.exe'),args:[],env});try{
 const page=await app.firstWindow(),errors=[];page.on('pageerror',e=>errors.push(e.message));await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(w=>w.showInactive()));
 await page.locator('#codex-archive-nav').click();await page.locator('[data-archive-chat]').click();await page.getByText('Сообщение 000',{exact:true}).waitFor();assert.equal(await page.locator('.archive-conversation .message').count(),40);
 await page.locator('#archive-next').click();await page.getByText('Сообщение 040',{exact:true}).waitFor();assert.equal(await page.locator('.archive-conversation .message').count(),40);
 await page.setViewportSize({width:1100,height:760});await page.screenshot({path:path.join(root,'archive-page.png')});
 await page.locator('#archive-next').click();await page.getByText('Сообщение 080',{exact:true}).waitFor();assert.equal(await page.locator('.archive-conversation .message').count(),5);assert.equal(await page.locator('#archive-next').isDisabled(),true);
 await page.locator('#archive-prev').click();await page.getByText('Сообщение 040',{exact:true}).waitFor();assert.equal(hash(),original);assert.equal((await page.evaluate(()=>window.desk.invoke('memoryState'))).agents.resident,0);assert.deepEqual(errors,[]);
 fs.writeFileSync(path.join(root,'result.json'),JSON.stringify({scope:'disposable packaged archive UI',version:require('../package.json').version,messages:85,pages:[40,40,5],originalUnchanged:true,agentsStarted:0},null,2));console.log('ARCHIVE_PAGING_UI_OK '+root);
 }finally{await app.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
