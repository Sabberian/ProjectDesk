/* Integration fixture: scripted Codex responses exercise the real Project Desk MCP server. */
const fs=require('node:fs'),readline=require('node:readline'),{randomUUID}=require('node:crypto');
const {Client}=require('@modelcontextprotocol/sdk/client/index.js');
const {StdioClientTransport}=require('@modelcontextprotocol/sdk/client/stdio.js');
const send=value=>process.stdout.write(JSON.stringify(value)+'\n');
const notify=(method,params)=>send({method,params});
const control=()=>{try{return JSON.parse(fs.readFileSync(process.env.DESK_PIPELINE_CONTROL,'utf8'));}catch{return {};}};
const log=value=>fs.appendFileSync(process.env.DESK_PIPELINE_LOG,JSON.stringify(value)+'\n');
let thread,turn,taskId,reviewId,config,client,workerRuns=0,rootHeld=false,asked=false,answerSeen=false,busy=false;

async function tool(name,args={}){
 if(!client){
  client=new Client({name:'pipeline-fixture',version:'1'});
  await client.connect(new StdioClientTransport({command:process.execPath,args:config.args,env:{...process.env,...config.env,ELECTRON_RUN_AS_NODE:'1'},stderr:'pipe'}));
  const context=await client.callTool({name:'project_context',arguments:{}});
  if(context.isError)throw Error(context.content[0].text);
 }
 const result=await client.callTool({name,arguments:args});
 if(result.isError)throw Error(name+': '+result.content.map(c=>c.text||'').join(''));
 return JSON.parse(result.content.find(c=>c.type==='text').text);
}
function complete(text){
 if(text)notify('item/completed',{threadId:thread,item:{id:randomUUID(),type:'agentMessage',text}});
 notify('turn/completed',{threadId:thread,turn:{id:turn,status:'completed'}});
 turn=null;
}
async function supervisor(text){
 let state=await tool('work_state');
 if(!state.works.length){
  for(const title of ['Инвентарь','Настройки игры']){
   const work=await tool('work_create',{title,goal:'Создать '+title+' с проверяемыми критериями приёмки.',kind:'code'});
   for(const file of ['spec.md','plan.md'])await tool('spec_write',{workId:work.id,file,text:'# '+title+'\n\nПроверяемое поведение, ограничения, критерии приёмки и технический план реализации. '.repeat(3),expectedHash:null});
   await tool('decision_request',{workId:work.id,kind:'plan',question:'Утвердить план «'+title+'»?',context:'Спецификация и план доступны в карточке направления.'});
  }
  rootHeld=true;log({event:'plans_ready'});return;
 }
 log({event:'supervisor_input',text});
 for(const job of state.jobs){
  const history=await tool('team_history',{workerId:job.id,limit:40});
  log({event:'supervisor_history',roles:history.entries.map(message=>({role:message.role,text:message.text.slice(-1200)}))});
 }
 const work=state.works[0];
 if(work.phase==='tasks'){
  const task=await tool('task_save',{title:'Реализация инвентаря',workId:work.id,description:'Реализовать по утверждённой спецификации.',execution:{writePaths:['files/inventory'],memoryMB:256,cpu:1}});
  await tool('work_update',{workId:work.id,phase:'implement',status:'active'});
  await tool('team_dispatch',{taskIds:[task.id]});
  log({event:'worker_dispatched',taskId:task.id,workId:work.id});
 }
 state=await tool('work_state');
 const jobs=state.jobs.filter(job=>job.workId===work.id);
 if(work.status!=='done'&&jobs.length&&jobs.every(job=>job.status==='done')){
  const review=await tool('review_state');
  if(!review.plans.some(p=>p.workId===work.id)){
   await tool('review_plan',{workId:work.id,paths:['files/inventory'],criteria:'Read fixture artifact and validate acceptance criteria.',roles:['code','requirements'],reasons:{integration:'Fixture has a standalone text artifact, no component integration',ux:'No interface changes',domain:'No specialist domain changes'}});
   await tool('review_start',{workId:work.id});complete('Назначены независимые проверки.');return;
  }
  await tool('review_accept',{workId:work.id,summary:'Independent code and requirements reviewers passed.'});
  await tool('spec_write',{workId:work.id,file:'review.md',text:'# Review\n\nПроверены результат, критерии приёмки и отчёт исполнителя. Замечаний к этой тестовой реализации нет. '.repeat(2),expectedHash:null});
  await tool('work_update',{workId:work.id,phase:'done',status:'done',summary:'Инвентарь принят супервизором; отчёт и ревью записаны.'});
  log({event:'work_accepted'});
 }
 complete('Обработал события общего чата. Продолжаю независимые направления; необходимые решения находятся в панели запросов.');
}
readline.createInterface({input:process.stdin}).on('line',async line=>{
 const message=JSON.parse(line),p=message.params||{},respond=result=>send({id:message.id,result});
 if(!message.method&&String(message.id).startsWith('question-')){
  answerSeen=true;log({event:'native_answer',result:message.result});return;
 }
 try{
  switch(message.method){
   case 'initialize':respond({});break;
   case 'account/read':respond({account:{type:'chatgpt',planType:'pro'}});break;
   case 'account/rateLimits/read':respond({rateLimits:{primary:{usedPercent:20,windowDurationMins:300}}});break;
   case 'config/read':respond({config:{mcp_servers:{}}});break;
   case 'model/list':respond({data:[{model:'fixture',displayName:'Test Codex',isDefault:true,defaultReasoningEffort:'medium',supportedReasoningEfforts:[{reasoningEffort:'medium'}],serviceTiers:[]}],nextCursor:null});break;
   case 'thread/start':case 'thread/resume':
    if(message.method==='thread/resume'&&p.excludeTurns!==true)throw Error('Resume must exclude historical turns');
    thread=p.threadId||randomUUID();reviewId=p.developerInstructions.match(/reviewId=([a-f0-9-]{36})/)?.[1];taskId=p.developerInstructions.match(/Твоя задача: ([a-f0-9-]{36})/)?.[1];config=p.config.mcp_servers.project_desk;respond({thread:{id:thread}});break;
   case 'turn/start':
    turn=randomUUID();asked=false;answerSeen=false;respond({turn:{id:turn}});
    notify('turn/started',{threadId:thread,turn:{id:turn}});
    if(reviewId){
     const state=await tool('review_state'),run=state.runs[0];
     await tool('review_submit',{reviewId:run.id,verdict:'pass',summary:'Independently inspected fixture artifact against its approved acceptance criteria.',checks:[{description:'Fixture result matches plan',status:'pass',evidence:'Read files/inventory/result.txt'}],evidence:[{kind:'inspection',description:'Existing result artifact',path:'files/inventory/result.txt'}],findings:[],resolutions:[]});complete('Независимое ревью пройдено.');
    }else if(taskId){
     workerRuns++;busy=true;try{const assigned=await tool('task_read',{taskId});if(assigned.status==='done')workerRuns=Math.max(workerRuns,2);}finally{busy=false;}
     if(workerRuns>1){complete('Объяснение алгоритма: данные проверяются, затем сохраняются в результат. Уточнение пользователя учтено.');}
    }else await supervisor(p.input[0].text);
    break;
   case 'turn/interrupt':
    respond({});notify('turn/completed',{threadId:thread,turn:{id:turn,status:'interrupted'}});turn=null;break;
  }
 }catch(error){log({event:'fixture_error',message:error.message});notify('error',{threadId:thread,error:{message:error.message}});if(turn){notify('turn/completed',{threadId:thread,turn:{id:turn,status:'failed',error:{message:error.message}}});turn=null;}}
});
setInterval(async()=>{
 if(!turn||busy)return;
 const state=control();
 if(rootHeld&&state.releaseSupervisor){rootHeld=false;complete('Два плана подготовлены. Решения показаны в интерфейсе.');return;}
 if(reviewId||!taskId||workerRuns>1)return;
 busy=true;
 try{
  if(state.question&&!asked){
   asked=true;send({id:'question-'+turn,method:'item/tool/requestUserInput',params:{threadId:thread,questions:[{id:'choice',question:'Какой вариант результата выбрать?',options:[{label:'Первый вариант'},{label:'Второй вариант'}]}]}});
  }
  if(state.finishWorker&&answerSeen){
   const task=await tool('task_read',{taskId});
   await tool('artifact_write',{path:'files/inventory/result.txt',content:'Verified fixture result',encoding:'utf8'});
   await tool('spec_write',{workId:task.workId,file:'report.md',text:'# Report\n\nРеализация завершена, результат проверен. Сохранён артефакт files/inventory/result.txt; критерии приёмки выполнены. '.repeat(2),expectedHash:null});
   await tool('task_save',{id:taskId,revision:task.revision,status:'done'});
   complete('Результат реализации сохранён. Проверки и отчёт готовы к ревью.');
  }
 }catch(error){log({event:'fixture_error',message:error.message});}
 finally{busy=false;}
},50);
