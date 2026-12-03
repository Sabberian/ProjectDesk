// Optional diagnostics. Never authorizes, retries, or changes an RPC.
const fs=require('node:fs'),path=require('node:path');
const {randomUUID,randomBytes,createHmac}=require('node:crypto');
const knownKeys=new Set(['type','properties','required','title','description','enum','enumNames','default','minimum','maximum','minLength','maxLength','metadata','_meta','content','action']);
function structure(value,depth=0){
  if(value===null)return 'null';
  if(depth>=5)return Array.isArray(value)?'array':typeof value;
  if(Array.isArray(value))return {type:'array',items:value.slice(0,24).map(v=>structure(v,depth+1)),truncated:value.length>24};
  if(typeof value==='object')return {type:'object',fields:Object.entries(value).slice(0,24).map(([k,v],i)=>({name:knownKeys.has(k)?k:'field'+i,shape:structure(v,depth+1)})),truncated:Object.keys(value).length>24};
  return typeof value;
}
function createTrace({write,enabled=false,maxBytes=1048576,maxEvents=1000}={}){
  const salt=randomBytes(32);let bytes=0,count=0,stopped=!enabled;
  const alias=value=>value==null?null:createHmac('sha256',salt).update(typeof value+':'+String(value)).digest('hex').slice(0,24);
  function event(connectionId,state,request,correlationId,result){
    if(stopped)return;
    try{
      if(!['received','presented','explicit-answer','write','resolved','disconnect','rejected'].includes(state))return;
      const p=request?.params||{};
      const row={timestamp:new Date().toISOString(),connectionId,correlationId,state,
        method:'mcpServer/elicitation/request',requestId:alias(request?.id),threadId:alias(p.threadId),turnId:alias(p.turnId),
        mode:['form','openai/form','openaiForm','url'].includes(p.mode)?p.mode:'unknown',
        schema:structure(p.requestedSchema),metadata:structure(p._meta??p.metadata),
        action:['accept','decline','cancel'].includes(result?.action)?result.action:null,content:structure(result?.content)};
      const line=JSON.stringify(row)+'\n',size=Buffer.byteLength(line);
      if(count>=Math.min(maxEvents,1000)||bytes+size>Math.min(maxBytes,1048576)){stopped=true;return;}
      write(line);bytes+=size;count++;
    }catch{stopped=true;}
  }
  function connection(){
    const connectionId=randomUUID(),requests=new Map();
    return {
      received(request){if(stopped)return;try{const entry={request,correlationId:randomUUID()};requests.set(request.id,entry);event(connectionId,'received',request,entry.correlationId);}catch{stopped=true;}},
      record(state,id,result){if(stopped)return;try{const entry=requests.get(id);if(entry)event(connectionId,state,entry.request,entry.correlationId,result);if(state==='resolved')requests.delete(id);}catch{stopped=true;}},
      disconnect(){for(const id of requests.keys())this.record('disconnect',id);requests.clear();}
    };
  }
  return {connection,stats:()=>({bytes,count,stopped})};
}
let singleton;
function diagnosticTrace(){
  if(singleton)return singleton;
  try{
    const home=process.env.PROJECT_DESK_USER_DATA;
    if(process.env.PROJECT_DESK_CONSENT_TRACE!=='1'||!home||!path.isAbsolute(home)||
      fs.readFileSync(path.join(home,'.consent-diagnostic-profile'),'utf8')!=='isolated-consent-diagnostics\n')return null;
    const file=path.join(home,'consent-trace-'+randomUUID()+'.jsonl');
    const fd=fs.openSync(file,'wx');
    singleton=createTrace({enabled:true,write:line=>fs.writeSync(fd,line)});
    process.once('exit',()=>{try{fs.closeSync(fd);}catch{}});
    return singleton;
  }catch{return null;}
}
module.exports={structure,createTrace,diagnosticTrace};
