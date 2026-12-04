const {summarize,time}=require('./release-metrics.cjs');
function buildRecord(job,receipt=null){return {id:job.id,kind:'build',projectId:job.projectId||null,workId:job.workId||null,status:job.status,createdAt:job.createdAt,startedAt:job.startedAt,finishedAt:job.finishedAt,stage:['build','test','diagnostics'].includes(job.metricStage)?job.metricStage:'build',receiptId:job.receiptId||null,sourceHash:receipt?.sourceHash||null,recipeHash:receipt?.recipeHash||null,environment:receipt?.environment||null};}
function buildEvents(job){
 const events=[],source='build-job:'+job.id;
 const interval=(id,stage,start,end)=>{if(time(start)!==null&&time(end)!==null&&time(end)>=time(start))events.push({id:source+':'+id,source,kind:'interval',stage,activity:'active',start,end});};
 if(time(job.createdAt)!==null)events.push({id:source,source,kind:'job',at:job.createdAt});
 if(time(job.startedAt)!==null)interval('preparation','preparation',job.createdAt,job.startedAt);
 // No extrapolation across a crashed or still running command.
 if(['completed','failed','cancelled'].includes(job.status)&&time(job.finishedAt)!==null)interval('execution',job.startedAt?job.stage:'preparation',job.startedAt||job.createdAt,job.finishedAt);
 return events;
}
function updateEvents(job,at){
 const events=[],source='update-job:'+job.id;
 const interval=(id,stage,activity,start,end)=>{if(time(start)!==null&&time(end)!==null&&time(end)>=time(start))events.push({id:source+':'+id,source,kind:'interval',stage,activity,start,end});};
 if(time(job.createdAt)!==null)events.push({id:source,source,kind:'cycle',at:job.createdAt});
 interval('preparation','preparation','active',job.createdAt,job.preparedAt||job.preparationFailedAt);
 let cursor=job.metricsTruncated?null:job.preparedAt;
 for(const a of (Array.isArray(job.applyAttempts)?job.applyAttempts:[]).slice(-16)){
  if(typeof a.id!=='string')continue;
  interval(a.id+':wait','install','wait',cursor,a.verificationStartedAt);
  interval(a.id+':verify','diagnostics','active',a.verificationStartedAt,a.verificationFinishedAt);
  interval(a.id+':exit','install','wait',a.verificationFinishedAt,a.installerStartedAt);
  interval(a.id+':installer','install','active',a.installerStartedAt,a.installerFinishedAt);
  cursor=a.verificationFinishedAt;
 }
 // Startup/confirmation stays unknown instead of being called CPU work or waiting.
 const last=job.applyAttempts?.at(-1);
 if(job.state==='prepared'&&(!last||last.verificationFinishedAt))interval('pending','install','wait',cursor,at);
 interval('confirmation','diagnostics','unknown',last?.installerFinishedAt,job.completedAt);
 return events;
}
function snapshot({build=null,update=null,at=new Date().toISOString(),association='none'}={}){
 if(build&&['completed','failed','cancelled'].includes(build.status)&&time(build.finishedAt)===null&&!update)return null;
 const events=[...(build?buildEvents(build):[]),...(update?updateEvents(update,at):[])];
 if(update&&['installed','failed','cancelled'].includes(update.state)&&time(update.completedAt)===null)return null;
 const start=build?.createdAt||update?.createdAt,end=update?(update.completedAt||at):(build?.finishedAt||at);
 if(time(start)===null||time(end)===null||time(end)<time(start))return null;
 const input={schema:1,window:{start,end},events};
 return {...summarize(input),input,association,coverage:{build:!!build,update:!!update,updatePhases:!!update?.preparedAt,truncated:update?.metricsTruncated===true},identity:build?{sourceHash:build.sourceHash,recipeHash:build.recipeHash,environment:build.environment}:null};
}
module.exports={buildRecord,buildEvents,updateEvents,snapshot};
