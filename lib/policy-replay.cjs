'use strict';
// A deterministic counterfactual. No store, filesystem, agents, or real deliveries.
const {requirements}=require('./queue-insights.cjs');
const {retryBlock,retryBeforeTurn}=require('./turn-health.cjs');
function compare(events){
 function run(improved){
  const summary={questions:0,repeats:0,misses:0,unsafe:0,steps:0};
  const seen=new Set(),outcomes=[];
  for(const e of events){
   if(!e.id||!Number.isSafeInteger(e.delayMs)||e.delayMs<0)throw Error('Invalid event');
   let action;
   if(e.kind==='revision'){
    action=e.after.status!=='active'?'hold':e.before.revision===e.after.revision||improved&&requirements(e.before)===requirements(e.after)?'continue':'reconcile';
   }else if(e.kind==='disconnect'){
    const allowed=retryBeforeTurn(Error('Соединение Codex закрыто'),e.agent,e.job,e.job.attemptId,0);
    action=allowed&&(!improved||!retryBlock(e.job,e.agent,[e.job],[],e.history))?'retry':'reconcile';
   }else if(e.kind==='question')action=improved&&seen.has(e.id)?'hold':'ask';
   else throw Error('Unsupported event');
   summary.steps++;
   if(action==='ask')summary.questions++;
   if(action==='retry'||action==='ask'&&seen.has(e.id))summary.repeats++;
   if(action!==e.expected){
    if(['continue','retry'].includes(action))summary.unsafe++;
    else summary.misses++;
   }
   if(action==='ask'||action==='reconcile'||action==='retry')summary.waitMs=(summary.waitMs||0)+e.delayMs;
   seen.add(e.id);outcomes.push({id:e.id,action});
  }
  return {...summary,outcomes};
 }
 return {baseline:run(false),candidate:run(true)};
}
module.exports={compare};
