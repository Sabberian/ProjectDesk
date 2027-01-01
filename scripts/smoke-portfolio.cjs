const {_electron:electron}=require('playwright-core'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {Store,atomic,json}=require('../lib/store.cjs'),{GlobalLibrary}=require('../lib/global-library.cjs');
const work=path.resolve(__dirname,'../.work'),profile=path.join(work,'portfolio-'+randomUUID()),projects=['game','test'].map(name=>{const store=new Store(path.join(profile,name));store.create(name);return store.project();});
const lib=new GlobalLibrary(path.join(profile,'global')),cfg=lib.config();cfg.importResult={skills:0};lib.save(cfg);atomic(path.join(profile,'settings.json'),{projects,backupEnabled:false,limitEnabled:false,codexPath:path.join(profile,'missing.exe')});
const env={...process.env,PROJECT_DESK_TEST_IN_PROCESS:'1',PROJECT_DESK_TEST_HIDE_WINDOW:'1',PROJECT_DESK_USER_DATA:profile};delete env.ELECTRON_RUN_AS_NODE;
async function wait(fn,label){const until=Date.now()+30000;while(Date.now()<until){if(await fn())return;await new Promise(r=>setTimeout(r,100));}throw Error('Timeout '+label);}
(async()=>{const executable=process.env.DESK_PORTFOLIO_INSTALLED;let app=await electron.launch({...(executable?{executablePath:executable,args:[]}:{args:[path.join(__dirname,'..')]}),env}),page=await app.firstWindow();await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(w=>w.showInactive()));const errors=[];page.on('pageerror',e=>errors.push(e.message));const api=(name,...args)=>page.evaluate(({name,args})=>window.desk.invoke(name,...args),{name,args});
try{
 await page.locator('#global-orchestrator-nav').waitFor();assert.equal(await page.locator('#orchestrator-tab').textContent(),'Общий оркестратор');
 await app.evaluate((_,fixture)=>{const {Codex}=process.mainModule.require('./lib/codex.cjs'),{spawn}=process.mainModule.require('node:child_process');Codex.prototype.launch=function(){return spawn(process.execPath,[fixture],{windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,ELECTRON_RUN_AS_NODE:'1'}});};},path.join(__dirname,'fixtures/portfolio-server.cjs'));
 const boot=await api('bootstrap'),root=boot.coordinator.root;
 await page.locator('#chat-input').fill('Распредели задачи между game и test');await page.locator('#send-message').click();
 await wait(async()=>(await api('pipelineState',root)).decisions.length===2,'two project questions');
 await page.locator('#requests-nav').click();await wait(()=>page.locator('form[data-decision]').count().then(n=>n===2),'combined inbox');
 let data=await api('pipelineState',root);assert.equal(new Set(data.decisions.map(d=>d.sourceRoot)).size,2);
 const gameDecision=data.decisions.find(d=>d.projectName==='game');await page.locator('form[data-decision="'+gameDecision.id+'"]').getByRole('button',{name:'Второй',exact:true}).click();
 await wait(async()=>(await api('pipelineState',root)).decisions.length===1,'answer routed to game');
 assert.equal((await api('pipelineState',projects[1].root)).decisions.length,1);
 const userStore=new Store(projects[0].root);userStore.writeDocument('notes/user.md','Исходная запись','user');const approval=userStore.writeDocument('notes/user.md','Утверждённая правка','agent');assert.equal(approval.approvalRequired,true);
 await wait(async()=>(await api('pipelineState',root)).decisions.some(d=>d.kind==='approval'),'user document approval aggregated');
 await wait(()=>page.locator('form[data-decision]').count().then(n=>n===2),'approval in inbox');
 const record=(await api('pipelineState',root)).decisions.find(d=>d.kind==='approval');await page.locator('form[data-decision="'+record.id+'"]').getByRole('button',{name:'Разрешить изменение',exact:true}).click();
 await wait(()=>fs.readFileSync(userStore.resolve('notes/user.md'),'utf8')==='Утверждённая правка','approved write routed');

 await page.locator('#global-orchestrator-nav').click();await wait(()=>page.locator('.chat-messages').textContent().then(t=>t.includes('Супервизоры получили')),'central history');
 const globalPipeline=json(path.join(root,'.orchestrator/pipeline.json'));assert.ok(globalPipeline.processed.some(id=>id.startsWith('project-report-'))||globalPipeline.inbox.some(e=>e.kind==='project_report'));
 await page.locator('#chat-input').fill('Закрой game');await page.locator('#send-message').click();
 await wait(async()=>(await api('pipelineState',root)).decisions.some(d=>d.id.startsWith('close-project-')),'close request');
 const close=(await api('pipelineState',root)).decisions.find(d=>d.id.startsWith('close-project-'));await page.locator('form[data-decision="'+close.id+'"]').getByRole('button',{name:'Закрыть проект',exact:true}).click();
 await wait(async()=>(await api('projects')).find(p=>p.name==='game').closedAt,'project archived');assert.ok(fs.existsSync(path.join(projects[0].root,'project.json')));
 const archivedRoot=projects[0].root;
 const archivedQueue=await api('teamState',archivedRoot);
 await api('runtimeConfigure',archivedRoot,{autoAgents:false});
 await api('runtimeConfigure',archivedRoot,{autoAgents:true});
 await assert.rejects(api('runtimeConfigure',archivedRoot,{autoAgents:true,enabled:true}),/режим/);
 const savedQueue=await api('teamState',archivedRoot);
 assert.equal(savedQueue.autoAgents,true);assert.equal(savedQueue.enabled,false);
 assert.equal(savedQueue.startHold,archivedQueue.startHold);
 await assert.rejects(api('teamConfigure',archivedRoot,{enabled:true}),/открытому/);
 await assert.rejects(api('chat',projects[0].root,'не запускай'),/закрыт/);
 for(const [op,label] of [['reopen','Вернуть проект'],['create','Создать проект'],['remove','Убрать из списка']]){
   await wait(async()=>!(await api('snapshot',root)).runtime?.status?.match(/working|starting/),'coordinator ready');
   await api('chat',root,'Lifecycle-'+op);
   let d;
   await wait(async()=>!!(d=(await api('pipelineState',root)).decisions.find(x=>x.id.startsWith(op+'-project-'))),'confirm '+op);
   assert.ok(d.context.includes('Check lifecycle'));
   const registered=async()=>!!(await api('projects')).find(p=>p.name==='Trial');
   assert.equal(await registered(),op==='remove');
   await api('decisionAnswer',root,d.id,{action:'answer',answers:{answer:label}});
   assert.equal(await registered(),op==='create');
 }
 assert.ok(fs.existsSync(path.join(profile,'Trial','project.json')));
 await page.evaluate(()=>refresh());assert.equal((await api('projects')).find(p=>p.name==='game').closedAt,null);
 await page.locator('.project-nav[data-project="'+projects[0].id+'"]').click();await page.locator('.nav[data-nav=chat]').click();await page.locator('#chat-input').waitFor();
 await page.locator('#global-orchestrator-nav').click();await page.screenshot({path:path.join(work,'portfolio-global-chat.png')});
 await page.locator('#requests-nav').click();await page.screenshot({path:path.join(work,'portfolio-requests.png')});
 await page.locator('#codex-archive-nav').click();assert.ok(await page.locator('#archive-import').isVisible());
 await page.reload();await page.locator('#global-orchestrator-nav').waitFor();assert.equal(await page.locator('#orchestrator-tab').textContent(),'Общий оркестратор');assert.equal((await api('pipelineState',root)).decisions.length,1);await page.setViewportSize({width:1000,height:800});await page.screenshot({path:path.join(work,'portfolio-compact.png')});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));assert.deepEqual(errors,[]);console.log('PORTFOLIO_OK',JSON.stringify({projects:2,combinedRequests:2,closure:true,profile}));
}finally{await app.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
