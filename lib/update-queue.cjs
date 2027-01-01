'use strict';
const {createHash}=require('node:crypto');
const digest=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
function capture(project,state,flow,task,schema=2){
 if(schema!==2&&(schema!==1||state.autoAgents||state.preparationSlots))return null;
 if(project.closedAt||state.startHold||state.reviewError||flow.suspended||flow.activeDispatch||
    state.jobs.some(j=>['running','starting','cancelling'].includes(j.status)))return null;
 const jobs=state.jobs.filter(j=>j.status==='queued');
 if(!jobs.length&&!flow.inbox?.length){
  if(schema!==2||!flow.works?.some(w=>w.status==="active")||flow.decisions?.some(d=>d.status==="open"||["sending","unknown"].includes(d.answerDelivery?.status)))return null;
  return digest(["idle-v1",project.id,project.root,state.maxAgents,...(state.autoAgents?["auto"]:[]),state.preparationSlots||0,flow.works.map(w=>[w.id,w.status,w.phase,w.updatedAt]),state.jobs.map(j=>[j.id,j.status,j.attemptId])]);
 }
 if(jobs.some(j=>j.cancellation||j.explicitResume))return null;
 return digest([project.id,project.root,state.maxAgents,...(state.autoAgents?["auto"]:[]),...(schema===2?[state.preparationSlots||0]:[]),flow.inbox||[],jobs.map(j=>[j.id,j.taskId,j.attemptId,j.workId,j.reviewId,j.followUp,j.plan,task(j.taskId)])]);
}
function eligible(job,launch,version,now=Date.now()){
 const age=now-Date.parse(job.completedAt);
 return job.state==='installed'&&job.mode==='update'&&job.toVersion===version&&job.id===launch.id&&job.launchNonce===launch.nonce&&
    age>=0&&age<120000&&Array.isArray(job.resumeQueues)&&!job.queuesClaimedAt;
}
function restore({read,save,launch,version,projects,inspect,enable}){
 const job=read(launch.id);
 if(!eligible(job,launch,version))return false;
 // Persist the claim before enabling anything. Never replay a partial recovery.
 job.queuesClaimedAt=new Date().toISOString();save(job);
 for(const project of projects){
  const row=job.resumeQueues.find(x=>x.id===project.id);
  if(!row||!row.digest)continue;
  const {state,flow,task}=inspect(project);
  const schema=row.schema===undefined?(job.fromVersion==="3.0.68"?1:2):row.schema;
  if(!state.enabled&&(!row.passiveOnly||passive(state,flow))&&capture(project,state,flow,task,schema)===row.digest)enable(project);
 }
 return true;
}
// An idle supervisor can listen for evidence without dispatching a turn.
function passive(state,flow){
 const active=flow.works.filter(w=>w.status==='active');
 return !state.startHold&&!state.reviewError&&!flow.activeDispatch&&!flow.inbox.length&&
  active.length>0&&active.every(w=>w.waitForReply&&!w.reviewHold)&&
  !state.jobs.some(j=>['running','starting','cancelling','queued'].includes(j.status))&&
  !flow.decisions.some(d=>d.status==='open'||['sending','unknown'].includes(d.answerDelivery?.status));
}
module.exports={capture,eligible,restore,passive};
