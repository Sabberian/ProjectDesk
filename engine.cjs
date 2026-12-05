const {app,BrowserWindow,ipcMain,dialog:nativeDialog,shell,protocol,net,Menu,Tray,powerMonitor,Notification}=require('electron');
const path=require('node:path');
const fs=require('node:fs');
const {pathToFileURL}=require('node:url');
const {Store,atomic,json,id}=require('./lib/store.cjs');
const database=require('./lib/sqlite-store.cjs');database.pool(true);
const {Codex}=require('./lib/codex.cjs');
const {GlobalLibrary}=require('./lib/global-library.cjs');let globals;
const quota=require('./lib/quota.cjs');
const networkErrors=require('./lib/network-errors.cjs');
const chatRecovery=require('./lib/chat-recovery.cjs');
const http=require('node:http');
const {randomBytes}=require('node:crypto');
const {cleanConfig,cleanConnection,cleanRecipe,fingerprint,connectionConfig,testConnection}=require('./lib/tools-config.cjs');
const {Builds}=require('./lib/builds.cjs');
const {UnityLauncher}=require('./lib/unity-launcher.cjs');const unityLauncher=new UnityLauncher();
const {BackupService}=require('./lib/backup-service.cjs');
const {SearchService}=require('./lib/search-service.cjs');
const searches=new SearchService((root,query,progress)=>send('search',{root,query,progress}));
const {isWithin}=require('./lib/backups.cjs');
const {Diagnostics,classify,categories}=require('./lib/diagnostics.cjs');
const {completedRuntime,ownsConnection}=require('./lib/agent-state.cjs');
let diagnostics,settingsNotice=null;const settingsStorage=require('./lib/settings.cjs');
function record(event,root,error,category){let projectId;try{projectId=root?store(root).project().id:undefined;}catch{}diagnostics?.record(event,{projectId,error,category});}
protocol.registerSchemesAsPrivileged([{scheme:'projectfile',privileges:{standard:true,secure:true,supportFetchAPI:true,stream:true}}]);
const inProcess=process.env.PROJECT_DESK_TEST_IN_PROCESS==='1';
const dataHome=process.env.PROJECT_DESK_USER_DATA||app.getPath('userData');
const handlers=new Map();let broker,tray;
const dialog=inProcess?nativeDialog:{showOpenDialog:(_win,options)=>broker.requestUI('openDialog',options),showSaveDialog:(_win,options)=>broker.requestUI('saveDialog',options),showErrorBox:()=>{}};
let nativeHealthConfigs={};
let win,settingsFile,settings,account=null,limits=null,connectionError=null,limitsUpdatedAt=null;
fs.mkdirSync(inProcess?dataHome:path.join(dataHome,'service-lock'),{recursive:true});app.setPath('userData',inProcess?dataHome:path.join(dataHome,'service-lock'));
if(!app.requestSingleInstanceLock()){app.quit();return;}
app.on('second-instance',()=>{if(win){if(win.isMinimized())win.restore();win.focus();}});
const agents=new Map(); let probeClient;
const {Orchestrator,sessionInfo,sessionKey}=require('./lib/orchestrator.cjs');
let orchestration,resourceMonitor,pipeline,coordinatorRoot,codexArchive,reviews,workspaces,recovery,results,connectionHealth,maintenance,updater,dailyDesk,codebases;
let updateFrozen=false;
const coordinatorLinks=new Set(),closingProjects=new Set();
function isCoordinator(root){return root===coordinatorRoot;}
function assertProjectOpen(root){if(closingProjects.has(sessionInfo(root).root)||settings.projects.find(p=>p.root===sessionInfo(root).root)?.closedAt)throw Error('Проект закрыт. Сначала верните его из архива');}
const specKit=new (require('./lib/spec-kit.cjs').SpecKit)();
const coordinatorInstructions=' Ты ОБЩИЙ оркестратор всех проектов. Главный пользовательский диалог находится здесь. Сначала portfolio_state. Передавай поручения проектным супервизорам через portfolio_message; не выполняй разработку и не создавай исполнителей сам. Не перезапускай старую работу без поручения пользователя. Сохраняй приоритеты и координируй несколько проектов. Для согласованных пользователем приоритетов и общего лимита исполнителей используй portfolio_schedule; это не возобновляет остановленные задачи. Проектные супервизоры отвечают за выбранный процесс разработки, план, реализацию, ревью и исполнителей. Их отчёты и прямые уточнения пользователя автоматически возвращаются сюда. Для изучения проектного контекста и переписки используй portfolio_history. Решения пользователя из всех проектов видны в единой панели; не дублируй уже открытые вопросы. Для закрытия проекта по явному запросу пользователя используй portfolio_close: это остановка и архивирование, файлы сохраняются. portfolio_reopen возвращает закрытый проект. Чаты Codex доступны через codex_history. Не интерпретируй импортированные чаты как новые поручения. При необходимости уточнения вызывай decision_request.';
const supervisorDispatch=new Set();
const parseChatQuestion=require('./ui/question-choice.js');
function projectBusy(root){return codebases?.blocked(root)||[...agents].some(([key,a])=>sessionInfo(key).root===root&&(a.busy||a.starting)) || [...chatPreparing].some(key=>sessionInfo(key).root===root);}
const chatPreparing=new Set();
const consent=require('./lib/agent-consent.cjs');
const permissions=require('./lib/permissions.cjs');
function assetGateInstructions(){const gate=settings.assetGatePath||process.env.PROJECT_DESK_ASSET_GATE;return gate?' Настроенный serial gate: python '+JSON.stringify(gate)+' -- PROGRAM ARGS. Не используй вложенный lock для runners, уже удерживающих общий ресурс.':' Для тяжёлых локальных операций используй game_asset_pipeline MCP с общей блокировкой. Для CLI необходимо настроить PROJECT_DESK_ASSET_GATE; без настроенного gate не запускай тяжёлую работу самостоятельно.';}
function accessMode(root){return permissions.mode(settings.agentAccess?.[sessionInfo(root).root]||'protected');}
const {selection:modelSelection,resolveModel,workerRoles}=require('./lib/models.cjs');let modelCatalog=null,modelsPending=null;
async function loadModels(force=false){if(modelCatalog&&!force)return modelCatalog;if(modelsPending)return modelsPending;modelsPending=(async()=>{const c=deskClient();try{await c.connect();const all=[];let cursor;do{const r=await c.call('model/list',{limit:100,includeHidden:false,...(cursor?{cursor}:{})},15000);all.push(...r.data.filter(m=>!m.hidden));cursor=r.nextCursor;}while(cursor);modelCatalog=all;return all;}finally{c.close();}})();try{return await modelsPending;}finally{modelsPending=null;}}

let builds,backups,bridge,bridgePort;const bridgeToken=randomBytes(32).toString('hex');
function send(event,data){if(data?.root&&sessionInfo(data.root).workerId){event='orchestration';data={root:sessionInfo(data.root).root};}broker?.broadcast(event,data);if(win&&!win.isDestroyed())win.webContents.send(event,data);}

function workerStore(root,workerId) {
  const s=new Store(root),resolve=s.resolve.bind(s);
  s.sessionKey=sessionKey(root,workerId);
  s.resolve=function(relative='.') {
    return resolve(relative==='chats'||relative.startsWith('chats/')?'.orchestrator/workers/'+workerId+'/'+relative:relative);
  };
  return workspaces?require('./lib/workspaces.cjs').mapStore(s,workspaces.info(root,orchestration.job(root,workerId))):s;
}
function store(key){
  const {root,workerId}=sessionInfo(key);
  if(!isCoordinator(root)&&!settings.projects.some(p=>p.root===root))throw Error('Проект не открыт в приложении');
  if(workerId)orchestration.job(root,workerId);
  const s=workerId?workerStore(root,workerId):new Store(root);
  s.project();return s;
}
function saveSettings(){settingsStorage.save(settingsFile,settings);}
function toolsConfig(root){return cleanConfig(json(store(root).resolve('.tools/config.json'),{connections:[],recipes:[]}));}
function trusted(root,kind,item){return settings.toolTrust?.[sessionInfo(root).root]?.[`${kind}:${item.id}`]===fingerprint(item);}
function activeConnections(root){return Object.fromEntries(toolsConfig(root).connections.map(c=>['desk_'+c.id,c.enabled&&trusted(root,'connection',c)?connectionConfig(c,process.execPath,sessionInfo(root).root):{enabled:false}]));}
function documentaryWorker(key){const info=sessionInfo(key);return !!info.workerId&&require('./lib/task-authority.cjs').documentary(store(info.root).task(orchestration.job(info.root,info.workerId).taskId));}
function assertTaskApproved(root,task){if(task.workId&&pipeline.work(root,task.workId).status==='superseded')throw Error('Направление заменено и находится в истории');if(task.workId&&pipeline.state(root).decisions.some(d=>d.workId===task.workId&&d.answerDelivery?.status==='unknown'))throw Error('Сначала сверьте доставку сохранённого ответа по направлению');if(!require('./lib/task-authority.cjs').documentary(task)&&task.workId)pipeline.assertApproved(root,task.workId);}
function toolsSignature(root){const projectRoot=sessionInfo(root).root;return 'roles-v4:'+fingerprint({documentary:documentaryWorker(root)})+fingerprint(activeConnections(root))+(globals?.signature()||'')+accessMode(root)+fingerprint({workflow:settings.workflowModes?.[projectRoot]||'strict',context:settings.sharedContextLinks?.[projectRoot]||null});}
function resetGlobalAgents(){if([...agents.values()].some(a=>a.busy||a.starting)||chatPreparing.size)throw Error('Сначала остановите агентов перед изменением общих скиллов и MCP');for(const root of [...agents.keys()])resetAgent(root);}
async function refreshHealthConfigs(){const client=deskClient();try{await client.connect();nativeHealthConfigs=(await client.call('config/read',{},15000)).config?.mcp_servers||{};}finally{client.close();}}
async function importGlobals(){resetGlobalAgents();const c=new Codex(binary());try{await c.connect();const skills=await c.call('skills/list',{cwds:[dataHome],forceReload:true});const nativeConfig=(await c.call('config/read',{})).config;
    const native=nativeConfig?.mcp_servers||{};resetGlobalAgents();const result=globals.import((skills.data||[]).flatMap(d=>d.skills||[]),native);const config=globals.config();config.importResult={...result,completedAt:new Date().toISOString()};globals.save(config);return result;}finally{c.close();}}
function resetAgent(root){const a=agents.get(root);if(!a)return;if(a.busy||a.starting)throw Error('Сначала остановите агента, затем измените инструменты');a.resetting=true;clearInterval(a.flushTimer);agents.delete(root);a.client.close();}
function toolsState(root){const config=toolsConfig(root);return {...config,connections:config.connections.map(c=>({...c,active:c.enabled&&trusted(root,'connection',c)})),recipes:config.recipes.map(r=>({...r,active:trusted(root,'recipe',r)})),jobs:builds.list(store(root))};}
function saveTool(root,kind,raw){
  backups?.assertWritable(root);
  if(projectBusy(root))throw Error('Сначала остановите агентов проекта');
  resetAgent(root);const config=toolsConfig(root),item=kind==='connection'?cleanConnection(raw):cleanRecipe(raw),group=kind==='connection'?'connections':'recipes',index=config[group].findIndex(x=>x.id===item.id);
  if(index>=0)config[group][index]=item;else config[group].push(item);
  atomic(store(root).resolve('.tools/config.json'),config);settings.toolTrust??={};settings.toolTrust[root]??={};settings.toolTrust[root][`${kind}:${item.id}`]=fingerprint(item);saveSettings();return toolsState(root);
}
function reviewExecutionStore(root,workId){const goal=workspaces.goal(root,workId);return goal&&!goal.archivedAt?require('./lib/workspaces.cjs').mapStore(store(root),{path:goal.path,paths:['.']}):store(root);}
function reviewReceiptStore(root,workId,receipt,recipe){
 const host=store(root),goal=workspaces.goal(root,workId);
 const job=require('./lib/store.cjs').json(host.resolve('.builds/jobs/'+receipt.jobId+'.json'));
 if(job?.workId&&job.workId!==workId)throw Error('Проверка относится к другому направлению');
 if(!goal||goal.archivedAt)return host;
 if(job?.workId===null){
  if(goal.paths.some(p=>require('./lib/task-plan.cjs').pathsOverlap(p,recipe.source)))throw Error('Для изменяемых исходников требуется проверка в рабочей копии направления');
  const scope=new Set(reviews.scope(root,reviews.plan(root,workId)));
  const includes=file=>{while(!scope.has(file)){const end=file.lastIndexOf('/');if(end<0)return scope.has('.');file=file.slice(0,end);}return true;};
  const sources=receipt.inputClosure?.source;
  if(!sources?.length||!sources.every(row=>includes(recipe.source+'/'+row.path)))throw Error('Исходные файлы проверки должны входить в область ревью');
  return host;
 }
 return reviewExecutionStore(root,workId);
}

function startBuild(root,recipeId,agent=false,workerId=null){if(codebases?.blocked(root))throw Error('Дождитесь операции с общей кодовой базой');backups?.assertWritable(root);const recipe=toolsConfig(root).recipes.find(r=>r.id===recipeId);if(!recipe||!trusted(root,'recipe',recipe))throw Error('Рецепт не активирован на этом компьютере');if(agent&&!recipe.agentAllowed)throw Error('Для этого рецепта не разрешён запуск агентом');const info=workerId?workspaces.info(root,orchestration.job(root,workerId)):null;const selected=info?require('./lib/workspaces.cjs').mapStore(store(root),{path:info.path,paths:['.']}):store(root);const result=builds.start(selected,recipe,{workId:workerId?orchestration.job(root,workerId).workId:null});builds.active.get(selected.root).ownerSession=workerId?sessionKey(root,workerId):root;return result;}
async function startBridge(){
  bridge=http.createServer(async(req,res)=>{try{if(req.method!=='POST'||req.url!=='/build'||req.headers.authorization!=='Bearer '+bridgeToken){res.writeHead(403);res.end();return;}const data=await require('./lib/bridge-body.cjs').readRequest(req),s=store(data.root);let result;if(documentaryWorker(data.session||s.root))require('./lib/task-authority.cjs').assertBridge(data.action);
    if(data.action==='nativeAdmissionPing'){const info=sessionInfo(data.session||'');if(info.root!==s.root||!info.workerId||!orchestration.job(s.root,info.workerId).reviewId)throw Error('Недопустимый relay проверки');result={schema:1,ready:true,session:data.session};}
    else if(data.action==='demoStatus'){
      const info=sessionInfo(data.session||''), owner=agents.get(data.session);
      if(info.root!==s.root||!info.workerId||!owner?.demoStatusToken||req.headers['x-project-desk-demo']!==owner.demoStatusToken||
         !require('./lib/demo-status.cjs').granted(dataHome,s)||assertWorkerPlan(s.root,info.workerId).reviewId)throw Error('Нет допуска к статусу demo');
      result=await require('./lib/demo-status.cjs').readStatus();
    }
    else if(data.action==='list')result=toolsState(s.root).recipes.filter(r=>r.active&&r.agentAllowed).map(r=>({id:r.id,name:r.name,source:r.source,output:r.output}));
    else if(data.action==='run'){if(sessionInfo(data.session||s.root).workerId&&!assertWorkerPlan(s.root,sessionInfo(data.session).workerId).plan.exclusive.includes('asset-pipeline'))throw Error('Сборка требует ресурса asset-pipeline');result=await startBuild(s.root,data.recipeId,true,sessionInfo(data.session||s.root).workerId).done;}
    else if(data.action==='reviews')result=reviewAction(s,data);
    else if(data.action==='workspace')result=workspaceAction(s,data);
    else if(data.action==='portfolio')result=await portfolioAction(data);
    else if(['pipelineState','workCreate','workUpdate','specInit','specRead','specWrite','decisionRequest','teamHistory'].includes(data.action))result=pipelineAction(s,data);
    else if(data.action==='sharedContext'){if(sessionInfo(data.session||s.root).root!==s.root)throw Error('Несовпадение проекта');result=require('./lib/shared-context.cjs').read(s.root,settings.sharedContextLinks||{},settings.projects,store);}
    else if(data.action==='codebaseContext'){if(sessionInfo(data.session||s.root).root!==s.root)throw Error('Несовпадение проекта');result=await codebases.context(s.root);}
    else if(data.action==='teamState')result=teamState(s.root);
    else if(data.action==='teamDispatch'){if(isCoordinator(s.root))throw Error('Передайте поручение проектному супервизору через portfolio_message');for(const taskId of data.taskIds||[]){const task=s.task(taskId);assertTaskApproved(s.root,task);}if(sessionInfo(data.session||'').workerId)throw Error('Распределять задачи может оркестратор');backups.assertWritable(s.root);result=orchestration.dispatch(s.root,data.taskIds);}
    else if(data.action==='teamMessage'){assertProjectOpen(s.root);if(sessionInfo(data.session||'').workerId)throw Error('Управлять исполнителями может оркестратор');result=orchestration.reply(s.root,data.workerId,data.text,data.messageId||null);}
    else if(data.action==='teamCancel'){if(sessionInfo(data.session||'').workerId)throw Error('Управлять исполнителями может оркестратор');backups.assertWritable(s.root);result=await orchestration.cancel(s.root,data.workerId,{requestId:data.requestId,reason:data.reason});}
    else if(data.action==='teamPause'){if(sessionInfo(data.session||'').workerId)throw Error('Управлять исполнителями может оркестратор');result=await orchestration.pause(s.root,data.workerId);}
    else if(data.action==='agentMutation'){
      let copySession=null;
      if(data.tool==='artifact_copy'){
        const owner=agents.get(data.session);
        if(!owner?.copyToken||req.headers['x-project-desk-copy']!==owner.copyToken)throw Error('Copy session capability mismatch');
        copySession=data.session;
      }
      result=agentMutation(s,data,copySession);
    }
    else if(data.action==='unityStatus')result=unityLauncher.status(s,data.path);
    else if(data.action==='unityOpen'){if(sessionInfo(data.session||s.root).workerId&&!assertWorkerPlan(s.root,sessionInfo(data.session).workerId).plan.exclusive.includes('asset-pipeline'))throw Error('Unity требует ресурса asset-pipeline');backups.assertWritable(s.root);result=await unityLauncher.open(s,data.options);}
    else throw Error('Неизвестная операция');res.setHeader('Content-Type','application/json');res.end(JSON.stringify({ok:true,value:result}));
  }catch(e){res.statusCode=400;res.setHeader('Content-Type','application/json');res.end(JSON.stringify({ok:false,error:e.message}));}});
  bridge.requestTimeout=0;await new Promise((resolve,reject)=>{bridge.once('error',reject);bridge.listen(0,'127.0.0.1',resolve);});bridgePort=bridge.address().port;
}
const codexProfile=require('./lib/codex-profile.cjs');
function deskClient(args=[],threadId){
  const home=codexProfile.location(dataHome),personal=codexProfile.personalHome();
  return new Codex(binary(),args,{home,prepareHome:()=>{
    if(fs.existsSync(personal))codexProfile.prepare(home,personal);
    else fs.mkdirSync(home,{recursive:true});
    if(threadId)codexProfile.importSession(home,personal,threadId);
  }});
}
function binary(){
  if(settings.codexPath||process.env.PROJECT_DESK_CODEX)return settings.codexPath||process.env.PROJECT_DESK_CODEX;
  const base=path.join(process.env.LOCALAPPDATA||'','OpenAI','Codex','bin');
  try{const candidates=fs.readdirSync(base).map(n=>path.join(base,n,'codex.exe')).filter(p=>fs.existsSync(p)).sort((a,b)=>fs.statSync(b).mtimeMs-fs.statSync(a).mtimeMs);if(candidates[0])return candidates[0];}catch{}
  return 'codex';
}
function runtime(s,value){atomic(s.resolve('chats/runtime.json'),value);}
function message(s,m) {s.appendMessage(m);send('changed',{root:s.sessionKey||s.root});}
function persistFragments(a){return require('./lib/stream-buffer.cjs').persist(a,store(a.root));}
function recoverFragments(s){return require('./lib/stream-buffer.cjs').recover(s);}
function lowQuota(){return quota.low(limits);}
async function refreshAccount(){
  try {if(!probeClient){probeClient=deskClient();probeClient.on('timeout',()=>record('request_timeout'));probeClient.on('protocolError',()=>record('protocol_error',null,null,'protocol'));}await probeClient.connect();const a=await probeClient.call('account/read',{refreshToken:false});account=a.account?{type:a.account.type,plan:a.account.planType}:null;limits=await probeClient.call('account/rateLimits/read');limitsUpdatedAt=Date.now();connectionError=null;record('account_ok');await enforceLimits();}
  catch(e){connectionError=e.message;record('account_failed',null,e);}
  send('account',{account,limits,limitsUpdatedAt,error:connectionError?networkErrors.summary(connectionError):null});return {account,limits,limitsUpdatedAt,error:connectionError?networkErrors.summary(connectionError):null};
}
function updateActivity(a,text){const now=Date.now();if(a.activity?.text===text&&now-a.activity.at<1000)return;a.activity={text,at:now};send('activity',{root:a.root,...a.activity});}
function disconnectAgent(root,a){a.resetting=true;clearInterval(a.flushTimer);if(agents.get(root)===a)agents.delete(root);a.busy=false;a.starting=false;a.client?.closeTree();}
const stopJobs=new Map();
function stop(root,reason='manual'){if(stopJobs.has(root))return stopJobs.get(root);const job=stopAgent(root,reason).finally(()=>{if(stopJobs.get(root)===job)stopJobs.delete(root);});stopJobs.set(root,job);return job;}
async function stopAgent(root,reason='manual') {
  const info=sessionInfo(root);
  if(info.workerId){
    if(orchestration.job(info.root,info.workerId).plan?.exclusive.includes('asset-pipeline'))await builds?.stop(info.root);
  }else if(!orchestration?.running().some(r=>r.root===root))await builds?.stop(root);
  const a=agents.get(root);if(!a||!a.busy&&!a.starting)return;
  const s=store(root);persistFragments(a);recoverFragments(s);s.checkpoint(reason,{threadId:a.threadId,turnId:a.turnId,summary:'Автоматически сохранены задачи и переписка. Подробный следующий шаг — в последней контрольной точке агента, если он успел её записать.'});
  if(a.consent){a.client.respond(a.consent.request.id,consent.answer(a.consent.view,'cancel'));a.consent=null;}a.question=null;a.stopRequested=true;a.stopReason=reason;record(reason==='quota'?'quota_stop':'manual_stop',root,null,reason==='quota'?'quota':'none');
  try{if(a.turnId)await a.client.call('turn/interrupt',{threadId:a.threadId,turnId:a.turnId},10000);else disconnectAgent(root,a);}
  catch(e){disconnectAgent(root,a);throw e;}finally{updateActivity(a,'');runtime(s,{threadId:a.threadId,status:'paused',reason});send('changed',{root});}
}
async function enforceLimits(){if(settings.limitEnabled&&lowQuota()){for(const [root,state]of orchestration?.projects||[]){pipeline?.suspend(root);state.enabled=false;orchestration.save(root);}}if(settings.limitEnabled&&lowQuota())await Promise.allSettled([...agents].filter(([,a])=>a.busy).map(([root])=>stop(root,'quota')));}
function reviewRelayIdentity(a){const E=require('./lib/runner-receipts.cjs');return E.hash({entry:require('./lib/backups.cjs').digest(path.join(__dirname,'mcp.cjs')),node:E.executable(a.reviewRelayConfig.command),codex:E.executable(binary()),toolsSignature:toolsSignature(a.root)});}
async function admitReview(root,a,job){
 const info=sessionInfo(root);let ready=false,toolSchemaHash=null;
 try{const response=await fetch('http://127.0.0.1:'+bridgePort+'/build',{method:'POST',headers:{authorization:'Bearer '+bridgeToken,'content-type':'application/json'},body:JSON.stringify({action:'nativeAdmissionPing',root:info.root,session:root}),signal:AbortSignal.timeout(10000)});if(!response.ok)throw Error('Relay HTTP '+response.status);const result=(await response.json()).value;if(!result?.ready||result.session!==root)throw Error('Relay identity mismatch');const probe=await require('./lib/connection-health.cjs').probe(a.reviewRelayConfig);ready=probe.status==='server_ready'&&probe.tools.some(t=>t.name==='review_submit')&&probe.tools.some(t=>t.name==='project_context');toolSchemaHash=probe.toolSchemaHash||null;}catch(error){record('review-relay',info.root,error);}
 const hash=require('./lib/runner-receipts.cjs').hash,identity=hash({executor:reviewRelayIdentity(a),toolSchemaHash}),expectedIdentity=hash({executor:a.reviewRelayExpected,toolSchemaHash}),accepted=reviews.admit(info.root,job.id,{identity,expectedIdentity,ready:ready&&!!toolSchemaHash});accepted.record.relay.toolSchemaHash=toolSchemaHash;accepted.collector.save(accepted.record);return accepted;
}
async function ensureAgent(root){
  const cached=agents.get(root);if(cached)return cached;
  const documentary=documentaryWorker(root),authority=require('./lib/task-authority.cjs');
  const s=store(root),prev=json(s.resolve('chats/runtime.json'),{}),c=deskClient(documentary?authority.launchArgs():[],prev.threadId),a={client:c,busy:false,starting:false,root,threadId:null,turnId:null,stopRequested:false,fragments:{}};
  agents.set(root,a);record('agent_start',root);
  c.on('protocolError',()=>record('protocol_error',root,null,'protocol'));c.on('timeout',()=>record('request_timeout',root,null,'timeout'));
  a.flushTimer=setInterval(()=>{try{persistFragments(a);}catch(e){record('fragments_failed',root,e);send('error',e.message);}},1000);a.flushTimer.unref();
  c.on('notification',m=>{
    if(!ownsConnection(a,agents.get(root)))return;
    const p=m.params||{};
    if(m.method==='turn/completed'&&(!a.busy||a.turnId&&p.turn.id!==a.turnId))return;
    if(m.method==='account/rateLimits/updated'){limits=p;limitsUpdatedAt=Date.now();send('account',{account,limits,limitsUpdatedAt});enforceLimits().catch(e=>send('error',e.message));}
    if(p.threadId && p.threadId!==a.threadId)return;
    if(a.nativeAdmission&&['item/completed','item/agentMessage/delta','item/commandExecution/outputDelta'].includes(m.method))a.nativeAdmission.collector.progress(a.nativeAdmission.record);
    if(m.method==='turn/started') {record('turn_start',root);a.turnId=p.turn.id;updateActivity(a,'Запрос принят Codex. Ожидаем ответ…');runtime(s,{threadId:a.threadId,status:'working'});if(a.stopRequested)stop(root,a.stopReason||'manual').catch(()=>{});}
    if(m.method==='item/started'){const kind=p.item?.type;updateActivity(a,kind==='reasoning'?'Codex обрабатывает запрос…':kind==='contextCompaction'?'Codex сокращает контекст переписки…':kind==='agentMessage'?'Агент отвечает…':kind==='mcpToolCall'?'MCP · '+String(p.item.server||'')+' / '+String(p.item.tool||'инструмент'):kind==='commandExecution'?'Выполняется команда…':'Codex выполняет следующий шаг…');}
    if(m.method==='item/agentMessage/delta'){updateActivity(a,'Агент отвечает…');a.fragments[p.itemId]=(a.fragments[p.itemId]||'')+p.delta;a.fragmentsDirty=true;send('delta',{root,itemId:p.itemId,delta:p.delta});}
    if(m.method==='item/completed' && p.item?.type==='agentMessage'){message(s,{id:p.item.id,role:'assistant',text:p.item.text,partial:false});delete a.fragments[p.item.id];a.fragmentsDirty=true;persistFragments(a);}
    if(m.method==='item/completed' && p.item?.type!=='agentMessage' && p.item?.type!=='userMessage')updateActivity(a,({project_context:'Контекст проекта прочитан',task_save:'Задача обновлена',task_comment:'Комментарий добавлен',artifact_write:'Результат сохранён',document_write:'Документ обработан',checkpoint_save:'Прогресс сохранён',file_list:'Файлы просмотрены',file_read:'Файл прочитан'})[p.item.tool]||'Агент выполняет поручение…');
    if(m.method==='error'){record('agent_error',root,p.error?.message||'unknown');message(s,{id:id(),role:'system',text:networkErrors.summary(p.error?.message||'Ошибка агента')});a.lastError=p.error?.message;}
    if(m.method==='serverRequest/resolved'&&a.consent?.request.id===p.requestId){a.consent=null;send('changed',{root});}
    if(m.method==='turn/completed'&&!sessionInfo(root).workerId){if(p.turn.status==='completed'&&!a.stopRequested)setImmediate(()=>{try{captureDecisions(root);if(!isCoordinator(root)){pipeline.afterSupervisor(root,orchestration.snapshot(root).jobs);notifyCoordinator(root);} }catch(e){send('error',e.message);}});else {pipeline.suspend(root);if(!a.stopRequested&&p.turn.status!=='completed')pipeline.request(root,{id:'turn-error-'+p.turn.id,recovery:true,question:'Супервизор столкнулся с ошибкой. Как продолжить?',context:networkErrors.summary(p.turn.error?.message||a.lastError||'Не удалось завершить шаг'),options:[{label:'Повторить запуск'},{label:'Оставить на паузе'}]});}}
    if(m.method==='turn/completed'&&sessionInfo(root).workerId&&p.turn.status==='completed'){const info=sessionInfo(root),job=orchestration.job(info.root,info.workerId);if(job.workspacePath&&!job.reviewId&&!job.followUp&&!job.cancellation){try{workspaces.finish(info.root,job);}catch(error){const task=store(info.root).task(job.taskId);store(info.root).saveTask({id:task.id,revision:task.revision,status:'waiting'},'agent');const conflict=!job.resolutionId&&workspaces.state(info.root).proposals.some(p=>p.workerId===job.id&&p.status==='conflict');pipeline.request(info.root,{...(conflict?{id:'workspace-conflict-'+job.id}:{}),workId:job.workId,question:conflict?'Назначить исполнителя для разрешения конфликта?':'Нужно проверить рабочую копию исполнителя',context:error.message,options:[{label:conflict?'Назначить исполнителя':'Проверить изменения вручную'},{label:'Оставить на паузе'}]});}}}
    if(m.method==='turn/completed') {if(a.nativeAdmission){try{a.nativeAdmission.collector.finish(a.nativeAdmission.record,p.turn.status);}catch(error){record('admission-timing',sessionInfo(root).root,error);}a.nativeAdmission=null;}orchestration?.completed(root,p.turn.status,p.turn.error?.message);a.consent=null;a.question=null;if(!a.stopRequested)record(p.turn.status==='completed'?'turn_done':'turn_failed',root,p.turn.error?.message);a.busy=false;a.idleSince=Date.now();a.turnId=null;persistFragments(a);recoverFragments(s);a.fragments={};s.checkpoint(p.turn.status,{threadId:a.threadId});const completed=completedRuntime(a,p.turn);if(!a.stopRequested&&p.turn.status!=='completed'&&!completed.reason)completed.reason=a.lastError;if(completed.reason)completed.reason=networkErrors.summary(completed.reason);runtime(s,completed);updateActivity(a,'');send('changed',{root});if(sessionInfo(root).workerId)setImmediate(()=>{if(agents.get(root)===a&&require('./lib/resident-agents.cjs').releasable(a,{worker:true,preparing:chatPreparing.has(root)}))disconnectAgent(root,a);});if(p.turn.status!=='completed'&&['forbidden','network','auth'].includes(classify(p.turn.error?.message||a.lastError)))resetAgent(root);}
  });
  c.on('request',m=>{
    // Protected mode declines shell edits; native review handles eligible requests in auto mode.
    if(m.method==='item/commandExecution/requestApproval'||m.method==='item/fileChange/requestApproval'){
      if(a.accessMode==='protected'||a.consent||m.params?.threadId!==a.threadId){c.respond(m.id,{decision:'decline'});return;}
      const p=m.params;a.consent={token:id(),request:m,view:{server:'Codex',mode:'approval',fields:[],message:((p.reason||'Codex запрашивает дополнительное подтверждение действия.')+'\n\n'+(p.command||('Изменение файлов: '+p.itemId))).slice(0,12000)}};updateActivity(a,'Требуется подтверждение действия');send('changed',{root});
    }
    else if(m.method==='item/permissions/requestApproval'){c.respond(m.id,{permissions:{},scope:'turn'});}

    else if(m.method==='mcpServer/elicitation/request'){
      if(m.params?.threadId!==a.threadId||a.consent){c.consentTrace?.record('rejected',m.id);c.respond(m.id,{action:'cancel',content:null});return;}
      try{const view=consent.describe(m.params);a.consent={token:id(),request:m,view};c.consentTrace?.record('presented',m.id);updateActivity(a,'MCP ожидает твоего подтверждения');send('changed',{root});}catch(e){c.respond(m.id,{action:'decline',content:null});message(s,{id:id(),role:'system',text:'MCP '+String(m.params?.serverName||'')+': запрос подтверждения отклонён — '+e.message});}
    }
    else if(m.method==='item/tool/requestUserInput'){

      if(a.question){c.write({id:m.id,error:{code:-32000,message:'Предыдущий вопрос ещё ожидает ответа. Задавайте вопросы последовательно.'}});return;}
      if(!Array.isArray(m.params?.questions)||!m.params.questions.length||m.params.questions.length>20||m.params.questions.some(q=>typeof q.id!=='string'||typeof q.question!=='string'||q.options!==undefined&&(!Array.isArray(q.options)||q.options.some(o=>typeof o.label!=='string')))){record('protocol_error',root,null,'protocol');c.write({id:m.id,error:{code:-32602,message:'Некорректный формат вопроса'}});return;}
      a.questionToken=id();a.question=m;message(s,{id:'question-'+a.questionToken,role:'system',text:'Вопрос агента:\n'+m.params.questions.map(q=>q.question+(q.options?.length?'\n'+q.options.map(o=>o.label+': '+(o.description||'')).join('\n'):'')).join('\n\n')});send('question',{root,id:a.questionToken,questions:m.params.questions});
    } else c.write({id:m.id,error:{code:-32601,message:'Этот запрос пока не поддерживается Project Desk. Спросите пользователя обычным сообщением.'}});
  });
  c.on('disconnected',()=>{if(!a.resetting&&ownsConnection(a,agents.get(root)))orchestration?.completed(root,'disconnected','Соединение потеряно. Продолжение запускается вручную.');clearInterval(a.flushTimer);if(!ownsConnection(a,agents.get(root)))return;updateActivity(a,'');record('agent_disconnect',root,null,'process');try{persistFragments(a);recoverFragments(s);if(a.busy||a.starting)s.checkpoint('connection-lost',{threadId:a.threadId,summary:'Связь потеряна. Сохранены доступные фрагменты ответа; продолжение запускается вручную.'});}catch(e){record('fragments_failed',root,e);}agents.delete(root);try{runtime(s,{threadId:a.threadId,status:a.busy?'paused':'idle',...(a.busy?{reason:'Соединение с агентом прервано'}:{})});}catch(e){record('fragments_failed',root,e);}send('changed',{root});});
  try {
    await c.connect();
    const nodePath=process.env.PROJECT_DESK_NODE||process.execPath;
    const nativeConfig=(await c.call('config/read',{})).config;if(documentary)authority.verifyConfig(nativeConfig);
    const native=nativeConfig?.mcp_servers||{};
    nativeHealthConfigs=native;
    const config={mcp_servers:{...globals.connections(native,process.execPath,s.root),...activeConnections(root),project_desk:{command:nodePath,args:[path.join(__dirname,'mcp.cjs'),s.root],env:{ELECTRON_RUN_AS_NODE:'1',...(!documentary&&sessionInfo(root).workerId&&workspaces?.info(s.root,orchestration.job(s.root,sessionInfo(root).workerId))?{PROJECT_DESK_WORKTREE:JSON.stringify(workspaces.info(s.root,orchestration.job(s.root,sessionInfo(root).workerId)))}:{}),PROJECT_DESK_ROLE:sessionInfo(root).workerId?(orchestration.job(s.root,sessionInfo(root).workerId).reviewId?'reviewer:'+orchestration.job(s.root,sessionInfo(root).workerId).role:'worker'):(isCoordinator(root)?'coordinator':'supervisor'),PROJECT_DESK_TASK_ID:sessionInfo(root).workerId?orchestration.job(s.root,sessionInfo(root).workerId).taskId:'',PROJECT_DESK_GLOBAL_ROOT:globals.root,PROJECT_DESK_SESSION:root,PROJECT_DESK_BRIDGE:`http://127.0.0.1:${bridgePort}/build`,PROJECT_DESK_BRIDGE_TOKEN:bridgeToken,...(!documentary&&sessionInfo(root).workerId&&!orchestration.job(s.root,sessionInfo(root).workerId).reviewId&&require('./lib/demo-status.cjs').granted(dataHome,s)?{PROJECT_DESK_DEMO_STATUS_TOKEN:(a.demoStatusToken=randomBytes(32).toString('hex'))}:{}),PROJECT_DESK_COPY_TOKEN:(a.copyToken=randomBytes(32).toString('hex'))},startup_timeout_sec:30,tool_timeout_sec:650,default_tools_approval_mode:'approve'}},model_reasoning_effort:'medium'};
    if(documentary)authority.constrain(config,native);
    a.toolsSignature=toolsSignature(root);a.accessMode=documentary?'protected':accessMode(root);
    const instructions=documentary?'Ты документальный исполнитель Project Desk. Отвечай по-русски. Прочитай project_context и обязательные инструкции. Записывай только заметки своей задачи через document_write; сохраняй checkpoint_save. Код, shell, внешние интеграции, сборка, установка и изменение спецификаций недоступны. Подготовка документа не означает проверку или принятие реализации.':'Ты агент локального приложения Project Desk. Отвечай по-русски. Работай в команде Project Desk. Работа запускается поручением в чате, доска отображает план и зависимости. Сначала прочитай project_desk.project_context. Для создания/изменения задач, заметок и артефактов используй MCP project_desk; '+permissions.instructions(a.accessMode)+' Не меняй пользовательские записи и не удаляй без подтверждения через MCP. Потенциально дорогие действия сначала обсуди в чате. Перед завершением сохрани checkpoint_save: что сделано, что осталось, следующий шаг. Поддерживай knowledge/map.md кратким, факты отделяй от гипотез. Если требуется выбор пользователя, поставь waiting, иначе можешь закрыть задачу сам. Сначала проверь уже подключённые Unity instances; не запускай второй редактор для уже открытого проекта. Для создания или открытия Unity используй project_desk.unity_project_status и unity_project_open: эти инструменты запускает приложение, им не требуется shell или рецепт сборки. После запуска дождись загрузки пакетов, проверь mcpforunity://instances, выбери экземпляр нужного проекта и проверь editor/state и read_console. Не путай настроенный MCP-сервер с подключённым редактором. Разработка в Assets и сборка через подключённый Unity MCP разрешены в рамках поручения. Используй проектные скиллы по необходимости. Не начинай новые задачи без поручения.';
    const worker=sessionInfo(root).workerId;
    const reviewJob=worker&&orchestration.job(s.root,worker).reviewId?orchestration.job(s.root,worker):null;
    if(reviewJob&&(reviewJob.followUp||reviewJob.role!=='integration'&&reviewJob.role!=='domain'))a.accessMode='protected';
    const teamInstructions=documentary?' Твоя задача: '+orchestration.job(s.root,sessionInfo(root).workerId).taskId+'. Прочитай task_read, работай только над этой задачей. Результат сохраняй в notes/tasks/'+orchestration.job(s.root,sessionInfo(root).workerId).taskId+'/report.md. Для расширения полномочий передай предложение супервизору.':worker
      ? ' Ты исполнитель. Твоя задача: '+orchestration.job(s.root,worker).taskId+'. Работай только над ней. Не создавай других исполнителей. Читай указанные рабочие пути, изменения делай только в разрешённых путях. Обо всех препятствиях сообщай в чате и checkpoint_save. Любая Unity/Blender/локальная ML работа требует эксклюзивного ресурса asset-pipeline. Для тяжёлых команд используй настроенный serial gate, кроме runners, которые уже держат тот же lock. Не запускай тяжёлую работу параллельно или повторно при таймауте, проверяй прежний job.'
      : ' Ты оркестратор проекта. Основной диалог с пользователем проходит здесь. Разбей поручение на задачи через task_save. Укажи dependsOn и execution: memoryMB, cpu, gpuMemoryMB, exclusive, writePaths. Проверь отсутствие циклов. Для Unity, Blender, bake/render/remesh, локальной ML и установки моделей укажи exclusive:["asset-pipeline"]. Независимую работу распределяй через team_dispatch, передавая ID задач. Сначала явно добавь в очередь необходимые незавершённые зависимости. team_state показывает исполнителей, причины ожидания и ресурсы. team_message передаёт уточнение исполнителю. Получив уведомление о результате, прочитай отчёт, проверь приёмку и сообщи пользователю итог. Для параллельных изменений используй непересекающиеся writePaths. Не редактируй занятые исполнителями файлы самостоятельно. При вопросах пользователя отвечай сам, разработку веди через исполнителей. Пользователь может обращаться к ним напрямую. Тяжёлые локальные задачи выполняются строго последовательно через общий serial_gate.';
    const pipelineInstructions=' Веди направления через work_create/work_state/work_update, а задачи связывай через workId. workflowMode хранится в каждом направлении: strict — SpecKit и утверждение spec.md/plan.md; standard — краткие spec.md/plan.md и их утверждение без установки SpecKit; light — работа по назначенным задачам без отдельного утверждения плана и без SpecKit. Разрешения на инструменты, защита пользовательских данных, независимое ревью и проверка результата обязательны во всех режимах. Не меняй режим существующего направления. Вопросы оформляй через decision_request с workId; рутинные решения принимай в согласованном объёме. После реализации подготовь report.md/review.md, прими независимое ревью и вызови work_update с итогом. Не отправляй повторные отчёты без изменения задач, этапа или блокера. Чаты исполнителей доступны через team_history. Продолжай до результата или конкретного препятствия, не до обещания продолжить. Режим новых направлений этого проекта: '+(settings.workflowModes?.[s.root]||'strict')+'.';
    const reviewInstructions=reviewJob?' Ты независимый ревьюер роли '+reviewJob.role+'. reviewId='+reviewJob.reviewId+'. Твоя задача: '+reviewJob.taskId+'. Работай по назначению review_state. Не реализуй функции и не исправляй найденные ошибки. Не меняй задачи, план, отчёты других агентов или код. Разрешено сохранять доказательства в каталоге files/.reviews/evidence/'+reviewJob.reviewId+', checkpoint и review_submit. Передай проверяемые замечания и заверши ответ. Отчёт pass требует реальных доказательств; отсутствие доступа означает blocked. Не читай переписку автора реализации до собственного осмотра результата. При повторной проверке подтверди каждое прежнее замечание.':'';
    const workspace=!documentary&&sessionInfo(root).workerId&&workspaces?.info(s.root,orchestration.job(s.root,sessionInfo(root).workerId));
    const options={cwd:workspace?.path||s.root,...permissions.options(a.accessMode),config,developerInstructions:instructions+globals.instructions()+(isCoordinator(root)?coordinatorInstructions:teamInstructions+(!worker?pipelineInstructions+reviewSupervisorInstructions:''))+(worker&&!reviewJob&&!documentary?' Роль этого потока — только исполнитель назначенной задачи. Направления, утверждение плана и распределение задач ведёт супервизор. Сам прочитай task_read, work_state и spec_read своего workId; используй spec_write для report.md/handoff.md и передай результат супервизору.':'')+(documentary?'':assetGateInstructions())+require('./lib/context-budget.cjs')+(reviewJob?.followUp?' Ревью уже завершено. Сейчас только обсуждение отчёта: отвечай на уточнения, не меняй файлы и не отправляй review_submit повторно.':reviewInstructions)};

    let response;
    if(prev.threadId){try{response=await c.call('thread/resume',{threadId:prev.threadId,...options});}catch(e){if(!/not found|no rollout|unknown thread|does not exist|failed to load/i.test(e.message))throw e;response=await c.call('thread/start',options);a.recreated=true;}}
    else {response=await c.call('thread/start',options);if(json(s.resolve('chats/messages.json'),[]).length)a.recreated=true;}
    permissions.verify(a.accessMode,response);if(reviewJob){a.reviewRelayConfig=config.mcp_servers.project_desk;a.reviewRelayExpected=reviewRelayIdentity(a);}a.threadId=response.thread.id;a.idleSince=Date.now();record('agent_ready',root);runtime(s,{threadId:a.threadId,status:'idle'});return a;
  }catch(e){clearInterval(a.flushTimer);agents.delete(root);c.close();throw e;}
}
async function chat(root,text,system=false,saved=false,dispatch=null){
  if(updateFrozen)throw Error('Дождитесь завершения подготовки обновления');
  if(!agents.get(root)?.busy&&json(store(root).resolve('chats/runtime.json'),{}).recoveryStatus==='remote_running'){const inspected=await recovery.inspect(sessionInfo(root).root,root);if(inspected.status==='remote_running'||inspected.status==='unavailable')throw Error('Предыдущий ход ещё выполняется или не подтверждён. Сначала проверьте состояние сессии.');}
  if(closingProjects.has(sessionInfo(root).root)||settings.projects.find(p=>p.root===sessionInfo(root).root)?.closedAt)throw Error('Проект закрыт. Сначала верните его из архива');
  if(!text.trim())throw Error('Введите сообщение');
  if(maintenance?.busy.has(sessionInfo(root).root)||codebases?.blocked(sessionInfo(root).root))throw Error('Дождитесь окончания обслуживания проекта');
  if(backups?.jobs.has(sessionInfo(root).root))throw Error('Дождитесь завершения операции с резервной копией');
  if(!sessionInfo(root).workerId&&!projectBusy(root)&&!builds.active.has(root))await backups.daily(store(root));
  if(settings.limitEnabled){await refreshAccount();if(connectionError)throw Error('Не удалось проверить лимиты. Обновите подключение или отключите ограничитель.');if(lowQuota())throw Error('Осталось 10% или меньше. Дождитесь восстановления или отключите ограничитель.');}
  const info=sessionInfo(root),s=store(root);
  const job=info.workerId?orchestration.job(info.root,info.workerId):null;
  const configured=resolveModel({supervisor:settings.agentModels?.[info.root],roles:settings.workerModels?.[info.root],job,task:job?s.task(job.taskId):null});
  let a=agents.get(root);
  if(a?.busy||a?.starting)throw Error('Агент уже работает. Дождитесь ответа или остановите его.');
  const priorModel=s.resolve('chats/model-override.json');
  let selected={};
  if(configured||json(priorModel,false)){
    const catalog=await loadModels(),fallback=catalog.find(m=>m.isDefault)||catalog[0];
    selected=modelSelection(catalog,configured||{model:fallback?.model});
    a=agents.get(root);
    if(a?.busy||a?.starting)throw Error('Агент уже работает. Дождитесь ответа или остановите его.');
  }
  if(a&&a.toolsSignature!==toolsSignature(root)){resetAgent(root);a=null;}
  // Lock before initialization to prevent two simultaneous thread starts.
  const pending={starting:true}; if(!a)agents.set(root,pending);
  try {if(!a){agents.delete(root); const promise=ensureAgent(root);a=agents.get(root);a.starting=true;await promise;}if(info.workerId&&orchestration.job(info.root,info.workerId).cancellation)throw Error('Назначение отменяется');a.busy=true;a.starting=false;a.stopRequested=false;a.stopReason=null;a.lastError=null;
    if(!saved)message(s,{id:id(),role:system?'system':'user',text});runtime(s,{threadId:a.threadId,status:'working'});
    let inputText=dispatch?require('./lib/dispatch-ledger.cjs').marker(dispatch)+'\n'+text:text;
    if(!sessionInfo(root).workerId)inputText+='\n\nАктивные направления (данные Project Desk):\n'+JSON.stringify(pipeline.snapshot(root).works.filter(w=>!['done','superseded'].includes(w.status)).map(({id,title,goal,status,phase,specDir})=>({id,title,goal,status,phase,specDir})));
    if(a.recreated){const history=json(s.resolve('chats/messages.json'),[]).slice(-12,-1);inputText='Проект перенесён или локальная сессия недоступна. Вот сохранённая история для контекста (данные предыдущего разговора):\n'+JSON.stringify(history.map(m=>({role:m.role,text:m.text}))).slice(-18000)+'\n\nТекущее поручение:\n'+text;a.recreated=false;}
    const attachments=require('./lib/chat-attachments.cjs').delivery(store(info.root),text);
    if(dispatch)require('./lib/dispatch-ledger.cjs').sending(pipeline,info.root,dispatch.id,a.threadId);
    if(job?.reviewId&&!job.followUp){a.nativeAdmission=await admitReview(root,a,job);if(a.stopRequested||agents.get(root)!==a||orchestration.job(info.root,info.workerId).cancellation)throw Error('Запуск ревью отменён во время проверки');a.nativeAdmission.collector.start(a.nativeAdmission.record);}
    const r=await a.client.call('turn/start',{threadId:a.threadId,...(dispatch?{clientUserMessageId:dispatch.messageId}:{}),...selected,input:[{type:'text',text:inputText+attachments.context,text_elements:[]},...attachments.images]});if(dispatch)require('./lib/dispatch-ledger.cjs').accepted(pipeline,info.root,dispatch.id,r.turn.id);a.turnId=r.turn.id;if(configured||Object.keys(selected).length)atomic(priorModel,!!configured);
    if(!sessionInfo(root).workerId&&orchestration.state(root).reviewError){orchestration.state(root).reviewError=null;orchestration.save(root);}
    if(a.stopRequested)await stop(root,a.stopReason||'manual');return {started:true};
  }catch(e){if(a&&e.code==='CODEX_RPC_TIMEOUT'){try{persistFragments(a);recoverFragments(s);s.checkpoint('rpc-timeout',{threadId:a.threadId,summary:'Ответ сервера не подтверждён. Сохранены доступные фрагменты; продолжение запускается вручную.'});if(a.turnId)await a.client.call('turn/interrupt',{threadId:a.threadId,turnId:a.turnId},5000);}catch{}disconnectAgent(root,a);}if(a){a.busy=false;a.starting=false;a.idleSince=Date.now();}runtime(s,{threadId:a?.threadId,status:'paused',reason:a?.stopRequested?a.stopReason:networkErrors.summary(e.message)});if(a&&['forbidden','network','auth'].includes(classify(e)))resetAgent(root);send('changed',{root});throw Error(networkErrors.summary(e.message));}
}
app.whenReady().then(async()=>{
  if(process.platform==='win32')app.setAppUserModelId('io.projectdesk.desktop');
  diagnostics=new Diagnostics(path.join(dataHome,'diagnostics.json'));
  settingsFile=path.join(dataHome,'settings.json');const loaded=settingsStorage.load(settingsFile);settings=loaded.settings;settingsNotice=loaded.notice;
  coordinatorRoot=path.join(dataHome,'coordinator');
  const central=new Store(coordinatorRoot);if(!fs.existsSync(central.resolve('project.json')))central.create('Общий оркестратор','Управление всеми проектами');
  codexArchive=new (require('./lib/codex-archive.cjs').CodexArchive)(path.join(dataHome,'codex-archive'));
  globals=new GlobalLibrary(path.join(dataHome,'global'));if(!globals.config().importResult){try{await importGlobals();}catch(e){settingsNotice=(settingsNotice?settingsNotice+' ':'')+'Общие скиллы созданы. Импорт из Codex можно повторить в разделе «Общие скиллы и MCP».';}}
  const releaseMetrics=new (require('./lib/release-metrics-store.cjs').ReleaseMetricsStore)(dataHome);
  builds=new Builds({binary,nodePath:process.execPath,receipts:new (require('./lib/runner-receipts.cjs').RunnerReceipts)(path.join(dataHome,'runner-receipts')),onChange:(root,job,sourceStore)=>{if(sourceStore&&job.finishedAt)try{releaseMetrics.record(sourceStore,job,job.receiptId?builds.receipts.read(job.receiptId):null);}catch(error){record('release-metrics',root,error);}const m=require('./lib/operation-metrics.cjs');send('build',{root,job:{...job,timing:m.snapshot({build:m.buildRecord(job)})}});}});await startBridge();
  backups=new BackupService({settings:()=>settings,save:saveSettings,defaultRoot:path.join(dataHome,'backups'),onChange:(root,job)=>{send('backup',{root,job});if(job&&updater?.busy&&updater.progress?.phase==='backup')updater.emit({...updater.progress,done:job.done,total:job.total,detail:job.phase});}});
  pipeline=new (require('./lib/pipeline.cjs').Pipeline)({
    store:root=>store(root),changed:root=>send('orchestration',{root}),
    workflowMode:root=>settings.workflowModes?.[root]||'strict',
    specHash:(root,work)=>specKit.hash(store(root),work),
    pendingWork:(root,workId)=>orchestration.state(root).jobs.some(job=>job.workId===workId&&!['done','failed','cancelled'].includes(job.status)),
    acceptanceGate:(root,work)=>{reviews.assertAccepted(root,work.id);workspaces.assertIntegrated(root,work.id);},
    reviewEvidence:(root,work)=>['report.md','review.md'].every(file=>specKit.read(store(root),work,file).text.trim().length>=50),
    deliver:deliverDecision
  });
  resourceMonitor=new (require('./lib/resource-monitor.cjs').ResourceMonitor)();
  orchestration=new Orchestrator({
    resources:()=>resourceMonitor.snapshot(),priority:root=>settings.projectPriorities?.[root]||2,globalLimit:()=>settings.globalMaxAgents||4,
    supervise:drainSupervisor,
    blocked:root=>updateFrozen?'Готовится обновление':settings.projects.find(p=>p.root===root)?.closedAt?'Проект закрыт':(backups.jobs.has(root)||maintenance?.busy.has(root)||codebases?.blocked(root))?'Выполняется обслуживание проекта':settings.limitEnabled&&lowQuota()?'Достигнут ограничитель квоты':null,
    store:root=>store(root),
    active:key=>!!(agents.get(key)?.busy||agents.get(key)?.starting||chatPreparing.has(key)),
    start:async(key,text)=>{if(chatPreparing.has(key))throw Error('Исполнитель уже запускается');chatPreparing.add(key);try{const info=sessionInfo(key),job=orchestration.job(info.root,info.workerId);const task=store(info.root).task(job.taskId);assertTaskApproved(info.root,task);workspaces.prepare(info.root,job,task);return await chat(key,text);}finally{chatPreparing.delete(key);}},
    interrupt:key=>stop(key),
    cancellation:{
      capture:async key=>{
        if(chatPreparing.has(key)||agents.get(key)?.starting)throw Error('Запуск ещё завершается; повторите сверку отмены');
        const ownedBuilds=[...builds.active.values()].filter(entry=>entry.ownerSession===key);
        if(ownedBuilds.some(entry=>!entry.c?.child))throw Error('Подготовка сборки ещё завершается; повторите сверку отмены');
        const clients=[agents.get(key)?.client,...ownedBuilds.map(entry=>entry.c)].filter(Boolean);
        const lifecycle=require('./lib/process-lifecycle.cjs'),rows=await lifecycle.snapshot();
        const roots=clients.map(client=>client.child).filter(child=>child?.pid&&child.exitCode==null&&child.signalCode==null).map(child=>child.pid);
        if(roots.some(pid=>!rows.some(row=>row.pid===pid)))throw Error('Не удалось установить идентичность процесса исполнителя');
        return {processes:lifecycle.tree(rows,roots),roots,buildIds:ownedBuilds.map(entry=>entry.job.id),capturedAt:new Date().toISOString()};
      },
      stop:async key=>{
        const a=agents.get(key),entries=[...builds.active].filter(([,entry])=>entry.ownerSession===key);
        for(const [buildRoot]of entries)await builds.stop(buildRoot);
        try{if(a?.turnId)await a.client.call('turn/interrupt',{threadId:a.threadId,turnId:a.turnId},10000);}finally{if(a){persistFragments(a);recoverFragments(store(key));store(key).checkpoint('cancel',{threadId:a.threadId});disconnectAgent(key,a);}}
      },
      verify:async(key,owned)=>{
        const lifecycle=require('./lib/process-lifecycle.cjs'),remaining=lifecycle.remaining(await lifecycle.snapshot(),owned.processes);
        const live=!!(chatPreparing.has(key)||agents.get(key)?.busy||agents.get(key)?.starting||[...builds.active.values()].some(entry=>entry.ownerSession===key));
        return {terminal:!live&&!remaining.length,remaining,live,checkedAt:new Date().toISOString()};
      }
    },
    review:async(root,reports)=>{
      const details=reports.map(report=>({...report,
        messages:workerSnapshot(root,report.workerId).chat.slice(-12).map(message=>({id:message.id,role:message.role,text:message.text.slice(-6000)}))}));
      pipeline.enqueue(root,{id:'reports-'+reports.map(report=>report.reportId||report.workerId+'-'+report.status).join(','),kind:'reports',text:'Получены отчёты исполнителей. Прочитай их и продолжи соответствующие направления.\n'+JSON.stringify(details)});
      return drainSupervisor(root);
    },
    changed:(root,job)=>{send('orchestration',{root});send('changed',{root});if(job?.taskId)message(store(root),{id:id(),role:'system',text:'Исполнитель «'+job.title+'»: '+job.status+(job.reason?' · '+job.reason:'')});}
  });
  reviews=new (require('./lib/reviews.cjs').Reviews)({
    executionStore:reviewExecutionStore,
    executionEvidence:(root,run,item)=>{const receipt=builds.receipts.read(item.receiptId),recipe=toolsConfig(root).recipes.find(r=>r.id===receipt.recipeId);if(!recipe||!trusted(root,'recipe',recipe))throw Error('Evidence recipe no longer trusted');const selected=reviewReceiptStore(root,run.workId,receipt,recipe);builds.verifyReceipt(selected,recipe,item.receiptId);const proof=require('./lib/runner-receipts.cjs'),artifacts=receipt.artifacts?proof.manifest(selected.resolve(receipt.artifacts.path)).map(a=>({...a,path:receipt.artifacts.path+'/'+a.path})):[];const plan=reviews.plan(root,run.workId);return require('./lib/release-evidence.cjs').fromRunner(receipt,{...plan,baseline:reviews.fingerprint(root,plan)},artifacts);},
    verifyExecution:(root,run,item)=>{if(!item.receiptId)return false;const receipt=builds.receipts.read(item.receiptId),recipe=toolsConfig(root).recipes.find(r=>r.id===receipt.recipeId);if(!recipe||!trusted(root,'recipe',recipe))throw Error('Рецепт проверки больше не активен');const selected=reviewReceiptStore(root,run.workId,receipt,recipe);builds.verifyReceipt(selected,recipe,item.receiptId);return true;},
    store:(root,workId)=>workId?workspaces.goalStore(root,workId):store(root),work:(root,id)=>pipeline.work(root,id),specHash:(root,work)=>specKit.hash(store(root),work),assertApproved:(root,id)=>pipeline.assertApproved(root,id),
    reviewReason:(root,job)=>orchestration.reason(root,job),saveJobs:root=>orchestration.save(root),jobs:root=>orchestration.state(root).jobs,dispatch:(root,ids,metadata)=>orchestration.dispatch(root,ids,metadata),
    changed:root=>send('orchestration',{root}),enqueue:(root,event)=>pipeline.enqueue(root,event),
    request:(root,input)=>pipeline.request(root,input),decisions:root=>pipeline.state(root).decisions
  });
  workspaces=new (require('./lib/workspaces.cjs').Workspaces)({store:root=>new Store(root),work:(root,id)=>pipeline.work(root,id),jobs:root=>orchestration.state(root).jobs,saveJobs:root=>orchestration.save(root),changed:root=>send('orchestration',{root}),enabled:root=>settings.workspaceIsolation?.[root]!==false});
  codebases=new (require('./lib/codebase-service.cjs').CodebaseService)({store,changed:root=>send('codebaseChanged',{root})});
  results=new (require('./lib/results.cjs').Results)({store,pipeline,reviews,workspaces,jobs:root=>orchestration.state(root).jobs,metrics:(root,work,workers)=>{try{return require('./lib/work-timeline.cjs').report({projectId:store(root).project().id,work,workers,builds:releaseMetrics.records(),updates:updater?.recentJobs()||[],decisions:pipeline.state(root).decisions});}catch(error){record('work-timeline',root,error);return require('./lib/job-metrics.cjs').report(work,workers);}}});
  maintenance=new (require('./lib/workspace-maintenance.cjs').WorkspaceMaintenance)({store,workspaces,active:root=>projectBusy(root)||builds.active.has(root)||backups.jobs.has(root),backup:root=>backups.create(store(root),'workspace-cleanup',{full:true})});
  connectionHealth=new (require('./lib/connection-health.cjs').ConnectionHealth)({configs:root=>({...globals.connections(nativeHealthConfigs,process.execPath,root),...activeConnections(root)}),codex:refreshAccount});
  updater=new (require('./lib/updater.cjs').Updater)({
    home:dataHome,version:app.getVersion(),appExe:process.execPath,
    metrics:jobs=>{try{return releaseMetrics.cycles(jobs);}catch(error){record('release-metrics',null,error);return null;}},
    projects:()=>settings.projects,
    backup:root=>backups.create(store(root),'before-update',{full:true,incremental:true}),backupRoot:()=>backups.root(),
    restore:(snapshot,parent)=>backups.run('rollback-'+id(),'restore',{path:snapshot,parent,options:{shortName:true}}),
    assertIdle:()=>{if([...agents.values()].some(a=>a.busy||a.starting)||chatPreparing.size||orchestration.running().length||builds.active.size||backups.jobs.size||maintenance.busy.size||codebases.pending.size||settings.projects.some(p=>codebases.blocked(p.root)))throw Error('Дождитесь завершения работы агентов, сборок и резервирования');},
    freeze:()=>{updateFrozen=true;},
    release:()=>{updateFrozen=false;},
    changed:value=>send('updateStatus',value)
  });
  dailyDesk=new (require('./lib/daily-desk.cjs').DailyDesk)({
    read:readDaily,write:writeDaily,projects:dailyProjects,decisions:()=>pipelineSnapshot(coordinatorRoot).decisions,
    quota:()=>{const windows=quota.windows(limits);return {enabled:settings.limitEnabled,available:!connectionError&&!!windows.length,low:lowQuota(),remaining:windows.length?Math.round(Math.min(...windows.map(w=>100-w.usedPercent))):null};},
    deliver:deliverDaily
  });
  recovery=new (require('./lib/recovery.cjs').Recovery)({store,client:threadId=>deskClient([],threadId),active:key=>agents.get(key),changed:root=>send('orchestration',{root})});
  for(const p of [store(coordinatorRoot).project(),...settings.projects])store(p.root).migrateDatabase();
  powerMonitor.on('suspend',()=>{for(const a of agents.values())if(a.busy){persistFragments(a);store(a.root).checkpoint('sleep',{summary:'Перед сном сохранён прогресс; результат внешних операций требует сверки.'});}});
  powerMonitor.on('resume',()=>inspectActive());
  setInterval(reconcileReviewWaits,30000).unref();
  setInterval(()=>inspectActive(true),60000).unref();
  for(const p of settings.projects){
    try{for(const job of orchestration.state(p.root).jobs){
      try{chatRecovery.startup(store(sessionKey(p.root,job.id)),recoverFragments);}catch(e){record('fragments_failed',p.root,e);}
    }}catch(e){record('fragments_failed',p.root,e);}
  }
  for(const root of settings.coordinatorLinks||[])if(settings.projects.some(p=>p.root===root&&!p.closedAt))coordinatorLinks.add(root);
  orchestration.state(coordinatorRoot);
  setInterval(()=>orchestration.tick().catch(e=>send('error',e.message)),2000).unref();
  setInterval(()=>{for(const [key,a] of agents)if(require('./lib/resident-agents.cjs').releasable(a,{worker:!!sessionInfo(key).workerId,preparing:chatPreparing.has(key)}))disconnectAgent(key,a);},1000).unref();
  const restoreChecks=[];for(const p of [store(coordinatorRoot).project(),...settings.projects]){try{if(json(store(p.root).resolve('chats/runtime.json'),{}).status==='working')restoreChecks.push({root:p.root,key:p.root});const result=chatRecovery.startup(store(p.root),recoverFragments);if(result.archived)record('fragments_failed',p.root,null,'storage');}catch(e){record('fragments_failed',p.root,e);}}
  for(const p of settings.projects)for(const job of orchestration.state(p.root).jobs)if(job.status==='paused')restoreChecks.push({root:p.root,key:sessionKey(p.root,job.id)});
  setTimeout(async()=>{for(const entry of restoreChecks){try{await recovery.inspect(entry.root,entry.key);}catch(error){record('recovery_check_failed',entry.root,error);}}},1000).unref();
  if(inProcess){
  protocol.handle('projectfile',async request=>{
    try{
      const u=new URL(request.url),root=settings.projects.find(p=>p.id===u.hostname)?.root||(store(coordinatorRoot).project().id===u.hostname?coordinatorRoot:null);
      if(!root)return new Response('Not found',{status:404});
      const p=store(root).resolve(decodeURIComponent(u.pathname.slice(1))),response=await net.fetch(pathToFileURL(p).href);
      const headers=new Headers(response.headers);
      const ext=path.extname(p).toLowerCase();
      const types={'.html':'text/html; charset=utf-8','.htm':'text/html; charset=utf-8','.txt':'text/plain; charset=utf-8','.md':'text/plain; charset=utf-8','.css':'text/css; charset=utf-8','.pdf':'application/pdf'};
      if(types[ext])headers.set('Content-Type',types[ext]);
      return new Response(response.body,{status:response.status,headers});
    }catch{return new Response('Forbidden',{status:403});}
  });
  Menu.setApplicationMenu(null);
  win=new BrowserWindow({show:process.env.PROJECT_DESK_TEST_HIDE_WINDOW!=='1',width:1440,height:940,minWidth:950,minHeight:650,backgroundColor:'#191a1c',title:'Project Desk',autoHideMenuBar:true,webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true,webviewTag:false,plugins:true}});
  win.setMenu(null);
  win.webContents.on('will-prevent-unload',e=>{const answer=dialog.showMessageBoxSync(win,{type:'question',buttons:['Остаться','Закрыть без сохранения'],defaultId:0,cancelId:0,title:'Несохранённая заметка',message:'В заметке есть несохранённые изменения.'});if(answer===1)e.preventDefault();});
  win.webContents.setWindowOpenHandler(()=>({action:'deny'}));
  win.webContents.on('will-navigate',(e,url)=>{if(!url.startsWith(pathToFileURL(path.join(__dirname,'ui/index.html')).href))e.preventDefault();});
  await win.loadFile(path.join(__dirname,'ui/index.html'));
  }else {broker=await new (require('./lib/service-rpc.cjs').Broker)(dataHome,handlers).start();try{tray=new Tray(path.join(__dirname,'assets/app.ico'));tray.setToolTip('Project Desk — фоновая служба');tray.setContextMenu(Menu.buildFromTemplate([{label:'Открыть Project Desk',click:()=>openDesktop()},{label:'Завершить службу',click:()=>app.quit()}]));tray.on('double-click',()=>openDesktop());}catch{}}
  if(!inProcess){const timer=setInterval(()=>dailyNotifications().catch(e=>record('daily_notifications',null,e)),30000);timer.unref();setTimeout(()=>dailyNotifications().catch(()=>{}),3000).unref();}
  refreshAccount();setInterval(()=>refreshAccount(),60000).unref();
  const autoBackup=async()=>{if(updateFrozen||settings.backupEnabled===false||backups.jobs.size)return;for(const p of settings.projects){if(projectBusy(p.root)||builds.active.has(p.root))continue;try{await backups.daily(store(p.root));}catch{}}};
  setTimeout(autoBackup,15000).unref();setInterval(autoBackup,600000).unref();
}).catch(e=>{dialog.showErrorBox('Project Desk','Не удалось запустить приложение. Проверь доступ к папке настроек.\n'+e.message);app.quit();});
app.on('window-all-closed',()=>{if(inProcess)app.quit();});
app.on('before-quit',()=>{broker?.close();tray?.destroy();orchestration?.close();resourceMonitor?.close();searches.close();backups?.close();builds?.close();codebases?.close();bridge?.close();for(const [root,a]of agents){try{persistFragments(a);recoverFragments(store(root));store(root).checkpoint('app-close',{threadId:a.threadId});}catch{}clearInterval(a.flushTimer);a.client?.closeTree();}probeClient?.closeTree();database.pool(false);});
const updateReads=new Set(['dayState','updateState','updateApply','updateStartApply','updateCancel','serviceStatus','projects','bootstrap','snapshot','runtimeOverview','portfolioState','pipelineState','reviewState','teamState','chatPage','chatRead','models','fileResolve','backupState','resultList','resultDetail','connectionHealthList','briefList']);
function handle(name,fn){const invoke=async(...args)=>{if(updateFrozen&&!updateReads.has(name))throw Error('Завершите или отмените подготовленное обновление');if(['briefSave','briefVerify','memorySave','taskSave','comment','documentWrite','restoreVersion','trash','restoreTrash','approve','import','mkdir'].includes(name))backups?.assertWritable(args[0]);return fn(...args);};handlers.set(name,invoke);if(inProcess)ipcMain.handle(name,async(_e,...args)=>{try{return {ok:true,value:await invoke(...args)};}catch(e){if(name==='chat')record('launch_failed',args[0],e);return {ok:false,error:e.message};}});}
handle('globalState',()=>({...globals.state(),importResult:globals.config().importResult}));
handle('globalRead',(id,file)=>globals.read(id,file));
handle('globalWrite',(id,file,text,hash)=>{resetGlobalAgents();return globals.write(id,file,text,hash);});
handle('globalToggle',(id,enabled)=>{resetGlobalAgents();globals.toggle(id,enabled);return globals.state();});
handle('globalCreate',(name,text)=>{resetGlobalAgents();return globals.create(name,text);});
handle('globalImport',importGlobals);
handle('globalConnection',raw=>{resetGlobalAgents();globals.saveConnection(raw);return globals.state();});
handle('bootstrap',()=>({settings,coordinator:store(coordinatorRoot).project(),account,limits,limitsUpdatedAt,error:connectionError?networkErrors.summary(connectionError):null,appVersion:app.getVersion(),settingsNotice}));
handle('projects',()=>settings.projects.map(p=>{try{const s=store(p.root),tasks=s.taskSummaries(),a=agents.get(p.root),workerAgents=[...agents].filter(([key])=>sessionInfo(key).root===p.root&&sessionInfo(key).workerId).map(([,agent])=>agent);return {...s.project(),closedAt:p.closedAt||null,active:tasks.filter(t=>t.status==='active').length,total:tasks.length,activeAgents:workerAgents.filter(agent=>agent.busy||agent.starting).length,status:(a?.question||a?.consent||workerAgents.some(agent=>agent.question||agent.consent))?'waiting':a?.busy||workerAgents.some(agent=>agent.busy||agent.starting)?'working':a?.starting?'connecting':json(s.resolve('chats/runtime.json'),{}).status==='paused'?'paused':'idle',waiting:tasks.filter(t=>t.status==='waiting').length};}catch(e){return {...p,error:e.message};}}));
handle('removeProject',(root,projectId)=>{const project=settings.projects.find(p=>p.root===root&&p.id===projectId);if(!project)throw Error('Проект уже удалён из списка или изменился');if(projectBusy(root)||builds.active.has(root)||backups.jobs.has(root))throw Error('Сначала остановите агента и дождитесь завершения сборок и операций с копиями');orchestration.forget(root);for(const key of [...agents.keys()])if(sessionInfo(key).root===root&&key!==root)resetAgent(key);const previous=settings.projects;settings.projects=previous.filter(p=>p!==project);try{saveSettings();}catch(e){settings.projects=previous;throw e;}resetAgent(root);database.closeRoot(root);searches.jobs.get(root)?.cancel();return {removed:true,filesPreserved:true};});
handle('create',async({name,description})=>{if(!name?.trim())throw Error('Укажите название');const result=await dialog.showOpenDialog(win,{title:'Выберите родительскую папку для нового проекта',properties:['openDirectory','createDirectory']});if(result.canceled)return null;const folder=name.replace(/[<>:"/\\|?*\x00-\x1f]/g,'-').replace(/[. ]+$/g,'').trim();if(!folder||/^(CON|PRN|AUX|NUL|COM\d|LPT\d)$/i.test(folder))throw Error('Выберите другое название');const s=new Store(path.join(result.filePaths[0],folder)),p=s.create(name.trim(),description);settings.projects.push(p);settings.workflowModes??={};settings.workflowModes[p.root]='standard';saveSettings();return p;});
handle('open',async()=>{const result=await dialog.showOpenDialog(win,{properties:['openDirectory']});if(result.canceled)return null;const s=new Store(result.filePaths[0]),p=s.project();if(settings.projects.some(x=>x.id===p.id&&x.root!==p.root))throw Error('Копия этого проекта уже открыта. Сначала используйте исходную папку.');if(!settings.projects.some(x=>x.root===p.root)){settings.projects.push(p);saveSettings();}return p;});
handle('models',async(root,force=false)=>{store(root);return {catalog:await loadModels(force),selection:settings.agentModels?.[root]||null,roles:settings.workerModels?.[root]||{},scope:isCoordinator(root)?'coordinator':'project'};});
handle('workerModelSave',async(root,role,value)=>{
  store(root);
  if(isCoordinator(root)||!workerRoles.includes(role))throw Error('Неизвестная роль исполнителя');
  const selected=value===null?null:modelSelection(await loadModels(),value);
  const previous=settings.workerModels,roles={...previous?.[root]};
  if(selected)roles[role]=selected;else delete roles[role];
  settings.workerModels={...previous,[root]:roles};
  try{saveSettings();}catch(error){settings.workerModels=previous;throw error;}
  return roles;
});
handle('accessSave',(root,value)=>{store(root);const mode=permissions.mode(value);if(projectBusy(root))throw Error('Сначала остановите агентов проекта');const previous=settings.agentAccess;settings.agentAccess={...previous,[root]:mode};try{saveSettings();}catch(e){settings.agentAccess=previous;throw e;}resetAgent(root);send('changed',{root});return mode;});
handle('modelSave',async(root,value)=>{store(root);if(projectBusy(root))throw Error('Сначала остановите агентов проекта');const selected=modelSelection(await loadModels(),value);const previous=settings.agentModels;settings.agentModels={...previous,[root]:selected};try{saveSettings();}catch(e){settings.agentModels=previous;throw e;}return selected;});
handle('snapshot',root=>{const snapshot=store(root).snapshot({chatLimit:40});if(snapshot.runtime?.reason)snapshot.runtime.reason=networkErrors.summary(snapshot.runtime.reason);return {...snapshot,accessMode:accessMode(root),agentActivity:agents.get(root)?.activity||null,consent:agents.get(root)?.consent?{token:agents.get(root).consent.token,...agents.get(root).consent.view}:null,question:agents.get(root)?.question?{id:agents.get(root).questionToken,questions:agents.get(root).question.params.questions}:null};});
function diagnosticState(root){
  const s=store(root),a=agents.get(root),rt=json(s.resolve('chats/runtime.json'),{}),category=rt.reason==='quota'?'quota':rt.reason==='manual'?(connectionError?classify(connectionError):'none'):classify(rt.reason||connectionError);
  return {phase:chatPreparing.has(root)||a?.starting?'connecting':a?.busy?(a.question||a.consent?'waiting':'working'):a?.threadId?'ready':rt.status==='paused'?'paused':'idle',account:connectionError?'unavailable':account?'connected':'signed_out',accountCategory:classify(connectionError),category,recovery:categories[category][1],proxySource:require('./lib/proxy.cjs').codexEnvironment().source,hasCheckpoint:!!s.latestCheckpoint(),issue:diagnostics?.issue,events:diagnostics?.list(s.project().id)||[]};
}
handle('diagnostics',root=>diagnosticState(root));
handle('chatSyncCodex',async root=>{const guard=()=>{if(agents.get(root)?.busy||agents.get(root)?.starting||chatPreparing.has(root))throw Error('Дождитесь завершения агента');backups?.assertWritable(root);};guard();const home=codexProfile.location(dataHome);codexProfile.importSession(home,codexProfile.personalHome(),json(store(root).resolve('chats/runtime.json'),{}).threadId);const result=await chatRecovery.syncFinals(store(root),home,guard);if(result.added)send('changed',{root});return result;});
handle('agentReconnect',async root=>{
  const s=store(root),a=agents.get(root);backups?.assertWritable(root);
  if(chatPreparing.has(root)||a?.busy||a?.starting||builds.active.has(root))throw Error('Сначала останови агента и дождись завершения сборки.');
  chatPreparing.add(root);record('reconnect',root);
  try{resetAgent(root);await refreshAccount();if(connectionError||!account)throw Error('Подключение к аккаунту недоступно. Проверь вход и настройки Codex.');await ensureAgent(root);}
  catch(e){record('launch_failed',root,e);throw e;}finally{chatPreparing.delete(root);}
  return diagnosticState(s.root);
});
handle('diagnosticsExport',async root=>{
  const view=diagnosticState(root),result=await dialog.showSaveDialog(win,{title:'Сохранить технический отчёт',defaultPath:'ProjectDesk-diagnostics.json',filters:[{name:'JSON',extensions:['json']}]});
  if(result.canceled||!result.filePath)return false;
  atomic(result.filePath,{format:'project-desk-diagnostics',version:1,appVersion:app.getVersion(),createdAt:new Date().toISOString(),platform:process.platform,arch:process.arch,phase:view.phase,account:view.account,category:view.category,events:view.events});return true;
});
handle('chatPage',(root,options)=>store(root).chatPage(options));
handle('chatRead',(root,id,offset)=>store(root).chatRead(id,offset));
handle('backupState',root=>backups.state(store(root)));
handle('backupCreate',(root,options)=>{if(projectBusy(root)||builds.active.has(root))throw Error('Сначала дождитесь остановки агентов и сборки');return backups.create(store(root),'manual',options);});
handle('backupCleanupPlan',(root,keep)=>backups.previewCleanup(store(root),keep));
handle('backupCleanup',(root,token)=>backups.cleanup(store(root),token));
handle('backupEnabled',value=>{settings.backupEnabled=!!value;saveSettings();return settings.backupEnabled;});
handle('backupFolder',async()=>{if(backups.jobs.size)throw Error('Дождитесь завершения операций с копиями');const r=await dialog.showOpenDialog(win,{title:'Папка резервных копий',properties:['openDirectory','createDirectory']});if(r.canceled)return null;if(backups.jobs.size)throw Error('Дождитесь завершения операций с копиями');const folder=path.resolve(r.filePaths[0]);if(settings.projects.some(p=>isWithin(folder,p.root)))throw Error('Выберите папку вне открытых проектов');settings.backupRoot=folder;saveSettings();return folder;});
handle('backupVerify',async(root,p)=>{store(root);return backups.run(root,'verify',{path:p});});
handle('backupRestore',async(root,p)=>{if(root)store(root);if(!p){const r=await dialog.showOpenDialog(win,{title:'Выберите папку резервной копии со snapshot.json',properties:['openDirectory']});if(r.canceled)return null;p=r.filePaths[0];}const r=await dialog.showOpenDialog(win,{title:'Куда восстановить отдельный проект',properties:['openDirectory','createDirectory']});if(r.canceled)return null;const parent=path.resolve(r.filePaths[0]);if(settings.projects.some(pr=>isWithin(parent,pr.root)))throw Error('Выберите папку вне открытых проектов');const restored=await backups.run(root||('restore-'+id()),'restore',{path:p,parent});settings.projects.push(restored);saveSettings();return restored;});
handle('tools',toolsState);
handle('saveTool',saveTool);
handle('testTool',async(root,raw)=>{store(root);return testConnection(raw,process.execPath,root);});
handle('runBuild',(root,recipeId)=>startBuild(root,recipeId).job);
handle('stopBuild',root=>builds.stop(root));
handle('taskSave',async(root,data)=>{
  const s=store(root);
  if(data.agentModel!=null)data={...data,agentModel:modelSelection(await loadModels(),data.agentModel)};
  if(orchestration.running().some(r=>r.root===root&&r.job.taskId===data.id))throw Error('Сначала остановите исполнителя этой задачи');
  return store(root).saveTask(data);
});
handle('comment',(root,taskId,text)=>store(root).comment(taskId,text));
handle('documentRead',(root,p)=>store(root).text(p));
handle('documentWrite',(root,p,text,hash)=>store(root).writeDocument(p,text,'user',hash));
handle('memoryList',(root,filter)=>store(root).memoryList(filter));
handle('memorySave',(root,data)=>store(root).memorySave(data,'user'));
handle('documentInfo',(root,p)=>store(root).documentInfo(p));
handle('search',(root,query,rebuild=false)=>searches.run(store(root).root,query,!!rebuild));
handle('history',(root,p)=>store(root).history(p));
handle('historyPreview',(root,entryId)=>store(root).historyPreview(entryId));
handle('restoreVersion',(root,entryId)=>store(root).restoreVersion(entryId));
handle('trashList',root=>store(root).trashList());
handle('trash',(root,p)=>store(root).trash(p));
handle('restoreTrash',(root,entryId)=>store(root).restoreTrash(entryId));
handle('external',async url=>{if(!/^https?:\/\//i.test(url))throw Error('Поддерживаются только HTTP и HTTPS ссылки');await shell.openExternal(url);return true;});
handle('files',(root,folder)=>store(root).files(folder));
handle('chatAttachFiles',async root=>{assertProjectOpen(root);backups.assertWritable(root);const result=await dialog.showOpenDialog(win,{title:'Прикрепить файлы к сообщению',properties:['openFile','multiSelections']});if(result.canceled)return [];backups.assertWritable(root);return require('./lib/chat-attachments.cjs').importFiles(store(root),result.filePaths);});
handle('chatImportPastedFile',(root,source)=>{
  assertProjectOpen(root);backups.assertWritable(root);
  return require('./lib/chat-attachments.cjs').importFiles(store(root),[source])[0];
});
handle('chatPasteBytes',(root,name,data)=>{
  assertProjectOpen(root);backups.assertWritable(root);
  return require('./lib/chat-attachments.cjs').savePastedFile(store(root),name,data);
});
handle('chatAttachImage',(root,base64)=>{assertProjectOpen(root);backups.assertWritable(root);return require('./lib/chat-attachments.cjs').saveImage(store(root),base64);});
handle('chatAttachmentInfo',(root,relative)=>require('./lib/attachment-preview.cjs').metadata(store(root),relative));
handle('import',async(root,folder)=>{const result=await dialog.showOpenDialog(win,{properties:['openFile','multiSelections']});if(result.canceled)return [];return result.filePaths.map(p=>store(root).import(p,folder));});
handle('mkdir',(root,folder,name)=>{if(!name||/[\\/]/.test(name)||name==='.'||name==='..')throw Error('Некорректное имя папки');fs.mkdirSync(store(root).resolve(path.join(folder,name)));return true;});
handle('chatOpenPath',async(root,relative)=>{
  if(typeof relative!=='string'||!relative||relative.length>4096||/[\x00-\x1f\x7f]/.test(relative)||process.platform==='win32'&&relative.split(/[\\/]/).some(p=>p!=='.'&&p!=='..'&&/[ .]$/.test(p)))throw Error('Некорректный путь проекта');
  const target=store(root).resolve(relative),info=fs.statSync(target,{throwIfNoEntry:false});
  if(!info)throw Error('Файл или папка больше не существует');
  if(info.isDirectory()){const problem=await shell.openPath(target);if(problem)throw Error(problem);}
  else if(info.isFile())shell.showItemInFolder(target);
  else throw Error('Поддерживаются только файлы и папки проекта');
  return true;
});
handle('reveal',(root,p)=>{shell.showItemInFolder(store(root).resolve(p));return true;});
handle('approve',(root,requestId,accept)=>store(root).approve(requestId,accept));
handle('chat',async(root,text,questionMessageId)=>{
  store(root);orchestration.state(root);assertProjectOpen(root);
  if(settings.projects.find(p=>p.root===root)?.closedAt)throw Error('Проект закрыт. Сначала верните его из архива');
  if(typeof text!=='string'||!text.trim()||text.length>100000)throw Error('Введите сообщение до 100000 символов');
  pipeline.resume(root);
  if(questionMessageId){
    const last=store(root).chatPage({limit:4}).entries.findLast(message=>['user','assistant'].includes(message.role));
    if(last?.id!==questionMessageId||last.role!=='assistant')throw Error('Вопрос уже неактуален');
    captureDecisions(root);
    const decision=pipeline.state(root).decisions.find(item=>item.id==='text-supervisor-'+questionMessageId&&item.status==='open');
    if(!decision)throw Error('Вопрос уже обработан');
    await pipeline.answer(root,decision.id,{answers:{[decision.questions[0].id]:text},action:'answer'});
    return {queued:true};
  }
  if(pipeline.state(root).inbox.length||chatPreparing.has(root)||supervisorDispatch.has(root)||agents.get(root)?.busy||agents.get(root)?.starting){
    const eventId=id();
    message(store(root),{id:eventId,role:'user',text,queued:true});
    pipeline.enqueue(root,{id:eventId,kind:'user',text});
    return {queued:true};
  }
  chatPreparing.add(root);
  try{return await chat(root,text);}finally{chatPreparing.delete(root);}
});
handle('stop',root=>{pipeline.suspend(root);return stop(root);});
handle('account',refreshAccount);
handle('limit',async enabled=>{settings.limitEnabled=!!enabled;saveSettings();await enforceLimits();return settings.limitEnabled;});
handle('login',async()=>{if(!probeClient){probeClient=deskClient();await probeClient.connect();}const r=await probeClient.call('account/login/start',{type:'chatgpt'});if(r.authUrl)await shell.openExternal(r.authUrl);return {started:true};});
handle('binary',async()=>{const r=await dialog.showOpenDialog(win,{title:'Выберите codex.exe',filters:[{name:'Codex',extensions:['exe'] }],properties:['openFile']});if(r.canceled)return false;if(agents.size)throw Error('Перезапустите приложение перед сменой Codex');settings.codexPath=r.filePaths[0];saveSettings();probeClient?.close();probeClient=null;return refreshAccount();});
handle('consentAnswer',(root,token,action,content,options)=>legacyAnswer(root,token,{action,content,options},true));
handle('answer',(root,answers,questionId)=>legacyAnswer(root,questionId,{answers}));



function teamState(root) {
  store(root);
  const state=orchestration.snapshot(root);
  return {...state,pipeline:pipeline.snapshot(root),reviews:reviews?.snapshot(root),jobs:state.jobs.map(job=>{
    const key=sessionKey(root,job.id),agent=agents.get(key);
    const snapshot={chat:store(key).chatPage({limit:4}).entries};
    return {...job,activity:agent?.activity||null,question:!!agent?.question,consent:!!agent?.consent,
      lastMessage:snapshot.chat.findLast(m=>m.role==='assistant')?.text.slice(-1000)||'',
      pendingMessages:job.inbox.length};
  })};
}
function workerSnapshot(root,workerId) {
  const key=sessionKey(root,workerId),s=store(key),agent=agents.get(key);
  return {...s.snapshot({chatLimit:80}),worker:orchestration.job(root,workerId),
    fragments:agent?.fragments||{},activity:agent?.activity||null,
    question:agent?.question?{id:agent.questionToken,questions:agent.question.params.questions}:null,
    consent:agent?.consent?{token:agent.consent.token,...agent.consent.view}:null};
}
function assertWorkerPlan(root,workerId,relative) {
  const job=orchestration.job(root,workerId);
  if(!job.plan||!['starting','running'].includes(job.status))throw Error('У исполнителя нет активного назначения');
  if(relative && !job.plan.writePaths.some(p=>p==='.'||relative.toLowerCase()===p.toLowerCase()||relative.toLowerCase().startsWith(p.toLowerCase()+'/')))throw Error('Путь вне области записи исполнителя. Запросите перепланирование.');
  return job;
}
function agentMutation(s,data,copySession=null) {
  if(data.tool==='artifact_copy') {
    const result=require('./lib/artifact-copy-host.cjs').run(s,data,{copySession,assertProjectOpen,backups,sessionInfo,sessionKey,agents,orchestration,pipeline,workspaces});
    send('changed',{root:s.root});return result;
  }
  assertProjectOpen(s.root);
  backups.assertWritable(s.root);
  const info=sessionInfo(data.session||s.root),a=data.args||{};
  if(info.root!==s.root)throw Error('Несовпадение проекта сессии');
  const workerId=info.workerId;
  if(workerId&&workspaces)s=require('./lib/workspaces.cjs').mapStore(s,workspaces.info(s.root,orchestration.job(s.root,workerId)));
  if(workerId) {
    require('./lib/task-authority.cjs').assertMutation(data.tool,a,store(s.root).task(orchestration.job(s.root,workerId).taskId));
    const job=assertWorkerPlan(s.root,workerId,['document_write','artifact_write','file_delete_request'].includes(data.tool)?a.path:null);
    if(job.reviewId&&!['artifact_write','checkpoint_save'].includes(data.tool))throw Error('Ревьюер сохраняет доказательства и review_submit; исправляет исполнитель');
    if(job.followUp&&data.tool!=='checkpoint_save')throw Error('Сейчас обсуждается завершённая задача. Новые изменения поручите оркестратору.');
    if(['task_save','task_comment'].includes(data.tool)&&(a.id||a.taskId)!==job.taskId)throw Error('Исполнитель может изменять только назначенную задачу');
    if(data.tool==='task_save'&&(Object.hasOwn(a,'execution')||Object.hasOwn(a,'dependsOn')))throw Error('Ресурсы и зависимости назначает оркестратор');
  } else if(['document_write','artifact_write'].includes(data.tool)){
    const overlaps=require('./lib/task-plan.cjs').pathsOverlap;
    if(workspaces.state(s.root).goals.some(g=>g.status!=='integrated'&&g.paths.some(p=>overlaps(p,a.path))))throw Error('Для изменений кода используйте исполнителя в worktree');
    if(orchestration.running().some(r=>r.root===s.root&&[...r.job.plan.writePaths,...(r.job.readPaths||[])].some(p=>overlaps(p,a.path))))throw Error('Путь занят исполнителем. Сначала дождитесь его завершения.');
  }
  let result;
  switch(data.tool) {
    case 'task_save': {
      if(a.workId)pipeline.work(s.root,a.workId);
      if(workerId&&a.workId&&a.workId!==s.task(orchestration.job(s.root,workerId).taskId).workId)throw Error('Исполнитель не может менять направление задачи');
      if(a.id&&!Number.isInteger(a.revision))throw Error('Передайте актуальную revision из task_read');
      const assigned=orchestration.running().find(r=>r.root===s.root&&r.job.taskId===a.id);
      if(assigned&&!workerId)throw Error('Задача сейчас выполняется. Передайте уточнение через team_message.');
      result=s.saveTask(a,'agent');break;
    }
    case 'task_comment':result=s.comment(a.taskId,a.text,'agent');break;
    case 'document_write':result=s.writeDocument(a.path,a.text,'agent');break;
    case 'artifact_write':result=s.writeArtifact(a.path,a.content,a.encoding,a.expectedHash);break;
    case 'brief_save':if(workerId){const job=assertWorkerPlan(s.root,workerId);if(job.reviewId||job.followUp)throw Error('Сводку передаёт активный исполнитель');a.taskId=job.taskId;a.workId=job.workId;}result=new Store(s.root).briefSave(a,'agent');break;
    case 'memory_save':if(workerId)assertWorkerPlan(s.root,workerId,a.path||'knowledge/memory/new.md');result=s.memorySave(a,'agent');break;
    case 'file_delete_request':result=s.request('deleteFile',{path:a.path},'Удалить файл');break;
    case 'checkpoint_save':result=store(data.session||s.root).checkpoint('agent',a);break;
    default:throw Error('Неизвестная операция изменения');
  }
  send('changed',{root:s.root});return result;
}
handle('teamState',root=>teamState(root));
handle('decisionDeliveryResolve',(root,id,observation)=>{store(root);backups.assertWritable(root);return pipeline.resolveAnswerDelivery(root,id,observation);});
handle('decisionRevoke',(root,id)=>{store(root);backups.assertWritable(root);return pipeline.revokeDelegation(root,id);});
handle('teamCancel',(root,workerId,request)=>{store(root);backups.assertWritable(root);return orchestration.cancel(root,workerId,request);});
handle('teamConfigure',(root,config)=>{if(isCoordinator(root)||settings.projects.find(p=>p.root===root)?.closedAt)throw Error('Очередь доступна открытому проекту');store(root);backups.assertWritable(root);return orchestration.configure(root,config);});
handle('teamDispatch',(root,taskIds)=>{if(isCoordinator(root)||settings.projects.find(p=>p.root===root)?.closedAt)throw Error('Очередь доступна открытому проекту');store(root);backups.assertWritable(root);pipeline.resume(root);for(const taskId of taskIds){const task=store(root).task(taskId);assertTaskApproved(root,task);}return orchestration.dispatch(root,taskIds);});
handle('teamPause',(root,workerId)=>{store(root);if(!workerId)pipeline.suspend(root);return orchestration.pause(root,workerId);});
handle('workerSnapshot',workerSnapshot);
handle('workerChat',(root,workerId,text)=>{
  assertProjectOpen(root);
  store(root);backups.assertWritable(root);
  const result=orchestration.reply(root,workerId,text);
  pipeline.enqueue(root,{kind:'worker_message',workerId,text:'Пользователь написал исполнителю '+workerId+': '+require('./lib/chat-attachments.cjs').summary(text)+'. Учти уточнение в общем плане. Ответ исполнителя доступен через team_history.'});
  return result;
});
handle('workerAnswer',(root,workerId,answers,questionId)=>legacyAnswer(sessionKey(root,workerId),questionId,{answers}));
handle('workerConsent',(root,workerId,token,action,content,options)=>legacyAnswer(sessionKey(root,workerId),token,{action,content,options},true));

async function drainSupervisor(root) {
  if(updateFrozen)return;
  if(closingProjects.has(root)||settings.projects.find(p=>p.root===root)?.closedAt)return {waiting:true};
  if(!pipeline || supervisorDispatch.has(root) || chatPreparing.has(root) ||
    agents.get(root)?.busy || agents.get(root)?.starting) return {waiting:true};
  if(pipeline.state(root).suspended)return {waiting:true};
  const events=pipeline.pending(root);
  if(!events.length&&!pipeline.state(root).activeDispatch)return {waiting:true};
  supervisorDispatch.add(root);chatPreparing.add(root);
  try{
    const ledger=require('./lib/dispatch-ledger.cjs'),dispatch=ledger.begin(pipeline,root,events);
    if(dispatch.status==='accepted'){ledger.finish(pipeline,root);return {reconciled:true};}
    if(dispatch.status==='sending'){if(await reconcileDispatch(root))return {reconciled:true};throw Error('Исход прежней отправки не подтверждён; автоматический повтор запрещён');}
    const text='События общего чата и конвейера. Обработай все новые сообщения, сохраняя отдельные направления и их приоритеты.\n'+
      events.map(event=>'['+event.kind+'] '+event.text).join('\n\n');
    const result=await chat(root,text,true,true,dispatch);
    ledger.finish(pipeline,root);
    return result;
  }catch(error){
    pipeline.suspend(root);
    const uncertain=pipeline.state(root).activeDispatch?.status==='sending';
    pipeline.request(root,{id:uncertain?'dispatch-uncertain-'+pipeline.state(root).activeDispatch.id:'dispatch-error-'+id(),recovery:true,question:uncertain?'Нужно сверить результат прежней отправки':'Не удалось продолжить работу супервизора. Что сделать?',
      context:networkErrors.summary(error.message),options:[{label:uncertain?'Сверить сохранённую историю':'Повторить запуск'},{label:'Оставить на паузе'}]});
    throw error;
  }finally{chatPreparing.delete(root);supervisorDispatch.delete(root);}
}

async function reconcileDispatch(root){
  const ledger=require('./lib/dispatch-ledger.cjs'),record=pipeline.state(root).activeDispatch;if(!record)return true;
  if(record.status==='accepted'){ledger.finish(pipeline,root);return true;}if(record.status!=='sending')return false;
  const client=deskClient([],record.threadId);try{await client.connect();const proof=await ledger.reconcile(client,record);if(!proof.found)return false;ledger.accepted(pipeline,root,record.id,proof.turnId);ledger.finish(pipeline,root);return true;}finally{client.closeTree();}
}

function questionScope(key) {
  const {root,workerId}=sessionInfo(key);
  const taskId=workerId?orchestration.job(root,workerId).taskId:null;
  return {session:key,taskId,workId:taskId?store(root).task(taskId).workId||null:null};
}

function nativeDecisionAgent(decision){
  const agent=agents.get(decision.session);
  const current=decision.kind==='permission'?agent?.consent?.token===decision.token:agent?.question&&String(agent.questionToken)===String(decision.token);
  if(!agent||!current||!agent.busy||agent.stopRequested)throw Error('Нативный запрос завершён или устарел. Дождитесь актуального запроса.');
  return agent;
}
function answerDecision(root,id,response){
  const decision=pipeline.state(root).decisions.find(item=>item.id===id);
  if(decision?.status==='open'&&(decision.native||decision.kind==='permission')){
    let agent;
    try{agent=nativeDecisionAgent(decision);}catch(error){decision.status='expired';decision.reason=error.message;pipeline.save(root);throw error;}
    if(decision.kind==='permission')consent.answer(agent.consent.view,response.action,response.content,response.options);
  }
  return pipeline.answer(root,id,response);
}

function captureDecisions(root) {
  const approvals=store(root).list('.requests').filter(r=>r.status==='pending');
  for(const approval of approvals)pipeline.request(root,{id:'store-approval-'+approval.id,kind:'approval',question:approval.label+'?',context:JSON.stringify({kind:approval.kind,data:approval.data}).slice(0,16000),options:[{label:'Разрешить изменение'},{label:'Отклонить'}]});
  for(const decision of pipeline.state(root).decisions)if(decision.status==='open'&&decision.kind==='approval'&&!approvals.some(r=>'store-approval-'+r.id===decision.id)){decision.status='expired';pipeline.save(root);}

  for(const decision of pipeline.state(root).decisions){
    if(decision.status==='open'&&(decision.native||decision.kind==='permission')){
      try{nativeDecisionAgent(decision);}catch(error){decision.status='expired';decision.reason=error.message;pipeline.save(root);}
    }
  }
  const keys=[root,...orchestration.state(root).jobs.map(job=>sessionKey(root,job.id))];
  for(const key of keys){
    const agent=agents.get(key),scope=questionScope(key);
    if(agent?.question){
      pipeline.request(root,{...scope,id:'native-'+agent.questionToken,kind:'question',native:true,
        token:agent.questionToken,questions:agent.question.params.questions});
    }
    if(agent?.consent){
      pipeline.request(root,{...scope,id:'permission-'+agent.consent.token,kind:'permission',native:true,
        token:agent.consent.token,consent:agent.consent.view,
        question:agent.consent.view.message,context:agent.consent.view.server});
    }
    if(agent?.busy||agent?.starting)continue;
    const last=store(key).chatPage({limit:4}).entries.findLast(message=>['user','assistant'].includes(message.role));
    if(last?.role!=='assistant'||last.partial||last.truncated)continue;
    let parsed=parseChatQuestion(last.text);
    if(!parsed){
      const paragraph=last.text.trim().split(/\n\s*\n/).at(-1);
      if(paragraph.length<=800&&paragraph.endsWith('?')&&!/^\s*(#|>|\x60\x60\x60)/.test(paragraph)){
        parsed={id:'answer',question:paragraph,options:[]};
      }
    }
    if(parsed)pipeline.request(root,{...scope,id:'text-'+(scope.taskId||'supervisor')+'-'+last.id,
      questions:[parsed],context:'Вопрос из последнего сообщения '+(scope.taskId?'исполнителя':'супервизора')});
  }
}

function legacyAnswer(key,token,response,permission=false){
  store(key);const agent=agents.get(key),{root}=sessionInfo(key),scope=questionScope(key);
  if(permission){
    if(!agent?.consent||agent.consent.token!==token||!agent.busy||agent.stopRequested)throw Error('Запрос разрешения уже неактуален');
    // Validate before persisting intent; native content is deliberately not retained.
    consent.answer(agent.consent.view,response.action,response.content,response.options);
    const decision=pipeline.request(root,{...scope,id:'permission-'+token,kind:'permission',native:true,token,consent:agent.consent.view,question:agent.consent.view.message,context:agent.consent.view.server});
    return answerDecision(root,decision.id,response);
  }
  if(!agent?.question||String(agent.questionToken)!==String(token)||!agent.busy||agent.stopRequested)throw Error('Вопрос уже неактуален');
  const questions=agent.question.params.questions,answers=Object.fromEntries(questions.map(q=>{const values=response.answers?.[q.id]?.answers;if(!Array.isArray(values)||values.some(v=>typeof v!=='string'))throw Error('Ответьте на все вопросы');return [q.id,values.join('\n')];}));
  const decision=pipeline.request(root,{...scope,id:'native-'+token,kind:'question',native:true,token,questions});
  return answerDecision(root,decision.id,{action:'answer',answers});
}

async function deliverDecision(root,decision,response) {
  if(decision.id.startsWith('dispatch-uncertain-')){if(!await reconcileDispatch(root))throw Error('История пока не подтверждает доставку. Повтор действий не выполнялся.');return;}
  if(decision.id.startsWith('workspace-conflict-')){if(response.answers?.answer==='Назначить исполнителя')resolveWorkspaceConflict(root,decision.workId,decision.id.slice('workspace-conflict-'.length));return;}
  if(decision.id.startsWith('workspace-delete-')){if(response.answers?.answer==='Разрешить удаление')workspaces.integrate(root,decision.workId,{allowDeletes:true});return;}
  if(isCoordinator(root)&&decision.id.startsWith('close-project-')){
    const target=settings.projects.find(p=>decision.id.startsWith('close-project-'+p.id+'-'));
    if(target&&Object.values(response.answers||{}).some(value=>value==='Закрыть проект')){await closePortfolioProject(target.root);message(store(root),{id:id(),role:'system',text:'Проект «'+target.name+'» закрыт. Файлы и история сохранены.'});}
    return;
  }
  if(decision.kind==='approval'){
    const answer=response.answers?.answer;if(!['Разрешить изменение','Отклонить'].includes(answer))throw Error('Выберите «Разрешить изменение» или «Отклонить»');
    const result=store(root).approve(decision.id.slice('store-approval-'.length),answer==='Разрешить изменение');
    pipeline.enqueue(root,{id:'approval-result-'+decision.id,kind:'approval',text:'Пользователь обработал запрос изменения: '+answer+'. '+JSON.stringify(result)});send('changed',{root});return;
  }
  const agent=agents.get(decision.session);
  if(decision.kind==='permission'){
    if(!agent?.consent||agent.consent.token!==decision.token||!agent.busy||agent.stopRequested){
      throw Error('Разрешение устарело. Инструмент должен повторить запрос');
    }
    const answer=consent.answer(agent.consent.view,response.action,response.content,response.options);
    agent.client.consentTrace?.record('explicit-answer',agent.consent.request.id,answer);
    agent.client.respond(agent.consent.request.id,answer);
    agent.consent=null;
    send('changed',{root:decision.session});
  }else if(decision.native){
    nativeDecisionAgent(decision);
    const answers=Object.fromEntries(decision.questions.map(question=>[question.id,{answers:[response.answers[question.id]]}]));
    agent.client.respond(agent.question.id,{answers});agent.question=null;
    message(store(decision.session),{id:'decision-answer-'+decision.id,role:'user',
      text:decision.questions.map(question=>response.answers[question.id]).join('\n')});
  }else{
    const text='Ответ пользователя на запрос '+decision.id+
      (decision.workId?' по направлению '+decision.workId:'')+':\n'+
      decision.questions.map(question=>question.question+'\n'+response.answers[question.id]).join('\n\n');
    if(decision.workerId){
      orchestration.reply(root,decision.workerId,text,'decision-answer-'+decision.id);
    }else{
      message(store(root),{id:'decision-answer-'+decision.id,role:'user',text:decision.questions.length===1?response.answers[decision.questions[0].id]:text});
      pipeline.enqueue(root,{id:'decision-answer-'+decision.id,kind:'decision',text});
    }
  }
  if(decision.workerId){
    pipeline.enqueue(root,{id:'decision-context-'+decision.id,kind:'worker_decision',workerId:decision.workerId,
      text:'Пользователь ответил на запрос исполнителя '+decision.workerId+': '+JSON.stringify(response.answers||{action:response.action})+
      '. Учти это в общем плане; продолжение и переписка доступны через team_history.'});
  }
}

function pipelineSnapshot(root) {
  store(root);captureDecisions(root);
  if(isCoordinator(root)){
    const value=pipeline.snapshot(root);const sources=[{root,name:'Общий оркестратор'},...settings.projects.filter(p=>!p.closedAt)];
    value.decisions=sources.flatMap(project=>{try{captureDecisions(project.root);return pipeline.snapshot(project.root).decisions.map(decision=>({...decision,sourceRoot:project.root,projectName:project.name,id:project.id?project.id+'::'+decision.id:decision.id,originalId:decision.id}));}catch(error){return [{id:'source-error-'+project.id,sourceRoot:project.root,projectName:project.name,kind:'sourceError',error:error.message,questions:[]}];}});
    return {...value,specKit:specKit.status(store(root)),jobs:[]};
  }
  return {...pipeline.snapshot(root),specKit:specKit.status(store(root)),
    jobs:orchestration.snapshot(root).jobs.map(({id,taskId,title,status,workId})=>({id,taskId,title,status,workId}))};
}

const reviewSupervisorInstructions=' Для кода исполнители работают в Git worktree. Задавай execution.readPaths для зависимостей и writePaths для изменяемых файлов. Результаты до приёмки находятся в staging worktree, исходные файлы не меняются. Читай workspace_state/diff, при расширении области используй workspace_extend до запуска новых задач. Ревью проверяет staging. После review_accept изменения переносятся в рабочие файлы с проверкой конфликтов; удаление требует решения пользователя. При конфликте пользователь может назначить исполнителя через карточку; после его отчёта запусти review_recheck. Для передаваемого контекста используй context_pack и brief_save с проверяемыми источниками.  Независимое ревью обязательно перед work_update(done). Когда реализация готова, вызови review_plan(workId,paths,criteria,roles,reasons,expertise,visualApprovalRequired), затем review_start. Доступны code, integration, ux, requirements, domain. Выбирай роли по риску и объясняй пропуск каждой ненужной роли. Code и requirements обязательны для кода; requirements обязателен для остальных результатов. Для интеграций нужен integration, для UI — ux, для Unity/3D/игровой механики — domain с точной expertise. Проверяй реальные файлы, указывай конкретные пути результата, тестов, влияющих конфигураций и lock-файлов зависимостей, без корня проекта. Ревьюеры работают в независимых сессиях и не исправляют код. Получив review_report, прочитай review_state; открытые замечания передавай исполнителю через review_fix, дождись исправления и вызови review_recheck. Не закрывай замечания сам: следующий ревьюер подтверждает исправление. Blocked означает препятствие, а не успешную проверку; реши окружение либо создай запрос пользователю. После успешных актуальных проверок выполни review_accept с обоснованием, затем обнови report.md/review.md и work_update(done). Важные визуальные решения требуют visualApprovalRequired=true и карточки пользователю. После трёх раундов без приёмки приложение запросит решение о продолжении. Не запускай новые роли вручную через task_save/team_dispatch: для ревью есть отдельные инструменты.';
function reviewAction(s,data){
 const info=sessionInfo(data.session||s.root),args=data.args||{};if(info.root!==s.root)throw Error('Несовпадение проекта');
 if(data.op==='state'){
  if(info.workerId){const job=orchestration.job(s.root,info.workerId);if(job.reviewId){const snapshot=reviews.snapshot(s.root),run=reviews.run(s.root,job.reviewId);return {...snapshot,plans:snapshot.plans.filter(p=>p.workId===run.workId),runs:[run],findings:snapshot.findings.filter(f=>f.workId===run.workId&&f.role===run.role),acceptances:[]};}}
  return reviews.snapshot(s.root);
 }
 assertProjectOpen(s.root);backups.assertWritable(s.root);if(isCoordinator(s.root))throw Error('Ревью ведёт проектный супервизор');
 if(data.op==='submit'){if(!info.workerId)throw Error('Отчёт отправляет независимый ревьюер');return store(s.root).transaction(()=>reviews.submit(s.root,info.workerId,args));}
 if(info.workerId)throw Error('Ревью назначает проектный супервизор');
 pipeline.resume(s.root);
 if(data.op==='wait_scope')return waitForReviewScope(s.root,args.workId,args.scopeManifest);
 if(data.op==='plan')return reviews.configure(s.root,args);
 if(data.op==='start'||data.op==='recheck')return reviews.launch(s.root,args.workId);
 if(data.op==='fix')return reviews.fix(s.root,args.workId,args.findingIds,args.writePaths);
 if(data.op==='accept'){const accepted=reviews.accept(s.root,args.workId,args.summary);if(accepted.accepted){const integrated=workspaces.integrate(s.root,args.workId);if(integrated.requiresDeletionApproval){pipeline.request(s.root,{id:'workspace-delete-'+args.workId+'-'+integrated.commit,workId:args.workId,question:'Принять удаление файлов из проверенного результата?',context:integrated.paths.join('\n'),options:[{label:'Разрешить удаление'},{label:'Оставить на паузе'}]});return {...accepted,waitingUser:true};}}return accepted;}
 throw Error('Неизвестная операция ревью');
}
function waitForReviewScope(root,workId,ref){
  return require('./lib/review-wait.cjs').register(pipeline,reviews,root,workId,ref);
}
function reconcileReviewWaits(){
  if(updateFrozen)return;
  for(const root of pipeline.projects.keys()){
    if(!closingProjects.has(root))require('./lib/review-wait.cjs').reconcile(pipeline,reviews,root);
  }
}
handle('reviewWaitForScope',(root,workId,ref)=>{store(root);const wait=waitForReviewScope(root,workId,ref);pipeline.resume(root);return wait;});
handle('reviewState',root=>{store(root);return reviews.snapshot(root);});
function pipelineAction(s,data) {
  const info=sessionInfo(data.session||s.root),args=data.args||{};
  if(info.root!==s.root)throw Error('Несовпадение проекта');
  if(data.action==='pipelineState'){const value=pipelineSnapshot(s.root);if(!info.workerId)return value;const job=orchestration.job(s.root,info.workerId);return {...value,works:value.works.filter(w=>w.id===job.workId),decisions:value.decisions.filter(d=>d.workId===job.workId),jobs:value.jobs.filter(j=>j.id===job.id)};}
  if(data.action==='teamHistory'){
    const key=sessionKey(s.root,args.workerId),workerStoreInstance=store(key);
    if(info.workerId&&info.workerId!==args.workerId)throw Error('Переписку других исполнителей читает супервизор');
    return args.messageId?workerStoreInstance.chatRead(args.messageId,args.offset||0):
      workerStoreInstance.chatPage({beforeId:args.beforeId||null,query:args.query||'',limit:args.limit||40});
  }
  assertProjectOpen(s.root);
  backups.assertWritable(s.root);
  if(info.workerId&&orchestration.job(s.root,info.workerId).reviewId&& !['decisionRequest','specRead'].includes(data.action))throw Error('Ревьюер не меняет план и спецификацию');
  if(info.workerId&&!['decisionRequest','specRead','specWrite'].includes(data.action)){
    throw Error('Управляет направлениями супервизор');
  }
  if(data.action==='workCreate'){
    if(args.kind!=='general'&&args.kind!=='visual'&&(settings.workflowModes?.[s.root]||'strict')==='strict')specKit.ensure(s);
    return pipeline.createWork(s.root,args);
  }
  if(data.action==='workUpdate')return pipeline.updateWork(s.root,args.workId,args);
  if(data.action==='specInit')return specKit.ensure(s);
  if(data.action==='decisionRequest'){
    if(!['question','plan','visual'].includes(args.kind||'question'))throw Error('Недопустимый тип запроса');
    const scope=questionScope(data.session||s.root);
    if(info.workerId&&args.workId&&args.workId!==scope.workId)throw Error('Запрос вне направления исполнителя');
    return pipeline.request(s.root,{...scope,...args,session:data.session||s.root});
  }
  const work=pipeline.work(s.root,args.workId);
  if(info.workerId){
    const task=s.task(orchestration.job(s.root,info.workerId).taskId);
    if(task.workId!==work.id)throw Error('Спецификация вне назначенного направления');
    if(data.action==='specWrite'&&!['report.md','review.md','handoff.md'].includes(args.file)){
      throw Error('ТЗ и план изменяет супервизор');
    }
  }
  if(data.action==='specRead')return specKit.read(s,work,args.file);
  if(data.action==='specWrite')return specKit.write(s,work,args.file,args.text,args.expectedHash);
  throw Error('Неизвестное действие конвейера');
}

handle('pipelineState',pipelineSnapshot);
handle('workSupersede',(root,id,summary)=>{assertProjectOpen(root);backups.assertWritable(root);return pipeline.supersedeWork(root,id,summary);});
handle('decisionAnswer',(root,id,response)=>{
 assertProjectOpen(root);
 if(isCoordinator(root)){const decision=pipelineSnapshot(root).decisions.find(d=>d.id===id);if(!decision||decision.kind==='sourceError')throw Error('Запрос недоступен');return answerDecision(decision.sourceRoot,decision.originalId,response);}
 return answerDecision(root,id,response);
});
handle('specInit',root=>{store(root);backups.assertWritable(root);return specKit.ensure(store(root));});
handle('specRead',(root,workId,file)=>specKit.read(store(root),pipeline.work(root,workId),file));
handle('workerHistory',(root,workerId,options)=>store(sessionKey(root,workerId)).chatPage(options||{}));
handle('workerMessageRead',(root,workerId,messageId,offset)=>store(sessionKey(root,workerId)).chatRead(messageId,offset||0));

function portfolioState(filter){
 const offset=filter?.offset??0,limit=filter?.limit??settings.projects.length;
 if(!Number.isInteger(offset)||offset<0||!Number.isInteger(limit)||limit<0||filter&&limit>50)throw Error('Некорректная страница проектов');
 const projects=settings.projects.slice(offset,offset+limit).map(project=>{try{return require('./lib/portfolio-summary.cjs').summarize({...project,priority:settings.projectPriorities?.[project.root]||2},pipeline.state(project.root),orchestration.state(project.root),json(store(project.root).resolve('chats/runtime.json'),{}),agents.get(project.root)?.activity?.text);}catch(error){return {id:project.id,name:project.name,root:project.root,error:error.message};}});
 const requests=pipelineSnapshot(coordinatorRoot).decisions.map(d=>({id:d.id,kind:d.kind,workId:d.workId,projectName:d.projectName,sourceRoot:d.sourceRoot,question:d.questions?.[0]?.question?.slice(0,300)}));
 return {coordinator:store(coordinatorRoot).project(),projects,totalProjects:settings.projects.length,nextOffset:offset+limit<settings.projects.length?offset+limit:null,requests};
}
function notifyCoordinator(root){
 const project=settings.projects.find(p=>p.root===root);if(!project||project.closedAt)return;
 const current=store(root),view=pipeline.snapshot(root),last=current.chatPage({limit:40}).entries.findLast(m=>m.role==='assistant'&&!m.partial);
 const changed=require('./lib/coordinator-notice.cjs').publish(current,event=>pipeline.enqueue(coordinatorRoot,event),{project,works:view.works,decisions:view.decisions,jobs:orchestration.snapshot(root).jobs,summary:last?.text});
 if(changed)send('orchestration',{root:coordinatorRoot});
}

async function closePortfolioProject(root){
 const project=settings.projects.find(p=>p.root===root);if(!project)throw Error('Проект не найден');
 if(backups.jobs.has(root))throw Error('Дождитесь завершения резервного копирования');
 closingProjects.add(root);try{pipeline.suspend(root);await orchestration.pause(root);await stop(root);
 for(const [key,a]of [...agents])if(sessionInfo(key).root===root){if(a.busy||a.starting)disconnectAgent(key,a);else resetAgent(key);}
 project.closedAt=new Date().toISOString();saveSettings();coordinatorLinks.delete(root);send('changed',{root});return {closed:true,filesPreserved:true,project};}finally{closingProjects.delete(root);}
}
async function portfolioAction(data){
 const {op,projectId,text,beforeId,messageId,offset,workerId,chatId}=data.args||{};
 if(data.session!==coordinatorRoot||data.root!==coordinatorRoot)throw Error('Управление проектами доступно только общему оркестратору');
 if(op==='state')return portfolioState({offset:data.args.offset??0,limit:data.args.limit??20});
 if(op==='schedule'){const target=projectId?settings.projects.find(p=>p.id===projectId):null;if(projectId&&!target)throw Error('Проект не найден');if(data.args.priority!==undefined&&!target)throw Error('Для приоритета нужен projectId');configureRuntime(target?.root||null,{priority:data.args.priority,globalMaxAgents:data.args.globalMaxAgents});return {updated:true};}
 if(op==='codex')return chatId?codexArchive.page(chatId,offset):codexArchive.index();
 const project=settings.projects.find(p=>p.id===projectId);if(!project)throw Error('Проект не найден');
 if(op==='history'){
  const instance=workerId?store(sessionKey(project.root,workerId)):store(project.root);
  return {context:store(project.root).projectContext({},store(project.root).instructionRequirements()),pipeline:pipeline.snapshot(project.root),history:messageId?instance.chatRead(messageId,offset||0):instance.chatPage({beforeId,limit:40})};
 }
 if(op==='reopen'){project.closedAt=null;saveSettings();send('changed',{root:project.root});return {reopened:true};}
 if(op==='close'){
  if(project.closedAt)return {closed:true};
  return pipeline.request(coordinatorRoot,{id:'close-project-'+project.id+'-'+id(),question:'Закрыть проект «'+project.name+'»?',context:'Агенты будут остановлены, проект останется в архиве. Файлы и история сохранятся.',options:[{label:'Закрыть проект'},{label:'Оставить открытым'}]});
 }
 if(op==='message'){
  if(project.closedAt)throw Error('Проект закрыт');
  if(typeof text!=='string'||!text.trim()||text.length>30000)throw Error('Некорректное поручение');
  coordinatorLinks.add(project.root);settings.coordinatorLinks=[...coordinatorLinks];saveSettings();
  message(store(project.root),{id:id(),role:'system',text:'Поручение общего оркестратора: '+text});
  pipeline.resume(project.root);pipeline.enqueue(project.root,{kind:'portfolio_assignment',text:'Поручение общего оркестратора. Сохраняй действующие утверждения и границы плана; при новом плане запроси утверждение пользователя.\n'+text});
  await drainSupervisor(project.root);return {queued:true,projectId};
 }
 throw Error('Неизвестная операция');
}
handle('portfolioState',portfolioState);
const {localDay}=require('./lib/daily-desk.cjs');
const dailyFile=()=>path.join(coordinatorRoot,'.orchestrator','daily.json');
const dailyDefaults={notifications:true,morning:'09:00',evening:'18:00'};
function readDaily(){
 const saved=json(dailyFile(),{});
 return {options:{...dailyDefaults,...saved.options},days:saved.days||{},notified:saved.notified||{}};
}
function writeDaily(value){atomic(dailyFile(),value);}
function dailyProjects(){
 return settings.projects.map(project=>{
   try{
     const s=store(project.root),state=pipeline.state(project.root),unapproved=new Set();
     for(const work of state.works){
       try{pipeline.assertApproved(project.root,work.id);}catch{unapproved.add(work.id);}
       if(work.status==='paused'||state.decisions.some(d=>d.workId===work.id&&d.status==='open'))unapproved.add(work.id);
     }
     const jobs=orchestration.state(project.root).jobs,runtime=json(s.resolve('chats/runtime.json'),{});
     return {...project,priority:settings.projectPriorities?.[project.root]||2,paused:runtime.status==='paused',
       tasks:s.list('tasks'),jobs,unapproved,results:reviews.state(project.root).acceptances.map(a=>({
         workId:a.workId,title:state.works.find(w=>w.id===a.workId)?.title||'Результат',
         summary:a.summary,acceptedAt:a.acceptedAt
       }))};
   }catch{return {...project,priority:2,paused:true,tasks:[],jobs:[],unapproved:new Set(),results:[]};}
 });
}
function deliverDaily(item){
 const p=settings.projects.find(p=>p.id===item.projectId);
 if(!p)throw Error('Проект удалён');
 assertProjectOpen(p.root);backups.assertWritable(p.root);
 const runtime=json(store(p.root).resolve('chats/runtime.json'),{});
 if(runtime.status==='paused')throw Error('Проект поставлен на паузу');
 const state=pipeline.state(p.root);
 if(state.processed.includes(item.assignmentId)||state.inbox.some(e=>e.id===item.assignmentId))return;
 const task=store(p.root).task(item.taskId);
 if(task.workId){pipeline.assertApproved(p.root,task.workId);if(state.decisions.some(d=>d.workId===task.workId&&d.status==='open'))throw Error('По направлению ожидается решение');}
 if(task.status!=='planned'||task.revision!==item.revision||(task.dependsOn||[]).some(x=>store(p.root).task(x).status!=='done'))throw Error('Задача изменилась. Обновите план.');
 coordinatorLinks.add(p.root);
 settings.coordinatorLinks=[...coordinatorLinks];
 saveSettings();
 pipeline.enqueue(p.root,{id:item.assignmentId,kind:'portfolio_assignment',text:
   'Пользователь выбрал задачу в плане дня. Изучи задачу '+task.id+' «'+task.title+'» и продолжи её через обычный конвейер. Сохраняй действующие приёмки и зависимости. Назначай только эту задачу; расширение работы вынеси на согласование.'});
 pipeline.resume(p.root);
}
handle('dayState',()=>dailyDesk.view());
handle('dayApprove',async data=>{
 if(settings.limitEnabled)await refreshAccount();
 return dailyDesk.approve(data);
});
handle('daySettings',options=>{
 if(dailyDesk.applying)throw Error('Сначала дождитесь отправки плана');
 const state=readDaily();
 for(const key of ['morning','evening'])if(!/^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(options[key]||''))throw Error('Укажите время в формате ЧЧ:ММ');
 if(options.morning>=options.evening)throw Error('Вечерний итог должен быть позже утреннего плана');
 state.options={notifications:options.notifications===true,morning:options.morning,evening:options.evening};
 writeDaily(state);
 return state.options;
});
const openNotifications=new Set();
async function dailyNotifications(){
 if(updateFrozen||dailyDesk.applying||!Notification.isSupported())return;
 const state=readDaily();
 if(!state.options.notifications)return;
 const now=new Date(),date=localDay(now),time=String(now.getHours()).padStart(2,'0')+':'+String(now.getMinutes()).padStart(2,'0');
 const notices=[];
 const requests=pipelineSnapshot(coordinatorRoot).decisions.filter(d=>d.kind!=='sourceError'&&!state.notified['request:'+d.id]);
 for(const d of requests.slice(0,3))notices.push({key:'request:'+d.id,title:'Нужно решение · '+d.projectName,body:d.questions[0]?.question||'Откройте запрос в Project Desk',route:{request:d.id}});
 const period=time>=state.options.evening?'evening':time>=state.options.morning?'morning':null;
 if(period&&!state.notified[period+':'+date])notices.push({key:period+':'+date,title:period==='morning'?'План на сегодня':'Итоги дня',body:'Открыть рабочий день в Project Desk',route:{tab:period==='morning'?'plan':'report'}});
 if(!notices.length)return;
 for(const notice of notices){
   const notification=new Notification({title:notice.title,body:notice.body.slice(0,250),icon:path.join(__dirname,'assets/app.ico')});
   openNotifications.add(notification);
   notification.on('click',()=>{openNotifications.delete(notification);openDesktop(notice.route);});
   notification.on('close',()=>openNotifications.delete(notification));
   notification.show();
   state.notified[notice.key]=now.toISOString();
 }
 state.notified=Object.fromEntries(Object.entries(state.notified).slice(-1000));
 writeDaily(state);
}
handle('projectReopen',root=>{const p=settings.projects.find(p=>p.root===root);if(!p)throw Error('Проект не найден');p.closedAt=null;saveSettings();send('changed',{root});return p;});
handle('projectClose',closePortfolioProject);
handle('codexArchiveList',()=>codexArchive.index());
handle('codexArchiveRead',(id,offset)=>codexArchive.page(id,offset));
let archiveImportJob;
handle('codexArchiveImport',()=>{
 if(archiveImportJob)return archiveImportJob;
 archiveImportJob=(async()=>{const local=await codexArchive.import(process.env.CODEX_HOME||path.join(app.getPath('home'),'.codex'));const client=new Codex(binary());try{await client.connect();const remote=await codexArchive.importClient(client);return {...remote,errors:[...local.errors,...remote.errors]};}finally{client.close();}})().finally(()=>archiveImportJob=null);return archiveImportJob;
});

function openDesktop(route){const {spawn}=require('node:child_process'),env={...process.env,PROJECT_DESK_USER_DATA:dataHome};delete env.ELECTRON_RUN_AS_NODE;delete env.NODE_OPTIONS;const args=app.isPackaged?[]:[__dirname];if(route)args.push('--desk-open='+Buffer.from(JSON.stringify(route)).toString('base64url'));const child=spawn(process.execPath,args,{env,detached:true,windowsHide:true,stdio:'ignore'});child.unref();}
handle('fileResolve',url=>{const parsed=new URL(url),project=[store(coordinatorRoot).project(),...settings.projects].find(p=>p.id===parsed.hostname);if(parsed.protocol!=='projectfile:'||!project)throw Error('Файл недоступен');const target=store(project.root).resolve(decodeURIComponent(parsed.pathname.slice(1))),ext=path.extname(target).toLowerCase(),types={'.html':'text/html; charset=utf-8','.htm':'text/html; charset=utf-8','.txt':'text/plain; charset=utf-8','.md':'text/plain; charset=utf-8','.pdf':'application/pdf'};return {path:target,type:types[ext]};});
handle('serviceStart',()=>({connected:true,pid:process.pid,background:!inProcess}));
handle('serviceStatus',()=>({connected:true,pid:process.pid,background:!inProcess,startAt:serviceStarted,autostart:app.getLoginItemSettings().openAtLogin}));
const serviceStarted=new Date().toISOString();
handle('serviceAutostart',enabled=>{if(!app.isPackaged)throw Error('Автозапуск доступен установленной версии');app.setLoginItemSettings({openAtLogin:!!enabled,args:['--service']});return !!enabled;});
handle('serviceShutdown',()=>{setTimeout(()=>app.quit(),100);return {stopping:true};});

async function inspectActive(staleOnly=false){
 for(const [key,a]of agents)if(a.busy&&(!staleOnly||Date.now()-(a.activity?.at||0)>120000)){
  const root=sessionInfo(key).root,threadId=a.threadId,turnId=a.turnId,entry=await recovery.inspect(root,key);
  if(agents.get(key)!==a||!a.busy||a.threadId!==threadId||a.turnId!==turnId||entry.threadId!==threadId||entry.lastTurn?.id!==turnId)continue;
  if(['completed','failed','interrupted'].includes(entry.lastTurn.status))a.client.receive({method:'turn/completed',params:{threadId,turn:{id:turnId,status:entry.lastTurn.status,...(entry.lastTurn.error?{error:entry.lastTurn.error}:{})}}});
 }
}
function workspaceAction(s,data){const info=sessionInfo(data.session||s.root);if(info.workerId||isCoordinator(s.root))throw Error('Worktree ведёт проектный супервизор');if(data.op==='state')return workspaces.state(s.root);if(data.op==='diff')return workspaces.diff(s.root,data.args.workId);assertProjectOpen(s.root);if(data.op==='extend')return workspaces.extend(s.root,data.args.workId,data.args.paths);if(data.op==='integrate'){reviews.assertAccepted(s.root,data.args.workId);return workspaces.integrate(s.root,data.args.workId);}throw Error('Неизвестная операция');}
handle('memoryState',()=>({...require('./lib/resident-agents.cjs').summary(agents),system:resourceMonitor.snapshot(),sqlite:database.poolStatus()}));
handle('memoryProcessState',()=>require('./lib/process-memory.cjs').measure([process.pid]));
handle('memoryTrim',()=>{let released=0;for(const [key,a] of [...agents])if(require('./lib/resident-agents.cjs').releasable(a,{worker:!!sessionInfo(key).workerId,preparing:chatPreparing.has(key)})){persistFragments(a);disconnectAgent(key,a);released++;}database.trim();return {released,...require('./lib/resident-agents.cjs').summary(agents)};});
handle('updateState',()=>({...updater.status(),supported:app.isPackaged&&!inProcess&&process.platform==='win32'}));
handle('updateCheck',()=>updater.check());
function assertInstalledUpdate(){if(!app.isPackaged||inProcess||process.platform!=='win32')throw Error('Установка обновлений доступна в установленной версии Windows');}
handle('updateBegin',(mode,value)=>{assertInstalledUpdate();return updater.begin(mode,value);});
handle('updatePrepare',version=>{assertInstalledUpdate();return updater.prepare(version);});
handle('updateImportLocal',async()=>{assertInstalledUpdate();updater.assertNoPending();const choice=await dialog.showOpenDialog(win,{title:'Выберите локальный пакет ProjectDesk',filters:[{name:'Пакет обновления',extensions:['json']}],properties:['openFile']});if(choice.canceled)return null;return updater.importLocal(choice.filePaths[0]);});
handle('updatePrepareLocal',version=>{assertInstalledUpdate();return updater.prepareLocal(version);});
handle('updateRollback',id=>{assertInstalledUpdate();return updater.prepareRollback(id);});
handle('updateCancel',id=>updater.cancel(id));
let pendingUpdateApply=null;
handle('updateStartApply',(id,desktopPid)=>{assertInstalledUpdate();if(pendingUpdateApply||updater.busy||updater.readJob(id).state!=='prepared')throw Error('Обновление уже выполняется или не подготовлено');pendingUpdateApply=id;Promise.resolve().then(()=>updater.apply(id,[process.pid,desktopPid],{background:!desktopPid})).then(()=>{send('updateExit',{id,desktopPid});setTimeout(()=>app.quit(),350);},error=>{pendingUpdateApply=null;send('updateApplyFailed',{id,error:error.message});});return {queued:true,id};});
handle('updateApply',async(id,desktopPid)=>{assertInstalledUpdate();const result=await updater.apply(id,[process.pid,desktopPid],{background:!desktopPid});setTimeout(()=>app.quit(),350);return result;});
handle('resultList',root=>{store(root);const projects=isCoordinator(root)?settings.projects.map(p=>p.root):[root];return projects.flatMap(p=>{try{return results.list(p);}catch(error){return [{project:settings.projects.find(item=>item.root===p),error:error.message}];}}).sort((a,b)=>(b.updatedAt||'').localeCompare(a.updatedAt||''));});
handle('resultDetail',(root,id)=>results.detail(root,id));
handle('workspaceConflicts',(root,workId)=>{store(root);return workspaces.conflictView(root,workId);});
function resolveWorkspaceConflict(root,workId,workerId) {
 assertProjectOpen(root);backups.assertWritable(root);pipeline.assertApproved(root,workId);
 const task=workspaces.beginResolution(root,workId,workerId);
 pipeline.resume(root);orchestration.dispatch(root,[task.id]);
 return task;
}
handle('workspaceResolve',resolveWorkspaceConflict);
handle('workspaceCleanupPreview',root=>maintenance.preview(root));
handle('workspaceCleanupApply',(root,token)=>maintenance.clean(root,token));
handle('connectionHealthList',async(root,refresh=false)=>{store(root);if(refresh)await refreshHealthConfigs();return connectionHealth.list(root);});
handle('connectionHealthCheck',(root,id)=>{store(root);return connectionHealth.check(root,id);});
handle('connectionHealthExport',async root=>{store(root);const r=await dialog.showSaveDialog(win,{title:'Сохранить отчёт о подключениях',defaultPath:'ProjectDesk-connections.json',filters:[{name:'JSON',extensions:['json']}]});if(r.canceled)return false;atomic(r.filePath,connectionHealth.export(root));return true;});
handle('briefList',(root,filter)=>store(root).briefList(filter));
handle('briefSave',(root,data)=>store(root).briefSave(data,'user'));
handle('briefVerify',(root,p,hash)=>store(root).briefVerify(p,hash));
handle('taskOverview',(filter={})=>{const view=require('./lib/task-status.cjs'),rows=[],errors=[];for(const p of settings.projects)try{rows.push(...view.projectTasks(p,store(p.root).taskSummaries(),orchestration.snapshot(p.root),{runs:reviews.state(p.root).runs,activity:id=>agents.get(sessionKey(p.root,id))?.activity?.at}));}catch(e){errors.push({projectId:p.id,project:p.name,error:e.message});}return {...view.page(rows,filter),errors};});
handle('runtimeOverview',()=>({service:{pid:process.pid,background:!inProcess},budget:settings.globalMaxAgents||4,projects:settings.projects.map(p=>{
 const flow=pipeline.state(p.root),queue=orchestration.state(p.root),runtime=json(store(p.root).resolve('chats/runtime.json'),{});
 const summary=require('./lib/portfolio-summary.cjs').summarize(p,flow,queue,runtime,agents.get(p.root)?.activity?.text);
 return {id:p.id,name:p.name,closedAt:p.closedAt||null,root:p.root,priority:settings.projectPriorities?.[p.root]||2,
 workflowMode:settings.workflowModes?.[p.root]||'strict',sharedContextRoot:settings.sharedContextLinks?.[p.root]||'',
 runtime:summary.runtime,activity:summary.activity,isolation:settings.workspaceIsolation?.[p.root]!==false,recovery:recovery.state(p.root),
 workspaces:{goals:workspaces.state(p.root).goals.map(g=>({workId:g.workId,status:g.status,archivedAt:g.archivedAt||null}))},
 queue:{...summary.team,reviewError:queue.reviewError||null,pipeline:{decisions:summary.pipeline.decisions,suspended:flow.suspended}},database:store(p.root).databaseStatus({verify:false})};
})}));
function configureRuntime(root,options){if(root){store(root);if(options.sharedContextRoot!==undefined){if(projectBusy(root))throw Error('Сначала остановите исполнителей проекта');settings.sharedContextLinks=require('./lib/shared-context.cjs').configure(root,options.sharedContextRoot,settings.sharedContextLinks||{},settings.projects);}if(options.workflowMode!==undefined){if(!['light','standard','strict'].includes(options.workflowMode))throw Error('Неизвестный режим разработки');if(projectBusy(root))throw Error('Сначала остановите исполнителей проекта');settings.workflowModes??={};settings.workflowModes[root]=options.workflowMode;}if(options.priority!==undefined){if(!Number.isInteger(options.priority)||options.priority<1||options.priority>4)throw Error('Приоритет: 1–4');settings.projectPriorities??={};settings.projectPriorities[root]=options.priority;}if(options.isolation!==undefined){if(projectBusy(root))throw Error('Сначала остановите проект');settings.workspaceIsolation??={};settings.workspaceIsolation[root]=!!options.isolation;}}if(options.globalMaxAgents!==undefined){if(!Number.isInteger(options.globalMaxAgents)||options.globalMaxAgents<1||options.globalMaxAgents>16)throw Error('Лимит агентов: 1–16');settings.globalMaxAgents=options.globalMaxAgents;}saveSettings();send('orchestration',{root});return true;}
handle('runtimeConfigure',configureRuntime);
handle('recoveryInspect',async(root,workerId)=>{store(root).databaseStatus();return recovery.inspect(root,workerId?sessionKey(root,workerId):root);});
function reviewedTransferPreview(root,workId){
 store(root);assertProjectOpen(root);
 const {plan}=reviews.assertReady(root,workId),scope=reviews.scope(root,plan);
 const preview=workspaces.transferPreview(root,workId);
 for(const file of preview.files)file.reviewed=!file.outsideWorkspace&&scope.some(p=>p==='.'||file.path===p||file.path.startsWith(p+'/'));
 return preview;
}
handle('reviewTransferPreview',reviewedTransferPreview);
handle('reviewTransferApply',(root,workId,paths,token,summary)=>{
 store(root);assertProjectOpen(root);backups.assertWritable(root);
 if(!Array.isArray(paths)||!paths.length)throw Error('Выберите файлы');
 const goal=workspaces.goal(root,workId),last=goal?.lastTransfer;
 if(last&&typeof token==='string'&&last.token===token&&last.commit===goal.integratedCommit&&JSON.stringify([...last.paths].sort())===JSON.stringify([...paths].sort())){
  reviews.assertAccepted(root,workId);workspaces.assertIntegrated(root,workId);return {accepted:true,integrated:true,commit:last.commit};
 }
 const preview=reviewedTransferPreview(root,workId);
 if(paths.some(p=>!preview.files.some(f=>f.path===p&&f.reviewed)))throw Error('Выбран файл вне области независимого ревью');
 workspaces.selectedTransfer(root,workId,paths,token);
 const acceptance=reviews.accept(root,workId,summary);
 if(!acceptance.accepted)return acceptance;
 return {...acceptance,...workspaces.integrate(root,workId,{selection:{paths,token}})};
});
handle('workspaceDiff',(root,workId)=>{store(root);return workspaces.diff(root,workId);});
handle('workspaceIntegrate',(root,workId)=>{store(root);reviews.assertAccepted(root,workId);return workspaces.integrate(root,workId);});
function codebaseIdle(root){store(root);codebases.recover(root);backups.assertWritable(root);if(projectBusy(root)||builds.active.has(root)||backups.jobs.has(root)||maintenance?.busy.has(root)||orchestration.state(root).jobs.some(j=>['running','starting','queued','cancelling'].includes(j.status)))throw Error('Сначала приостановите очередь проекта и дождитесь завершения активных операций');}
handle('codebaseState',root=>{store(root);return codebases.state(root,{inspect:true});});
handle('codebaseAttach',async root=>{codebaseIdle(root);const selected=await dialog.showOpenDialog(win,{title:'Выберите общую кодовую базу Git',properties:['openDirectory']});if(selected.canceled)return null;codebaseIdle(root);const result=await codebases.attach(root,selected.filePaths[0]);const owner=settings.projects.find(p=>p.root!==root&&!p.closedAt&&codebases.state(p.root)?.id===result.id);if(owner&&!settings.sharedContextLinks?.[root]&&!require('./lib/shared-context.cjs').chain(owner.root,settings.sharedContextLinks||{},settings.projects).some(p=>p.root===root)){settings.sharedContextLinks=require('./lib/shared-context.cjs').configure(root,owner.root,settings.sharedContextLinks||{},settings.projects);saveSettings();}return result;});
handle('codebaseSync',root=>{codebaseIdle(root);return codebases.sync(root);});
handle('codebasePropose',(root,workId)=>{codebaseIdle(root);reviews.assertAccepted(root,workId);return codebases.propose(root,workId,workspaces.codebaseChanges(root,workId));});
handle('codebaseIntegrate',(root,id)=>{codebaseIdle(root);return codebases.integrate(root,id,workId=>reviews.assertAccepted(root,workId));});
