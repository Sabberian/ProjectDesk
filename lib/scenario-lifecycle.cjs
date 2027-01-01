'use strict';
// Host observations are evidence for planning only. There is no launch permission here.
const {hash}=require('./runner-receipts.cjs');
const id=x=>typeof x==='string'&&/^[a-zA-Z0-9._:-]{1,100}$/.test(x);
const pin=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const num=x=>Number.isSafeInteger(x)&&x>=0;
const order=['launcherStarted','metadataReady','javaStarted','worldReady','testStarted','checkpoint','saving','saved','exited','reopened','verified'];
function lifecycle(record,policy){
 const {trace,scope,operation,save}=record;
 const invalid=()=>({committed:false,reason:'unknown-outcome',next:'inspect-session',replayOperation:false,attempt:null});
 if(!pin(scope)||!id(record.id)||record.format!==2||!id(trace?.job)||!pin(trace.inputs)||!Array.isArray(trace.events)||trace.events.length>order.length||
   ![policy.launchMs,policy.saveMs,policy.preflightLimit].every(n=>num(n)&&n>0)||!num(trace.preflights)||!trace.preflights)return invalid();
 const events=trace.events,stage=events.at(-1)?.type||'preparation';
 const key=hash([scope,trace.inputs]);
 for(const [i,e] of events.entries()){
  if(e?.type!==order[i]||!num(e.ms)||e.ms<(events[i-1]?.ms||0))return invalid();
 }
 const [launcher,metadata,java,world,start,checkpoint,saving,saved,exit,reopened,verified]=events;
 const processKnown=e=>num(e.pid)&&e.pid>0&&num(e.born)&&e.born>0&&e.job===trace.job;
 if(launcher&&!processKnown(launcher)||metadata&&(!pin(metadata.before)||metadata.after!==metadata.before||metadata.writable!==true)||
    java&&(!processKnown(java)||java.exclusive!==true||java.pid===launcher.pid||java.born<launcher.born))return invalid();
 for(const x of [world,start,checkpoint,saving,saved,exit].filter(Boolean)){
  if(x.pid!==java.pid||x.born!==java.born||x.job!==trace.job)return invalid();
 }
 if(start&&(!id(start.event)||start.event!==operation?.event)||!start&&operation!=null)return invalid();
 const base={job:trace.job,stage,key,attempt:start?1:0,preflights:trace.preflights,replayOperation:false,committed:false};
 const hold=(reason,next,data={})=>({...base,reason,next,...data});
 if(!start){
  if(!id(trace.failure?.code)||trace.failure.stage!==stage||trace.ended!==true)return invalid();
  return hold('preflight_failed',trace.preflights>=policy.preflightLimit?'review-preflight-budget':'wait-for-changed-inputs',
    {failure:{stage,code:trace.failure.code},expired:events.at(-1)?.ms>policy.launchMs});
 }
 if(start.ms>policy.launchMs)return hold('late-start','inspect-operation');
 if(operation.applied!==true||!id(operation.object)||!num(operation.spent))return hold('operation-uncertain','inspect-operation');
 const progress={event:operation.event,object:operation.object,spent:operation.spent};
 if(!checkpoint||checkpoint.event!==operation.event||!['pause','close'].includes(checkpoint.action)||checkpoint.confirmed!==true)
  return hold('checkpoint-unconfirmed','pause-existing-copy',progress);
 if(!saving||!saved||saved.ms-saving.ms>policy.saveMs||saved.generation!==save?.generation||!save?.complete)
  return hold('save-incomplete','recover-snapshot',progress);
 if(!exit||exit.code!==0||trace.ended!==true)return hold('exit-unconfirmed','inspect-session',progress);
 if(!reopened||!processKnown(reopened)||reopened.born<=java.born||!verified||verified.job!==trace.job||
    verified.pid!==reopened.pid||verified.born!==reopened.born||verified.event!==operation.event||verified.generation!==saved.generation||
    verified.snapshot!==record.checks?.snapshot||!pin(verified.snapshot))return hold('reopen-unconfirmed','verify-existing-object',progress);
 return {...base,ready:true};
}
module.exports={lifecycle};
