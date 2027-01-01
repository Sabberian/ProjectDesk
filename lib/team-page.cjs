'use strict';
const {advise}=require('./team-yield.cjs');
const active=new Set(['running','starting','cancelling']);
const rank=s=>active.has(s)?0:['failed','paused','waiting'].includes(s)?1:s==='queued'?2:3;
function excerpt(text,n){
 if(typeof text!=='string')return '';
 return text.length<=n?text:text.slice(0,n-1)+'…';
}
function teamPage(state,{offset=0,limit=10,workerId,taskId,workId,status}={},detail=()=>({})){
 if(!Number.isSafeInteger(offset)||offset<0||!Number.isInteger(limit)||limit<1||limit>12)throw Error('Размер страницы от 1 до 12');
 for(const id of [workerId,taskId,workId,status])if(id!==undefined&&(typeof id!=='string'||!id||id.length>100))throw Error('Некорректный фильтр');
 const counts={},all=state.jobs,selected=[];
 for(const j of all){
  counts[j.status]=(counts[j.status]||0)+1;
  if((workerId&&j.id!==workerId)||(taskId&&j.taskId!==taskId)||(workId&&j.workId!==workId)||(status&&j.status!==status))continue;
  selected.push(j);
 }
 const recent=(a,b)=>String(b.updatedAt||b.createdAt).localeCompare(String(a.updatedAt||a.createdAt))||a.id.localeCompare(b.id);
 // Include failures at the top even if hundreds of other workers are waiting.
 selected.sort((a,b)=>rank(a.status)-rank(b.status)||recent(a,b));
 // Keep room for queued work when the history includes old failures.
 const hot=selected.filter(j=>rank(j.status)===1);
 const tail=new Set(hot.slice(3));
 if(tail.size)selected.sort((a,b)=>(tail.has(a)?2.5:rank(a.status))-(tail.has(b)?2.5:rank(b.status)));
 const page=selected.slice(offset,offset+limit);
 const jobs=page.map(j=>{
   const info=detail(j),text=info.lastMessage||'';
   return {...(j.followUp||j.status==='done'?{discussionOnly:true}:{}),modelChoice:j.modelChoice,id:j.id,taskId:j.taskId,workId:j.workId,reviewId:j.reviewId,status:j.status,title:excerpt(j.title,155),
     reason:excerpt(j.reason,360),...(j.turnHealth?{turnHealth:require('./turn-health.cjs').report(j)}:{}),updatedAt:j.updatedAt||j.createdAt,attempt:j.attempt,
     activity:excerpt(info.activity?.text,90),question:!!info.question,consent:!!info.consent,
     pendingMessages:j.inbox?.length||0,lastMessage:excerpt(text,300),messageTruncated:text.length>300};
 });
 const {resources,enabled,maxAgents,globalMaxAgents}=state;
 const {schedulerHint}=advise(state);
 const busy=(counts.running||0)+(counts.starting||0)+(counts.cancelling||0);
 const additional=enabled&&!state.startHold?(state.nextBatch?.length||0):0;
 const capacity=state.autoAgents?{busy,additional,queued:counts.queued||0,
   reason:!enabled||state.startHold?'Очередь на паузе':additional?'Независимые назначения проходят проверку ресурсов':
     counts.queued?excerpt(all.find(j=>j.status==='queued'&&j.reason)?.reason,180)||'Задания ожидают освобождения ресурсов':'Нет новых назначений'}:undefined;
 return {autoAgents:!!state.autoAgents,capacity,preparationSlots:state.preparationSlots||0,nextBatch:state.nextBatch||[],schedulerHint,resources,enabled,maxAgents,globalMaxAgents,startHold:excerpt(state.startHold,190),reviewError:excerpt(state.reviewError,300),
   counts,total:selected.length,offset,nextOffset:offset+page.length<selected.length?offset+page.length:null,jobs,
   details:'team_history для переписки, work_state для направлений и решений, review_state для вердиктов'};
}
module.exports={teamPage};
