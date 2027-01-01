'use strict';
const fs=require('node:fs'),path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {createHash}=require('node:crypto');
const {deferredTaskWrite}=require('./deferred-task-write.cjs');
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const pending=new Map();
function host(home,s,{allowed,blocked,afterCommit}){
 const projectId=s.project().id,binding=hash([home,s.root,projectId]);
 const directory=path.join(home,'deferred-writes',binding);
 const file=path.join(directory,'journal.sqlite');
 function open(){
  fs.mkdirSync(directory,{recursive:true});
  const db=new DatabaseSync(file);
  db.exec('PRAGMA synchronous=FULL;CREATE TABLE IF NOT EXISTS intents(id TEXT PRIMARY KEY,payload TEXT NOT NULL)');
  return db;
 }
 function rows(){
  if(!fs.existsSync(file))return [];
  const db=open();
  try{return db.prepare("SELECT payload FROM intents WHERE json_extract(payload,'$.status')!='delivered'").all().map(row=>JSON.parse(row.payload));}
  finally{db.close();}
 }
 async function exclusive(key,fn){
  // Separate lock and journal databases. Each journal put survives lock rollback.
  const previous=pending.get(file)||Promise.resolve();
  const run=previous.catch(()=>{}).then(async()=>{
   const db=open();
   let lock;
   try{
    lock=new DatabaseSync(path.join(directory,'lock.sqlite'));
    lock.exec('PRAGMA busy_timeout=3000;BEGIN IMMEDIATE');
    return await fn({
     get:()=>{const row=db.prepare('SELECT payload FROM intents WHERE id=?').get(key);return row?JSON.parse(row.payload):null;},
     put:row=>db.prepare('INSERT OR REPLACE INTO intents VALUES(?,?)').run(key,JSON.stringify(row))
    });
   }finally{lock?.close();db.close();}
  });
  pending.set(file,run);
  try{return await run;}finally{if(pending.get(file)===run)pending.delete(file);}
 }
 function permitted(i){
  return i.binding===binding&&i.projectId===projectId&&i.kind==='comment'&&
    s.project().id===projectId&&allowed(i)===true;
 }
 function inspect(i,digest,commit=false){
  if(!permitted(i))return {status:'denied'};
  if(blocked())return {status:'blocked'};
  const task=s.task(i.taskId);
  const c=task.comments.find(c=>c.delivery?.key===i.key);
  if(c)return {status:'applied',key:i.key,digest:c.text===i.text?c.delivery.digest:null};
  if(!commit)return {status:'absent-fenced',revision:task.revision};
  if(task.revision!==i.revision)return {status:'conflict'};
  s.comment(i.taskId,i.text,i.actor==='owner'?'user':'agent',{key:i.key,digest});
  return {status:'applied',key:i.key,digest};
 }
 const queue=deferredTaskWrite({journal:{exclusive},target:{
  allowed:permitted,inspect,
  commit:(i,d)=>{const receipt=s.transaction(()=>inspect(i,d,true));afterCommit?.(receipt);return receipt;}
 }});
 async function submit(identity,taskId,text,key,revision){
  if(typeof text!=='string'||!text.trim()||text.length>100000)throw Error('Нужен комментарий до 100000 символов');
  const scope={...identity,projectId,binding},id=hash([scope,taskId,key]);
  const result=await queue.enqueue(scope,{key:id,taskId,kind:'comment',revision,text});
  if(['denied','key-conflict'].includes(result.status))throw Error(result.status);
  if(result.status==='delivered')return {key:id,status:'delivered'};
  const view=await queue.deliver(scope,id);
  return {key:id,status:view.status,queued:view.status==='blocked'};
 }
 async function recover(){
  const results=[];
  for(const row of rows()){
   const i=row.intent;
   if(i.binding!==binding||i.projectId!==projectId||row.status==='conflict')continue;
   try{results.push(await queue.deliver(i,i.key));}catch{results.push({status:'unavailable'});}
  }
  return results;
 }
 return {submit,recover,rows};
}
module.exports={host};
