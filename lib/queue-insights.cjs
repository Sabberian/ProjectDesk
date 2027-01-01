'use strict';
const {createHash}=require('node:crypto');
function requirements(task){
 const {revision,status,updatedAt,firstCompletedAt,...inputs}=task;
 return createHash('sha256').update(JSON.stringify(inputs)).digest('hex');
}
function rule(t){
 return 'Версия требований '+requirements(t)+'. Сверь requirementsVersion в task_read. Смена статуса сама по себе меняет revision и не требует остановки при прежней версии требований и разрешений. При изменении требований заново проверь область и комментарии. Для любой записи перечитай актуальную revision. Паузы, отмена и отозванные разрешения обязательны.';
}
// Dependency-only lower bound. Never promise a finish time for unknown durations.
function outlook(tasks,jobs,flow={}){
 const works=new Map((flow.works||[]).map(w=>[w.id,w]));
 const decisions=new Set((flow.decisions||[]).filter(d=>d.status==='open'||d.answerDelivery?.status==='unknown').map(d=>d.workId||null));
 const held=[];
 function wait(t){
  if(decisions.has(null)||decisions.has(t.workId))return 'Ожидается решение';
  const w=works.get(t.workId);
  if(!w)return;
  if(w.status!=='active')return 'Направление не активно';
  if(w.remediationTaskId===t.id)return;
  if(w.waitForReply||w.scopeWait||w.resultWaits?.length||w.reviewHold)
   return w.remediationTaskId?'Зависимость · '+w.remediationTaskId.slice(0,8):'Ожидается результат или ответ';
 }
 const open=tasks.filter(t=>!['done','cancelled','superseded'].includes(t.status));
 const all=new Map(tasks.map(t=>[t.id,t])),queue=new Map(),sample=new Map();
 for(const j of jobs){
  if(['queued','running','starting','waiting','paused'].includes(j.status))queue.set(j.taskId,j);
  if(j.status!=='done'||!Number.isSafeInteger(j.elapsedMs)||j.elapsedMs<=0)continue;
  const type=all.get(j.taskId)?.type||'task';
  if(!sample.has(type))sample.set(type,[]);
  sample.get(type).push(j.elapsedMs);
 }
 const rows=new Map(),seen=new Set(),ready=[];
 function visit(t){
  if(rows.has(t.id))return rows.get(t.id);
  if(seen.has(t.id)||seen.size>256)return {depth:0,ms:null,invalid:true};
  seen.add(t.id);
  const blockers=(t.dependsOn||[]).map(id=>all.get(id)).filter(d=>d?.status!=='done');
  const before=blockers.map(d=>!d||['cancelled','superseded'].includes(d.status)?{depth:0,ms:null,invalid:true}:visit(d));
  const history=sample.get(t.type||'task')||[];
  const median=history.length>=3?history.slice(-31).sort((a,b)=>a-b)[Math.floor(Math.min(31,history.length)/2)]:null;
  const invalid=before.some(x=>x.invalid);
  const ms=median&&before.every(x=>x.ms!=null)?median+Math.max(0,...before.map(x=>x.ms)):null;
  const previous=before.sort((a,b)=>ms!=null?b.ms-a.ms:b.depth-a.depth)[0];
  const job=queue.get(t.id);
  const row={id:t.id,title:t.title,depth:1+(previous?.depth||0),ms,invalid,previous:previous?.id,status:job?.status||t.status,reason:job?.reason||null};
  if(!blockers.length&&t.status==='planned'&&(!job||job.status==='queued'&&!job.reason)){
   const reason=wait(t);
   if(reason){held.push({id:t.id,title:t.title,reason});row.reason=reason;}
   else ready.push(t.title);
  }
  rows.set(t.id,row);seen.delete(t.id);return row;
 }
 const list=open.map(visit),timed=list.length>0&&list.every(x=>x.ms!=null);
 let current=list.sort((a,b)=>timed?b.ms-a.ms:b.depth-a.depth)[0];
 const chain=[],ms=timed?current.ms:null;
 while(current&&chain.length<256){chain.unshift({title:current.title,status:current.status,reason:current.reason});current=rows.get(current.previous);}
 return {held:held.slice(0,10),heldCount:held.length,closedIds:tasks.filter(t=>['done','cancelled','superseded'].includes(t.status)).map(t=>t.id),openCount:open.length,chain,ms,ready:ready.slice(0,5),invalid:list.filter(x=>x.invalid).length};
}
module.exports={requirements,rule,outlook};

function pathWeights(tasks){
 const children=new Map(),lengths=new Map();
 for(const t of tasks)if(!['done','cancelled','superseded'].includes(t.status))for(const id of t.dependsOn||[]){
  if(!children.has(id))children.set(id,[]);
  children.get(id).push(t.id);
 }
 function visit(id,depth){
  if(lengths.has(id))return lengths.get(id);
  if(depth>256)return 0;
  lengths.set(id,0);
  let length=0;
  for(const next of children.get(id)||[])length=Math.max(length,1+visit(next,depth+1));
  lengths.set(id,length);return length;
 }
 for(const id of children.keys())visit(id,0);
 return lengths;
}
module.exports.pathWeights=pathWeights;
