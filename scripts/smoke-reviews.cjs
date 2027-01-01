const {_electron:electron}=require('playwright-core'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {Store,atomic,json}=require('../lib/store.cjs'),{GlobalLibrary}=require('../lib/global-library.cjs');
const work=path.resolve(__dirname,'../.work'),profile=path.join(work,'reviews-'+randomUUID()),log=path.join(profile,'fixture.jsonl'),s=new Store(path.join(profile,'project'));s.create('Проверка пяти ролей');
atomic(s.resolve('files/app/math.cjs'),'module.exports=(a,b)=>a-b;\n');atomic(s.resolve('files/app/math.test.cjs'),"const test=require('node:test'),assert=require('node:assert/strict'),add=require('./math.cjs');test('positive and negative sums',()=>{assert.equal(add(1,2),3);assert.equal(add(-1,1),0);});\n");atomic(s.resolve('files/app/index.html'),'<html lang="ru"><title>Test UI</title><button aria-label="Сохранить">Сохранить</button></html>');
const g=new GlobalLibrary(path.join(profile,'global')),cfg=g.config();cfg.importResult={skills:0};g.save(cfg);atomic(path.join(profile,'settings.json'),{projects:[s.project()],workspaceIsolation:{[s.root]:process.env.DESK_TEST_ISOLATION==='1'},backupEnabled:false,limitEnabled:false,codexPath:process.env.DESK_REVIEW_INSTALLED || require('electron')});
const env={...process.env,PROJECT_DESK_TEST_IN_PROCESS:'1',PROJECT_DESK_TEST_MODE:'1',PROJECT_DESK_TEST_FIXTURE:path.join(__dirname,'fixtures/review-server.cjs'),DESK_REVIEW_LOG:log,DESK_FIXTURE_NODE:process.execPath,PROJECT_DESK_USER_DATA:profile};delete env.ELECTRON_RUN_AS_NODE;
async function wait(fn,label){const until=Date.now()+180000;while(Date.now()<until){if(await fn())return;const logs=fs.existsSync(log)?fs.readFileSync(log,'utf8'):'';if(logs.includes('"event":"error"'))throw Error(logs.split('\n').filter(l=>l.includes('"event":"error"')).join('\n'));await new Promise(r=>setTimeout(r,150));}throw Error('Review timeout: '+label);}
(async()=>{const executable=process.env.DESK_REVIEW_INSTALLED,launch=executable?{executablePath:executable,args:[]}:{args:[path.join(__dirname,'..')]};let app=await electron.launch({...launch,env}),page=await app.firstWindow();const errors=[];page.on('pageerror',e=>errors.push(e.message));const api=(name,...args)=>page.evaluate(({name,args})=>window.desk.invoke(name,...args),{name,args});
try{await page.locator('#global-orchestrator-nav').waitFor();await app.evaluate(()=>{
 const {ResourceMonitor}=process.mainModule.require('./lib/resource-monitor.cjs');
 // Unpackaged Electron has no installed TokenProof helper. Use the same
 // synthetic machine for the scheduler's sustained RAM and commit forecast.
 ResourceMonitor.prototype.heavyCapacity=()=>({stableMB:8192,commitMB:16384});
 ResourceMonitor.prototype.snapshot=()=>({cpu:1,freeMB:8192,totalMB:16384,cpuUsage:0,gpu:null});
});
 await api('saveTool',s.root,'recipe',{id:'fixture-math',metricStage:'test',name:'Fixture arithmetic',command:'$node',args:['math.test.cjs'],source:'files/app',output:'out',network:false,agentAllowed:true,timeoutSec:30});
 await page.locator('.project-nav').click();await page.locator('.nav[data-nav=chat]').click();await page.locator('#chat-input').fill('Проверь подготовленный результат всеми необходимыми независимыми ролями и исправь замечания.');await page.locator('#send-message').click();
 await wait(async()=>(await api('pipelineState',s.root)).decisions.length===1,'spec approval');let data=await api('pipelineState',s.root),direction=data.works[0],decision=data.decisions[0];await api('decisionAnswer',s.root,decision.id,{answers:{answer:'Утвердить план'},action:'approve'});
 await wait(async()=>(await api('reviewState',s.root)).runs.filter(r=>r.round===2&&r.status==='submitted').length===5,'correction and five rechecks');
 let state=await api('reviewState',s.root);assert.equal(state.runs.length,10);assert.equal(new Set(state.runs.map(r=>r.workerId)).size,10);assert.ok(state.findings.length>=2);assert.ok(state.findings.every(f=>f.status==='resolved'));assert.ok(state.runs.some(r=>r.role==='integration'&&r.evidence?.some(e=>e.kind==='execution'&&e.exitCode===0)));
 await wait(async()=>(await api('pipelineState',s.root)).decisions.some(d=>d.kind==='visual'),'visual decision');assert.notEqual((await api('pipelineState',s.root)).works[0].status,'done');
 await page.locator('#reviews-nav').click();await page.locator('.review-run').first().waitFor();assert.equal(await page.locator('.review-run').count(),10);await page.locator('[data-review-report]').first().click();await page.locator('#close-review').waitFor();await page.locator('#close-review').click();await page.screenshot({path:path.join(work,'reviews-independent-roles.png')});
 if(process.env.DESK_TEST_ISOLATION==='1'){assert.ok(fs.readFileSync(s.resolve('files/app/math.cjs'),'utf8').includes('a-b'));const ws=await api('runtimeOverview');assert.ok(ws.projects[0].workspaces.goals.length);assert.ok((await api('workspaceDiff',s.root,direction.id)).patch.includes('a+b'));}
 const visual=(await api('pipelineState',s.root)).decisions.find(d=>d.kind==='visual');await api('decisionAnswer',s.root,visual.id,{answers:{answer:'Принять визуальный результат'},action:'answer'});
 await wait(async()=>(await api('pipelineState',s.root)).works[0].status==='done','supervisor acceptance');state=await api('reviewState',s.root);assert.equal(state.acceptances.length,1);assert.ok(fs.readFileSync(s.resolve('files/app/math.cjs'),'utf8').includes('a+b'));
 // Review history remains readable after each review process has released its resources.
 const first=state.runs[0];await page.locator('.review-older > summary').click();await page.locator('[data-review-chat="'+first.id+'"]').click();await page.locator('.worker-pane').waitFor();assert.ok((await page.locator('.worker-messages').textContent()).includes('Ревью'));await page.locator('#reviews-nav').click();await page.locator('.review-run').first().waitFor();
 await page.setViewportSize({width:1000,height:800});await page.screenshot({path:path.join(work,'reviews-compact.png')});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
 const receiptId=state.runs.find(run=>run.round===2&&run.role==='integration').evidence.find(e=>e.kind==='execution').receiptId;
 const jobIds=()=>fs.readdirSync(s.resolve('.builds/jobs')).filter(n=>n.endsWith('.json')).sort();
 const jobsBefore=jobIds();
 const before=await api('receiptStatus',s.root,receiptId);
 assert.equal(before.status,'applicable',JSON.stringify(before));
 const runtime=await app.evaluate(()=>{const main=process.mainModule;return {version:main.require('./package.json').version};});assert.deepEqual(errors,[]);await app.close();app=await electron.launch({...launch,env});page=await app.firstWindow();await page.locator('#global-orchestrator-nav').waitFor();const restored=await page.evaluate(root=>window.desk.invoke('reviewState',root),s.root);assert.equal(restored.runs.length,10);assert.equal(restored.acceptances.length,1);
 const after=await api('receiptStatus',s.root,receiptId);
 assert.equal(after.status,'applicable',JSON.stringify(after));
 assert.equal((await api('tools',s.root)).jobs.filter(j=>j.receiptId===receiptId).length,1);
 const jobsAfter=jobIds();
 assert.ok(jobsBefore.length&&jobsBefore.some(n=>JSON.parse(fs.readFileSync(s.resolve('.builds/jobs/'+n))).receiptId===receiptId));
 assert.deepEqual(jobsAfter,jobsBefore);
 console.log('RESTART_RECEIPT_OK',JSON.stringify({version:runtime.version,receiptId,before:before.status,after:after.status,jobsBefore,jobsAfter}));
 console.log('REVIEWS_FIVE_ROLES_FIX_RECHECK_VISUAL_ACCEPT_HISTORY_RESTART_OK',JSON.stringify({version:runtime.version,runs:10,findings:state.findings.length,profile}));
}finally{await app.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
