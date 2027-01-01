'use strict';
// Called only after final review and workspace integration. A staged version
// can be superseded, but must never become an acceptance receipt by inference.
module.exports=function internalWaits(store,work,waits,{goals,proposals},jobs,stages=[]){
 const goal=goals.find(g=>g.workId===work.id),out=new Set();
 if(!goal||goal.status!=='integrated'||!goal.integratedCommit||goal.archivedAt||
    goal.excludedTransfers?.length||goal.lastTransfer?.retained?.length||
    proposals.some(p=>p.workId===work.id&&p.status==='conflict'))return out;
 for(const wait of waits){
  const task=store.task(wait.taskId);
  if(task.id!==wait.taskId||task.workId!==work.id||task.status!=='done')continue;
  const matching=proposals.filter(p=>p.workId===work.id&&p.commit===wait.version);
  if(matching.length!==1||matching[0].status!=='staged')continue;
  if(jobs.some(j=>j.id===matching[0].workerId&&j.taskId===task.id&&j.workId===work.id&&
   !j.reviewId&&((j.status==='done'&&!j.cancellation)||
   (j.status==='cancelled'&&stages.some(a=>a.workId===work.id&&a.boundary?.completed?.some(
     ([id,revision])=>id===task.id&&revision===task.revision))))))out.add(wait);
 }
 return out;
};
