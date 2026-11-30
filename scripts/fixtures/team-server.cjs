/* Deterministic local app-server fixture. It never contacts a model. */
const fs=require('node:fs'),readline=require('node:readline'),{randomUUID}=require('node:crypto');
const {Store}=require('../../lib/store.cjs');
const send=value=>process.stdout.write(JSON.stringify(value)+'\n');
const notify=(method,params)=>send({method,params});
const control=()=>{try{return JSON.parse(fs.readFileSync(process.env.DESK_TEAM_CONTROL,'utf8'));}catch{return {};}};
let thread,turn,taskId,bridgeEnv,lastAction,busy=false;
readline.createInterface({input:process.stdin}).on('line',line=>{
  const message=JSON.parse(line),p=message.params||{};
  const respond=result=>send({id:message.id,result});
  if(!message.method&&String(message.id).startsWith('question-')){
    fs.appendFileSync(process.env.DESK_TEAM_LOG,JSON.stringify({taskId,answer:message.result})+'\n');
    notify('turn/completed',{threadId:thread,turn:{id:turn,status:'completed'}});turn=null;return;
  }
  switch(message.method){
    case 'initialize':respond({});break;
    case 'model/list':respond({data:[{model:'test-ui',displayName:'Codex · тест',isDefault:true,defaultReasoningEffort:'medium',supportedReasoningEfforts:[{reasoningEffort:'medium'}],serviceTiers:[]}],nextCursor:null});break;
    case 'config/read':respond({config:{mcp_servers:{}}});break;
    case 'account/read':respond({account:{type:'chatgpt',planType:'pro'}});break;
    case 'account/rateLimits/read':respond({rateLimits:{primary:{usedPercent:20,windowDurationMins:300}}});break;
    case 'thread/start':case 'thread/resume':
      thread=p.threadId||randomUUID();
      taskId=p.developerInstructions.match(/Твоя задача: ([a-f0-9-]{36})/)?.[1];
      bridgeEnv=p.config.mcp_servers.project_desk.env;
      respond({thread:{id:thread}});break;
    case 'turn/start':
      turn=randomUUID();lastAction=null;respond({turn:{id:turn}});
      fs.appendFileSync(process.env.DESK_TEAM_LOG,JSON.stringify({taskId,thread,input:p.input?.[0]?.text})+'\n');
      notify('turn/started',{threadId:thread,turn:{id:turn}});
      notify('item/started',{threadId:thread,item:{type:'mcpToolCall',server:'project_desk',tool:taskId?'task_read':'team_state'}});
      if(!taskId)setTimeout(()=>{if(turn){notify('turn/completed',{threadId:thread,turn:{id:turn,status:'completed'}});turn=null;}},100);
      break;
    case 'turn/interrupt':
      respond({});notify('turn/completed',{threadId:thread,turn:{id:turn,status:'interrupted'}});turn=null;break;
  }
});
setInterval(async()=>{
  if(!turn||!taskId||busy)return;
  const action=control()[taskId];
  if(!action||action===lastAction)return;
  lastAction=action;busy=true;
  try{
    if(action==='question'){
      send({id:'question-'+turn,method:'item/tool/requestUserInput',params:{threadId:thread,questions:[{id:'choice',question:'Какой вариант?',options:[{label:'Первый'},{label:'Второй'}]}]}});
    }
    if(action==='long-answer'||action==='continue-answer'){
      const delta=(action==='long-answer'?'Ответ исполнителя.':'Продолжение ответа.')+'\n\n'+'Потоковый абзац.\n\n'.repeat(35);
      notify('item/agentMessage/delta',{threadId:thread,itemId:'worker-stream',delta});
    }
    if(action==='complete'){
      const root=bridgeEnv.PROJECT_DESK_SESSION.split('::worker:')[0],store=new Store(root),task=store.task(taskId);
      const response=await fetch(bridgeEnv.PROJECT_DESK_BRIDGE,{method:'POST',headers:{Authorization:'Bearer '+bridgeEnv.PROJECT_DESK_BRIDGE_TOKEN,'Content-Type':'application/json'},body:JSON.stringify({root,session:bridgeEnv.PROJECT_DESK_SESSION,action:'agentMutation',tool:'task_save',args:{id:taskId,revision:task.revision,status:'done'}})});
      const result=await response.json();if(!result.ok)throw Error(result.error);
      notify('item/completed',{threadId:thread,item:{id:randomUUID(),type:'agentMessage',text:'Проверенный результат задачи '+taskId}});
      notify('turn/completed',{threadId:thread,turn:{id:turn,status:'completed'}});turn=null;
    }
  }catch(error){notify('error',{threadId:thread,error:{message:error.message}});}
  finally{busy=false;}
},40);
