const fs=require('node:fs'),path=require('node:path'),net=require('node:net');
const assert=require('node:assert/strict'),{createHash,randomUUID}=require('node:crypto');
const {spawn,execFileSync}=require('node:child_process'),{chromium}=require('playwright-core');
const {Store,atomic,json}=require('../lib/store.cjs');
const {GlobalLibrary}=require('../lib/global-library.cjs');
const {ServiceClient}=require('../lib/service-rpc.cjs');
const root=path.resolve(__dirname,'..'),base=path.join(root,'.work','update-e2e-'+randomUUID().slice(0,8));
const home=path.join(base,'profile'),install=path.join(base,'app'),exe=path.join(install,'ProjectDeskUpdateQA.exe');
const baseVersion=require('../package.json').version,nextVersion=baseVersion.replace(/\d+$/,last=>String(Number(last)+1));
const source=path.join(root,'dist','v'+baseVersion,'ProjectDesk-win32-x64');
const s=new Store(path.join(base,'project')),project=s.create('Проект обновления QA');
s.saveTask({title:'Сохранено до обновления'});
atomic(path.join(home,'settings.json'),{projects:[project],limitEnabled:false,backupEnabled:false,codexPath:path.join(base,'no-codex.exe')});
const library=new GlobalLibrary(path.join(home,'global')),cfg=library.config();cfg.importResult={skills:0};library.save(cfg);
const jobsDir=path.join(home,'updates/jobs');
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const nsisEscape=s=>s.replaceAll('$','$$').replaceAll('"','$\\"');
const installers=['update','rollback'];
const applicationOnly=process.argv.includes('--application'),fullCheckpoint=process.argv.includes('--full');
const local=process.argv.includes('--local')||applicationOnly,localInput=path.join(base,'local-input'),localManifest=path.join(localInput,'update.json');
function findCompiler(){
 const dir=path.join(process.env.LOCALAPPDATA,'electron-builder/Cache/nsis-3.0.4.1');
 return process.env.DESK_MAKENSIS||fs.readdirSync(dir).map(name=>path.join(dir,name,'makensis.exe')).find(file=>fs.existsSync(file));
}
function reservePort(){return new Promise((resolve,reject)=>{const server=net.createServer();server.once('error',reject);server.listen(0,'127.0.0.1',()=>{const port=server.address().port;server.close(()=>resolve(port));});});}
function makeImages(ports){
 if(!fs.existsSync(source))throw Error('Run npm run pack first');
 const compiler=findCompiler();
 if(!compiler)throw Error('Set DESK_MAKENSIS to the Windows NSIS compiler');
 fs.cpSync(source,install,{recursive:true,errorOnExist:true,force:false});
 fs.renameSync(path.join(install,'ProjectDesk.exe'),exe);
 const appDir=path.join(install,'resources/app');
 // CDP is enabled only in these disposable installer images. This lets the
 // same test drive the window reopened by the helper without relaunching it.
 const main=path.join(appDir,'main.cjs');
 fs.writeFileSync(path.join(appDir,'qa-port.txt'),String(ports.initial));
 fs.writeFileSync(main,"if(!process.argv.includes('--service'))require('electron').app.commandLine.appendSwitch('remote-debugging-port',require('node:fs').readFileSync(require('node:path').join(__dirname,'qa-port.txt'),'utf8'));\n"+fs.readFileSync(main,'utf8'));
 if(local){const desktop=path.join(appDir,'desktop.cjs');fs.writeFileSync(desktop,"require('electron').dialog.showOpenDialog=async()=>({canceled:false,filePaths:["+JSON.stringify(localManifest)+"]});\n"+fs.readFileSync(desktop,'utf8'));}
 const qaDesktop=path.join(appDir,'desktop.cjs');
 fs.writeFileSync(qaDesktop,"require('electron').app.on('browser-window-created',(_,window)=>window.once('ready-to-show',()=>window.showInactive()));\n"+fs.readFileSync(qaDesktop,'utf8').replace('win=new BrowserWindow({','win=new BrowserWindow({show:false,'));
 const pkg=JSON.parse(fs.readFileSync(path.join(appDir,'package.json')));
 const localEntries={};
 for(const version of [baseVersion,nextVersion]){
  const folder=local?localInput:path.join(home,'updates/installers',version);
  fs.mkdirSync(folder,{recursive:true});
  const file=path.join(folder,'ProjectDesk-Setup-'+version+'.exe'),input=path.join(base,version+'.nsi');
  const metadata=path.join(base,version+'.json');fs.writeFileSync(metadata,JSON.stringify({...pkg,version}));
  const portConfig=path.join(base,version+'.port');fs.writeFileSync(portConfig,String(version===baseVersion?ports.rollback:ports.update));
  const script=[
   'Unicode true','Name "Project Desk updater QA"','RequestExecutionLevel user','SilentInstall silent','SetCompressor zlib',
   'OutFile "'+nsisEscape(file)+'"','Section',
   'SetOverwrite on','ClearErrors',
   'SetOutPath "'+nsisEscape(install)+'"',
   'File /r "'+nsisEscape(install)+'\\*"',
   'SetOutPath "'+nsisEscape(appDir)+'"',
   'File /oname=package.json "'+nsisEscape(metadata)+'"',
   'File /oname=qa-port.txt "'+nsisEscape(portConfig)+'"',
   'IfErrors 0 +2','SetErrorLevel 1','SectionEnd'
  ].join('\r\n');
  fs.writeFileSync(input,script);
  execFileSync(compiler,['/V2',input],{windowsHide:true,stdio:'pipe'});
  const bytes=fs.readFileSync(file);
  const entry={version,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
  if(local)localEntries[version]={file:path.basename(file),size:entry.size,sha256:entry.sha256};else atomic(path.join(folder,'verified.json'),entry);
 }
 if(local)atomic(localManifest,{format:'project-desk-local-update',schema:1,version:nextVersion,fromVersion:baseVersion,sourceRevision:'0'.repeat(40),nativeResources:{schema:1,targetBytes:require('../lib/native-update-resources.cjs').distributionBytes(install)+65536,rollbackBytes:require('../lib/native-update-resources.cjs').distributionBytes(install)+65536},...(applicationOnly||fullCheckpoint?{dataCompatibility:require('../lib/update-compatibility.cjs').CURRENT}:{}),installer:localEntries[nextVersion],rollback:localEntries[baseVersion]});
}

async function poll(fn,label,timeout=45000){
 const until=Date.now()+timeout;let last;
 while(Date.now()<until){try{const value=await fn();if(value)return value;}catch(error){last=error;}await sleep(150);}
 throw Error(label+(last?': '+last.message:''));
}
async function connectUI(port,version){
 return poll(async()=>{
  const discovery=await fetch('http://127.0.0.1:'+port+'/json/version',{signal:AbortSignal.timeout(1200)});
  if(!discovery.ok)return;
  const browser=await chromium.connectOverCDP((await discovery.json()).webSocketDebuggerUrl,{timeout:3000});
  const page=browser.contexts()[0]?.pages().find(p=>p.url().endsWith('/ui/index.html'));
  if(!page){await browser.close();return;}
  const boot=await page.evaluate(()=>window.desk.invoke('bootstrap')).catch(()=>null);
  if(boot?.appVersion===version)return {browser,page,boot};
  await browser.close();
 },'Project Desk did not reopen version '+version);
}
function getJobs(){return fs.existsSync(jobsDir)?fs.readdirSync(jobsDir).filter(f=>/^[a-f0-9-]{36}\.json$/.test(f)).map(f=>json(path.join(jobsDir,f))):[];}
function jobLog(job){const file=path.join(jobsDir,job.id+'.json.helper.log');return fs.existsSync(file)?fs.readFileSync(file,'utf8'):'';}
async function waitCompleted(mode){
 let job;
 try{
  await poll(()=>{job=getJobs().find(j=>j.mode===mode);if(job?.state==='failed')throw Error(job.error);return job?.state==='installed';},mode+' did not finish',65000);
 }catch(error){throw Error(error.message+'\n'+(job?jobLog(job):''));}
 assert.equal(json(path.join(jobsDir,job.id+'.json.ready')).pid,job.helperPid);
 assert.match(jobLog(job),/Installer finished; starting Project Desk/);
 const metrics=require('../lib/operation-metrics.cjs').snapshot({update:job});
 assert.ok(job.preparedAt&&job.completedAt,'Native helper must retain phase timestamps');
 const attempt=job.applyAttempts.at(-1);assert.ok(attempt.installerStartedAt&&attempt.installerFinishedAt,'Installer timestamps must be captured by helper');
 assert.equal(metrics.invalid.length,0);assert.ok(metrics.stages.install.activeMs>0);
 const replay=require('../lib/release-metrics.cjs').summarize(JSON.parse(JSON.stringify(metrics.input)));
 for(const field of ['wallMs','activeMs','waitOnlyMs','unknownMs','inputIdentity'])assert.equal(replay[field],metrics[field]);
 atomic(path.join(base,mode+'-automatic-metrics.json'),metrics);
 return job;
}
async function installViaUI(page,version){
 const label='Установить '+version;
 await page.getByRole('button',{name:label,exact:true}).waitFor();
 page.once('dialog',dialog=>dialog.accept());
 await page.getByRole('button',{name:label,exact:true}).click();
}
async function settings(page){
 await page.locator('.nav[data-nav=settings]').click();
 await page.getByRole('heading',{name:'Обновления Project Desk'}).waitFor();
}
function closeFixtureWindows(){
 const escaped=exe.replaceAll("'","''");
 const body="$exe='"+escaped+"'; Get-Process ProjectDeskUpdateQA -ErrorAction SilentlyContinue | Where-Object {$_.Path -eq $exe -and $_.MainWindowTitle} | ForEach-Object {$_.CloseMainWindow() | Out-Null}; exit 0";
 execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(body,'utf16le').toString('base64')],{windowsHide:true,stdio:'ignore'});
}
(async()=>{
 const ports={initial:await reservePort(),update:await reservePort(),rollback:await reservePort()};makeImages(ports);
 const env={...process.env,PROJECT_DESK_USER_DATA:home,PSModulePath:path.join(base,'incompatible-powershell-modules')};
 for(const name of ['ELECTRON_RUN_AS_NODE','NODE_OPTIONS','PROJECT_DESK_TEST_IN_PROCESS','PROJECT_DESK_TEST_MODE','PROJECT_DESK_TEST_FIXTURE'])delete env[name];
 const initial=spawn(exe,[],{cwd:install,detached:true,stdio:'ignore',env});initial.unref();
 let connection;
 try{
  connection=await connectUI(ports.initial,baseVersion);
  assert.equal(connection.boot.settings.projects[0].root,project.root);
  await settings(connection.page);
  const timings={},preparationStarted=Date.now();
  if(local){await connection.page.locator('#updates-import-local').click();await connection.page.locator('#updates-prepare-local').waitFor();if(fullCheckpoint)await connection.page.locator('#updates-full-checkpoint').check();await connection.page.locator('#update-panel').screenshot({path:path.join(base,'local-update.png')});await connection.page.locator('#updates-prepare-local').click();}
  else await connection.page.evaluate(version=>window.desk.invoke('updatePrepare',version),nextVersion);
  await connection.page.getByRole('button',{name:'Установить '+nextVersion,exact:true}).waitFor();
  timings.prepareMs=Date.now()-preparationStarted;
  await connection.page.locator('#update-panel').screenshot({path:path.join(base,'prepared-update.png')});
  const installationStarted=Date.now();
  await installViaUI(connection.page,nextVersion);
  await waitCompleted(installers[0]);
  timings.installMs=Date.now()-installationStarted;
  console.log("Update installed and service ready");
  await connection.browser.close().catch(()=>{});
  connection=await connectUI(ports.update,nextVersion);
  assert.ok(initial.exitCode!==null||initial.signalCode!==null);
  const invoke=(name,...args)=>connection.page.evaluate(({name,args})=>window.desk.invoke(name,...args),{name,args});
  assert.equal((await invoke('snapshot',project.root)).tasks[0].title,'Сохранено до обновления');
  await invoke('taskSave',project.root,{title:'Создано после обновления'});
  const lateSkill=await invoke('globalCreate','Late update fixture','Profile content added after update');
  await settings(connection.page);
  const rollbackStarted=Date.now();
  await connection.page.getByRole('button',{name:'Подготовить откат до '+baseVersion,exact:true}).click();
  await connection.page.getByRole('button',{name:'Установить '+baseVersion,exact:true}).waitFor();
  timings.rollbackPrepareMs=Date.now()-rollbackStarted;
  await connection.page.locator('#update-panel').screenshot({path:path.join(base,'prepared-rollback.png')});
  const rollbackInstallStarted=Date.now();
  await installViaUI(connection.page,baseVersion);
  const rollbackJob=await waitCompleted(installers[1]);
  timings.rollbackInstallMs=Date.now()-rollbackInstallStarted;
  console.log("Rollback installed and service ready");
  await connection.browser.close().catch(()=>{});
  connection=await connectUI(ports.rollback,baseVersion);
  const restored=connection.boot.settings.projects[0].root;
  if(applicationOnly){
   assert.equal((await invoke('globalRead',lateSkill)).text,'Profile content added after update');
   assert.equal(restored,project.root);assert.deepEqual((await invoke('snapshot',restored)).tasks.map(t=>t.title).sort(),['Сохранено до обновления','Создано после обновления'].sort());
   const jobs=fs.readdirSync(jobsDir).filter(n=>/^[a-f0-9-]{36}\.json$/.test(n)).map(n=>json(path.join(jobsDir,n)));assert.ok(jobs.every(j=>j.dataMode==='application'&&j.projects.length===0&&!j.profileReplacement));
  }else{await assert.rejects(invoke('globalRead',lateSkill));assert.equal(fs.readFileSync(path.join(rollbackJob.profileReplacement.preserve,'global/skills',lateSkill,'SKILL.md'),'utf8'),'Profile content added after update');assert.notEqual(restored,project.root);assert.deepEqual((await invoke('snapshot',restored)).tasks.map(t=>t.title),['Сохранено до обновления']);}
  assert.ok(s.list('tasks').some(t=>t.title==='Создано после обновления'));
  atomic(path.join(base,'result.json'),{scope:'isolated native fixture',baseVersion,nextVersion,dataMode:applicationOnly?'application':'full',forcedFull:fullCheckpoint,timings,lateTaskPreserved:true,rollbackRootUnchanged:restored===project.root,completedAt:new Date().toISOString()});
  console.log(applicationOnly?'UI_APPLICATION_UPDATE_AND_ROLLBACK_OK':local?'UI_LOCAL_UPDATE_AND_ROLLBACK_OK':'UI_UPDATE_AND_ROLLBACK_WITHOUT_RELAUNCH_OK',baseVersion,nextVersion,base);
 }finally{
  await connection?.browser.close().catch(()=>{});
  closeFixtureWindows();
  await sleep(750);
  const client=new ServiceClient(home);try{await client.connect(1500);await client.call('serviceShutdown');}catch{}finally{client.close();}
 }
})().catch(error=>{console.error(error);process.exitCode=1;});
