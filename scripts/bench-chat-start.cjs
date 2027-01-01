'use strict';
// A separate Electron profile. No user chats, credentials, worker jobs or saved games.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {Store,atomic}=require('../lib/store.cjs');
const {_electron}=require('playwright-core');
const root=path.resolve(__dirname,'..');
const base=fs.mkdtempSync(path.join(root,'.work/chat-bench-'));
const installed=process.argv[2];assert.ok(installed&&path.isAbsolute(installed));
async function run(label,exe){
 const profile=path.join(base,label);
 const s=new Store(path.join(profile,'coordinator'));s.create('Summary');
 const {GlobalLibrary}=require('../lib/global-library.cjs');
 const g=new GlobalLibrary(path.join(profile,'global')),cfg=g.config();cfg.importResult={skills:0};g.save(cfg);
 const control=path.join(profile,'control.json');atomic(control,{});
 const projects=Array.from({length:9},(_,i)=>{const project=new Store(path.join(profile,'project-'+i));project.create('Project '+i);return project.project()});
 atomic(path.join(profile,'settings.json'),{projects,backupEnabled:false,limitEnabled:false});
 const messages=Array.from({length:2500},(_,i)=>({id:String(i),role:i%2?'user':'assistant',text:'Message '+i,createdAt:new Date(100000+i*1000).toISOString()}));
 atomic(s.resolve('chats/messages.json'),messages);
 for(let i=0;i<1243;i++)fs.writeFileSync(s.resolve('checkpoints/test-'+i+'.json'),JSON.stringify({id:String(i),summary:'test',nextStep:'Continue'}));
 s.migrateDatabase();
 const env={...process.env,PROJECT_DESK_USER_DATA:profile,PROJECT_DESK_TEST_MODE:'1',PROJECT_DESK_TEST_FIXTURE:path.join(__dirname,'fixtures/service-server.cjs'),DESK_SERVICE_CONTROL:control,DESK_SERVICE_LOG:path.join(profile,'turns.jsonl')};
 delete env.ELECTRON_RUN_AS_NODE;delete env.PROJECT_DESK_TEST_IN_PROCESS;
 let app,api,closing,servicePid;
 try{
  for(const mode of ['cold','warm']){
   const now=performance.now(),ms=()=>Math.round(performance.now()-now);
   app=await _electron.launch({...exe?{executablePath:exe,args:[]}:{executablePath:require('electron'),args:[root]},env});
   const page=await app.firstWindow(),windowMs=ms();
   api=(name,...args)=>page.evaluate(({name,args})=>window.desk.invoke(name,...args),{name,args});
   const service=await api('serviceStatus'),serviceMs=ms();
   await page.locator('#chat-input').waitFor({timeout:30000});
   assert.ok(await page.locator('#chat-input').isEditable());const inputMs=ms();
   const start=ms(),view=await api('snapshot',s.root,'chat'),snapshotMs=ms()-start;
   assert.equal(view.chatHistory.total,messages.length);assert.equal(view.chat.at(-1).id,'2499');
   const portfolio=await api('portfolioState');assert.equal(portfolio.projects.length,9);assert.equal(portfolio.requests.length,0);
   console.log(JSON.stringify({label,mode,pid:service.pid,windowMs,serviceMs,inputMs,snapshotMs,total:ms(),messages:view.chatHistory.total,projects:portfolio.projects.length}));
   if(mode==='cold'){servicePid=service.pid;closing=app.close();app=null;await new Promise(r=>setTimeout(r,900));}else assert.equal(service.pid,servicePid);
  }
 }finally{
  if(app){try{await api('serviceShutdown')}finally{await app.close();await closing}}
 }
}
(async()=>{await run('before',installed);await run('after',process.argv[3]);})().catch(e=>{console.error(e);process.exitCode=1;});
