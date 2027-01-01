'use strict';
// A runner writes observations in its own output directory. Never grants access,
// launches anything or creates an acceptance receipt in the Project Desk ledger.
const fs=require('node:fs'),path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const {isDeepStrictEqual:equal}=require('node:util');
const pin=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const id=v=>typeof v==='string'&&/^[a-zA-Z0-9._:-]{1,100}$/.test(v);
const scalar=v=>typeof v==='boolean'||Number.isFinite(v)||typeof v==='string'&&v.length<=120;
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
function check(ok){if(!ok)throw Error('Некорректный журнал сценария');}
function inspect(record,policy){
 const {operation,save,checks,scope}=record;
 let session;
 if(policy?.lifecycle||record.trace!==undefined){
  if(!policy?.lifecycle) return {committed:false,reason:'unknown-outcome',next:'inspect-session',replayOperation:false};
  session=require('./scenario-lifecycle.cjs').lifecycle(record,policy.lifecycle);
  if(!session.ready)return session;
 }
 const {parts,expected}=policy;
 check(pin(scope)&&id(record.id)&&record.format===2&&Array.isArray(parts)&&parts.length>=1&&parts.length<=32&&parts.every(id)&&new Set(parts).size===parts.length);
 check(expected&&typeof expected==='object'&&!Array.isArray(expected)&&Object.keys(expected).length>0&&Object.keys(expected).length<=24&&Object.entries(expected).every(([k,v])=>id(k)&&scalar(v)));
 check(id(operation.event)&&id(operation.object)&&Number.isSafeInteger(operation.spent)&&operation.spent>=0&&typeof operation.applied==='boolean');
 const base={...(session?{session}:{}),event:operation.event,object:operation.object,spent:operation.spent,replayOperation:false};
 const hold=(reason,next,data)=>({...base,committed:false,reason,next,...data});
 if(!operation.applied)return hold('operation-uncertain','inspect-operation');
 if(!save)return hold('save-missing','save-existing-object');
 if(save.event!==operation.event||!id(save.generation)||save.complete!==true||!Array.isArray(save.parts)||save.parts.length!==parts.length)
  return hold('save-incomplete','recover-snapshot');
 const hashes=[];
 for(const name of parts.slice().sort()){
  const entry=save.parts.find(row=>row?.name===name);
  if(!entry||entry.generation!==save.generation||!pin(entry.sha256))return hold('mixed-snapshot','recover-snapshot',{part:name});
  hashes.push([name,entry.sha256]);
 }
 const snapshot=hash([scope,operation.event,operation.object,save.generation,hashes]);
 if(!checks||checks.snapshot!==snapshot||checks.object!==operation.object||checks.event!==operation.event)
  return hold('unverified-snapshot','verify-existing-object',{snapshot});
 if(policy.ui!==undefined){
  const ui=policy.ui;
  check(id(ui?.scope)&&id(ui?.target)&&typeof ui.worker==='boolean');
  const same=v=>v?.scope===ui.scope&&v.target===ui.target&&v.active===true&&v.visible===true;
  const {after,negative}=checks.ui||{};
  if(!same(after)||after.applicationError!==false||ui.worker&&after.workerStarted!==true)
   return hold('ui-result','inspect-visible-result',{snapshot});
  if(!same(negative)||negative.applicationError!==true)
   return hold('ui-control','inspect-negative-control',{snapshot});
 }
 const mismatches=[];
 for(const [code,want] of Object.entries(expected)){
  const actual=checks.actual&&Object.hasOwn(checks.actual,code)?checks.actual[code]:undefined;
  if(!scalar(actual)||actual!==want)mismatches.push({code,expected:want,actual:scalar(actual)?actual:null});
 }
 if(mismatches.length)return hold('predicate-mismatch','verify-existing-object',{snapshot,mismatches});
 return {...base,snapshot,committed:true,reason:'verified-observation',next:'none'};
}
// A single immutable result per scope. Link publishes a complete file exclusively
// even when two ticks finalize simultaneously or the client restarts.
function finalize(output,record,policy){
 const result=inspect(record,policy);
 if(!result.committed)return result;
 const data=JSON.stringify(record);
 check(data.length<=12000&&equal(JSON.parse(data),record));
 const name=record.scope+'.json',target=path.join(output,name);
 const tmp=path.join(output,randomUUID()+'.tmp');
 const fd=fs.openSync(tmp,'wx');
 let reused=false;
 try{
  try{fs.writeFileSync(fd,data);fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
  try{fs.linkSync(tmp,target);}catch(e){
   if(e.code!=='EEXIST')throw e;
   const stat=fs.lstatSync(target);
   if(!stat.isFile()||stat.size>48000||!equal(JSON.parse(fs.readFileSync(target,'utf8')),record))throw Error('Конфликт сохранённого результата сценария');
   reused=true;
  }
 }finally{fs.unlinkSync(tmp);}
 return {...result,name,reused};
}
module.exports={inspect,finalize};
