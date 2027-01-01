'use strict';
const {requirements}=require('./queue-insights.cjs');
// A historical match can prevent redundant scheduling. It never approves work.
function capture(store,jobs,workId){
 const last=new Map(jobs.filter(j=>j.workId===workId&&!j.reviewId).map(j=>[j.taskId,j]));
 const snapshots=[];
 for(const job of last.values()){
  if(job.status!=='done'||job.followUp||job.cancellation)continue;
  let task;
  try{task=store.task(job.taskId);}catch{continue;} // Missing historical tasks cannot be matched.
  if(task.workId===workId&&task.status==='done')snapshots.push({taskId:task.id,workerId:job.id,requirements:requirements(task)});
 }
 return snapshots;
}
function matches(store,items,queue,acceptances){
 const latest=new Map(acceptances.map(a=>[a.workId,a]));
 const jobs=new Map(queue.jobs.map(j=>[j.taskId,j]));
 const found=new Map();
 for(const t of items){
  if(t.status!=='planned'||!t.workId)continue;
  const a=latest.get(t.workId),j=jobs.get(t.id);
  if(!a?.hash||!a.reviewIds?.length||j?.status!=='done'||j.followUp||j.cancellation||j.workId!==t.workId)continue;
  const binding=a.history?.tasks?.find(row=>row.taskId===t.id&&row.workerId===j.id);
  if(!binding)continue;
  const current=store.task(t.id);
  if(current.status==='planned'&&requirements(current)===binding.requirements)found.set(t.id,a.hash);
 }
 return found;
}
module.exports={capture,matches};
