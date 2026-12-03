const {time,summarize}=require('./release-metrics.cjs'),jobs=require('./job-metrics.cjs'),operations=require('./operation-metrics.cjs');
function report({projectId,work,workers=[],builds=[],updates=[],decisions=[],at=new Date().toISOString(),sessionId}={}){
 if(!work||typeof projectId!=='string'||!projectId||typeof work.id!=='string'||!work.id||time(work.createdAt)===null||time(at)===null||['done','superseded'].includes(work.status)&&time(work.completedAt)===null)return null;
 const indexed=builds.slice(-200),bound=indexed.filter(b=>b.projectId===projectId&&b.workId===work.id),selected=[];let ambiguous=0;
 for(const update of updates.slice(0,20)){
  if(update.mode==='rollback')continue;
  const sha=update.installer?.sha256;if(!/^[a-f0-9]{64}$/.test(sha||''))continue;
  const matches=indexed.filter(b=>b.status==='completed'&&b.installerSha256===sha&&time(b.finishedAt)!==null&&time(update.createdAt)!==null&&time(b.finishedAt)<=time(update.createdAt));
  if(matches.length===1&&bound.includes(matches[0]))selected.push(update);else if(matches.length>1&&matches.some(b=>bound.includes(b)))ambiguous++;
 }
 const originalIds=new Set(selected.map(u=>u.id));for(const update of updates.slice(0,20))if(update.mode==='rollback'&&originalIds.has(update.originalJobId))selected.push(update);
 let end=['done','superseded'].includes(work.status)?time(work.completedAt):time(at);
 for(const b of bound){const stop=time(b.finishedAt);if(stop!==null)end=Math.max(end,stop);}
 for(const u of selected){const stop=time(u.completedAt);if(stop!==null)end=Math.max(end,stop);else if(!['installed','failed','cancelled'].includes(u.state))end=Math.max(end,time(at));}
 end=Math.min(end,time(at));const extended=['done','superseded'].includes(work.status)?{...work,completedAt:new Date(end).toISOString()}:work;
 const scheduler=jobs.report(extended,workers,{at,sessionId});if(!scheduler)return null;
 const start=time(scheduler.window.start),finish=time(scheduler.window.end),events=[];let omitted=scheduler.coverage.omittedEvents,outside=0;
 const add=e=>{
  if(e.kind==='interval'){const a=time(e.start),b=time(e.end);if(a===null||b===null||b<a){outside++;return;}if(b<start||a>finish){outside++;return;}e={...e,start:new Date(Math.max(start,a)).toISOString(),end:new Date(Math.min(finish,b)).toISOString()};}
  else{const point=time(e.at);if(point===null||point<start||point>finish){outside++;return;}}
  if(events.length<10000)events.push(e);else omitted++;
 };
 scheduler.input.events.forEach(add);for(const b of bound)operations.buildEvents(b).forEach(add);for(const u of selected)operations.updateEvents(u,scheduler.window.end).forEach(add);
 for(const d of decisions)if(d.workId===work.id&&d.status==='answered'&&typeof d.id==='string'&&d.id)add({id:'decision:'+d.id,source:'pipeline-decision:'+d.id,kind:'manual',at:d.answeredAt});
 const input={schema:1,window:scheduler.window,events};
 return {...summarize(input),input,coverage:{kind:'linked-work-cycle',droppedIntervals:scheduler.coverage.droppedIntervals,omittedEvents:omitted,outsideEvents:outside,linkedBuilds:new Set(bound.map(b=>b.id)).size,linkedUpdates:new Set(selected.map(u=>u.id)).size,ambiguousUpdates:ambiguous,buildIndexLimit:200,updateIndexLimit:20},definition:'Only explicit work/project and unambiguous installer SHA links join operations. Explicit decision answers are observations, not measured human labour. Counts are lower bounds; missing history and activity remain unknown. Active is operation elapsed time, not CPU.'};
}
module.exports={report};
