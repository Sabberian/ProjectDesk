const {_electron:electron}=require('playwright-core'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {Store,atomic}=require('../lib/store.cjs'),{GlobalLibrary}=require('../lib/global-library.cjs');
const base=fs.mkdtempSync(path.resolve(__dirname,'../.work/operation-ui-')),profile=path.join(base,'profile'),s=new Store(path.join(base,'project'));s.create('Метрики операций');
const global=new GlobalLibrary(path.join(profile,'global')),cfg=global.config();cfg.importResult={};global.save(cfg);atomic(path.join(profile,'settings.json'),{projects:[s.project()],backupEnabled:false,limitEnabled:false,codexPath:path.join(base,'missing.exe')});
const at=n=>new Date(Date.UTC(2026,0,1)+n*1000).toISOString(),id=randomUUID();
atomic(path.join(profile,'updates/jobs',id+'.json'),{format:'project-desk-update-job',dataHome:profile,id,mode:'update',state:'installed',fromVersion:'3.0.15',toVersion:'3.0.16',createdAt:at(12),preparedAt:at(15),completedAt:at(30),projects:[],applyAttempts:[{id:'a',verificationStartedAt:at(20),verificationFinishedAt:at(22),installerStartedAt:at(24),installerFinishedAt:at(28)}]});
const env={...process.env,PROJECT_DESK_TEST_IN_PROCESS:'1',PROJECT_DESK_TEST_HIDE_WINDOW:'1',PROJECT_DESK_USER_DATA:profile};delete env.ELECTRON_RUN_AS_NODE;
(async()=>{const app=await electron.launch({args:[path.resolve(__dirname,'..')],env});try{
 const page=await app.firstWindow();page.setDefaultTimeout(20000);const errors=[];page.on('pageerror',e=>errors.push(e.message));await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows().forEach(w=>w.showInactive()));
 await page.locator('#global-orchestrator-nav').waitFor();await page.locator('.nav[data-nav=settings]').click();
 const wall=page.locator('[data-update-timing="wallMs"]');await wall.waitFor({state:'attached'});assert.equal(await wall.textContent(),'18.0 с');assert.equal(await page.locator('[data-update-timing="activeMs"]').textContent(),'9.0 с');
 await page.locator('[data-ui-detail="release-timing"] > summary').click();await page.locator('#update-panel').screenshot({path:path.join(base,'timing.png')});assert.deepEqual(errors,[]);console.log('OPERATION_METRICS_UI_OK',base);
 }finally{await app.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
