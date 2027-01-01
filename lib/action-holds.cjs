'use strict';
const fs=require('node:fs'),path=require('node:path');
const {hash}=require('./runner-receipts.cjs');
const {atomic}=require('./store.cjs');
const boot=require('node:crypto').randomUUID();
function holds(home,projectId){
 if(!projectId)throw Error('Не указан проект');
 const file=path.join(home,'action-holds',hash(projectId)+'.json');
 function read(){return fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')).map(row=>row.boot!==boot&&['pending','running'].includes(row.status)?{...row,status:row.status==='pending'?'permission_unavailable':'execution_unconfirmed'}:row):[];}
 function set(row){
  const rows=read().filter(x=>x.key!==row.key);
  if(row.status!=='completed')rows.push({...row,updatedAt:new Date().toISOString()});
  atomic(file,rows);
 }
 function begin(event,command,scope){
  const key=hash([projectId,event.workId,event.taskId,event.commandHash]);
  const prev=read().find(x=>x.key===key);
  if(prev&&prev.status!=='retry'&&prev.status!=='completed')throw Error('Повтор команды остановлен. Инструменты → Локальные команды: '+prev.status+' / '+prev.actionId);
  const row={key,boot,actionId:event.actionId,taskId:event.taskId,workId:event.workId,commandHash:event.commandHash,program:path.basename(command.file),binary:command.sha256,cwd:scope,status:'pending'};
  set(row);
  return status=>{
   if(read().find(r=>r.key===key)?.actionId!==row.actionId)throw Error('Состояние локального запроса изменилось');
   row.status=status;
   set(row);
  };
 }
 function resolve(actionId,action,evidence){
  const row=read().find(r=>r.actionId===actionId);
  if(!row||!['permission_timeout','permission_unavailable','declined','execution_unconfirmed','cancelled'].includes(row.status))throw Error('Ожидание уже изменилось');
  if(action==='retry'&&row.status!=='execution_unconfirmed')set({...row,status:'retry'});
  else if(action==='evidence'&&evidence?.path&&/^[a-f0-9]{64}$/.test(evidence.sha256))set({...row,status:'superseded',evidence});
  else throw Error('Сначала сверьте результат команды');
 }
 return {begin,resolve,open:()=>read().filter(r=>!['completed','superseded','retry'].includes(r.status))};
}
module.exports={holds};
