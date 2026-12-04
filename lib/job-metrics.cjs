// Bounded observations of scheduler states. No prompts, logs or model context.
const {randomUUID}=require('node:crypto');
const {time,summarize}=require('./release-metrics.cjs');
const session=randomUUID(),limit=96;
const activity=status=>['starting','running'].includes(status)?'active':['queued','paused','waiting'].includes(status)?'wait':status==='cancelling'?'unknown':null;
function observe(job,{at=new Date().toISOString(),sessionId=session}={}){
 if(time(at)===null)return;
 let m=job.timing;
 if(!m||m.version!==1||!Array.isArray(m.intervals))m=job.timing={version:1,intervals:[],sequence:0,dropped:0};
 const backwards=time(m.observedAt)>time(at);
 if(backwards)m.clockFloor=m.observedAt;
 if(m.clockFloor&&time(at)>=time(m.clockFloor))delete m.clockFloor;
 const next=m.clockFloor?'unknown':activity(job.status),stage=job.reviewId||job.role?'review':'preparation';
 const discontinuity=m.session!==sessionId||backwards;
 if(m.open&&(discontinuity||m.open.activity!==next||m.open.stage!==stage)){
  const end=discontinuity?m.observedAt:at;
  if(time(end)!==null&&time(end)>=time(m.open.start))m.intervals.push({...m.open,end});
  m.open=null;
 }
 if(!m.open&&next)m.open={id:'worker:'+job.id+':'+(++m.sequence),source:'orchestrator-job:'+job.id,kind:'interval',stage,activity:next,start:at};
 if(m.intervals.length>limit){m.dropped+=m.intervals.length-limit;m.intervals=m.intervals.slice(-limit);}
 m.session=sessionId;m.observedAt=at;
}
function report(work,jobs,{at=new Date().toISOString(),sessionId=session}={}){
 const selected=jobs.filter(j=>j.workId===work.id),start=time(work.createdAt),now=time(at);
 if(start===null||now===null||now<start)return null;
 const finished=['done','superseded'].includes(work.status)?time(work.completedAt):null;
 if(['done','superseded'].includes(work.status)&&finished===null)return null;
 const end=finished!==null?Math.min(now,Math.max(start,finished)):now;
 const window={start:new Date(start).toISOString(),end:new Date(end).toISOString()},events=[];let dropped=0,omitted=0;
 const add=event=>{if(events.length<10000)events.push(event);else omitted++;};
 for(const job of selected){
  const created=time(job.createdAt);if(created!==null&&created>=start&&created<=end)add({id:'job:'+job.id,source:'orchestrator-job:'+job.id,kind:'job',at:job.createdAt});
  const m=job.timing;if(!m||m.version!==1||!Array.isArray(m.intervals))continue;
  dropped+=m.dropped||0;
  const rows=m.intervals.slice(-limit);
  if(m.open)rows.push({...m.open,end:m.session===sessionId?window.end:m.observedAt});
  for(const row of rows){const a=time(row.start),b=time(row.end);if(a===null||b===null||b<a||a>end||b<start)continue;add({...row,start:new Date(Math.max(start,a)).toISOString(),end:new Date(Math.min(end,b)).toISOString()});}
 }
 // Bound response size even for very large projects; the uncovered period stays unknown.
 const input={schema:1,window,events};
 return {...summarize(input),input,coverage:{kind:'scheduler-observations',droppedIntervals:dropped,omittedEvents:omitted},definition:'Active means scheduler starting/running, not CPU utilization or model token generation. Restarts and history before capture remain unknown.'};
}
module.exports={observe,report};
