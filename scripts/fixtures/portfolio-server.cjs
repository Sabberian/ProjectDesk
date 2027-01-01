const fs=require('node:fs'),readline=require('node:readline'),{randomUUID}=require('node:crypto');
let env,thread,central=false;
const out=m=>process.stdout.write(JSON.stringify(m)+'\n');
async function bridge(action,extra={}){const r=await fetch(env.PROJECT_DESK_BRIDGE,{method:'POST',headers:{authorization:'Bearer '+env.PROJECT_DESK_BRIDGE_TOKEN,'content-type':'application/json'},body:JSON.stringify({root:env.PROJECT_DESK_SESSION,session:env.PROJECT_DESK_SESSION,action,...extra})});const v=await r.json();if(!v.ok)throw Error(v.error);return v.value;}
readline.createInterface({input:process.stdin}).on('line',async line=>{let m;try{m=JSON.parse(line);}catch{return;}if(m.id===undefined)return;const p=m.params||{},reply=result=>out({id:m.id,result});
try{switch(m.method){
case 'initialize':reply({});break;
case 'model/list':reply({data:[{model:'test',displayName:'Test',isDefault:true,defaultReasoningEffort:'medium',supportedReasoningEfforts:[{reasoningEffort:'medium'}]}],nextCursor:null});break;
case 'config/read':reply({config:{mcp_servers:{}}});break;
case 'account/read':reply({account:{type:'chatgpt',planType:'pro'}});break;
case 'account/rateLimits/read':reply({rateLimits:{primary:{usedPercent:20,windowDurationMins:300}}});break;
case 'thread/start':case 'thread/resume':env=p.config.mcp_servers.project_desk.env;central=p.developerInstructions.includes('Ты ОБЩИЙ');thread=p.threadId||randomUUID();reply({thread:{id:thread}});break;
case 'turn/start':{const turn=randomUUID(),text=p.input[0].text;reply({turn:{id:turn}});out({method:'turn/started',params:{threadId:thread,turn:{id:turn}}});setTimeout(async()=>{try{
 if(central&&/^(?:\[user\] )?Распредели задачи между game и test$/m.test(text)){const state=await bridge('portfolio',{args:{op:'state'}});for(const project of state.projects){await bridge('portfolio',{args:{op:'history',projectId:project.id}});await bridge('portfolio',{args:{op:'message',projectId:project.id,text:'Нужен выбор для '+project.name}});}}
 if(central&&/^(?:\[user\] )?Lifecycle-(create|remove|reopen)$/m.test(text)){
  const state=await bridge('portfolio',{args:{op:'state'}}),op=text.match(/Lifecycle-(create|remove|reopen)/)[1];
  const projectId=state.projects.find(p=>p.name===(op==='remove'?'Trial':'game')).id;
  await bridge('portfolio',{args:{op,projectId,name:'Trial',description:'UI trial',reason:'Check lifecycle'}});
 }
 if(central&&text.includes('Закрой game')){const state=await bridge('portfolio',{args:{op:'state'}});await bridge('portfolio',{args:{op:'close',projectId:state.projects.find(p=>p.name==='game').id}});}
 if(!central&&text.includes('Нужен выбор'))await bridge('decisionRequest',{args:{question:'Вариант для '+(env.PROJECT_DESK_SESSION.includes('game')?'game':'test')+'?',options:[{label:'Первый'},{label:'Второй'}]}});
 out({method:'item/completed',params:{threadId:thread,item:{id:randomUUID(),type:'agentMessage',text:central?'Супервизоры получили задачи; запросы доступны в панели.':'Контрольная точка проекта сохранена.'}}});out({method:'turn/completed',params:{threadId:thread,turn:{id:turn,status:'completed'}}});
}catch(error){out({method:'turn/completed',params:{threadId:thread,turn:{id:turn,status:'failed',error:{message:error.message}}}});}},60);break;}
case 'turn/interrupt':reply({});break;
default:reply({});
}}catch(error){out({id:m.id,error:{message:error.message}});}});

