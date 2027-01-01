'use strict';
const {randomUUID}=require('node:crypto');
const {safePath,digest}=require('./backups.cjs');
const {atomic}=require('./store.cjs');
const {manifest,hash}=require('./runner-receipts.cjs');
function observe(store,cwd){
 if(!/^files(?:\/|$)/.test(cwd)||cwd.includes('\\')||cwd.split('/').some(s=>!s||s==='.'||s==='..'))throw Error('Для квитанции нужна папка files/');
 return hash(manifest(store.resolve(cwd)));
}
function issue(receipts,event,command,result,output){
 if(!event.confirmed||!event.workId||!event.actionId||!Number.isInteger(result.exitCode)||output.truncated||typeof output.stdout!=='string'||typeof output.stderr!=='string')throw Error('Неполное подтверждение локальной команды. Не повторяйте её без сверки результата.');
 const receipt={format:'project-desk-local',version:1,id:randomUUID(),...event,command,output,exitCode:result.exitCode,completedAt:new Date().toISOString()};
 atomic(safePath(receipts.root,receipt.id+'.json'),{receipt,signature:receipts.signature(receipt)});
 // Receipt remains authoritative. The bounded private index is discovery only.
 try{
  const file=index(receipts,event.projectId,event.workId);
  const old=require('./store.cjs').json(file,[]);
  atomic(file,[receipt.id,...old].slice(0,20));
 }catch{} // Delivery of the receipt id still allows manual attachment.
 return receipt.id;
}
function verify(receipts,store,workId,id){
 const r=receipts.read(id);
 if(r.environment){
  if(r.environment.profile!=='gradle21')throw Error('Неизвестный профиль запуска');
  require('./gradle-profile.cjs').verifyJdk();
 }
 if(!workId||r.format!=='project-desk-local'||r.version!==1||r.projectId!==store.project().id||r.workId!==workId||
    r.exitCode!==0||r.confirmed!==true||r.output.truncated||r.command.source!==observe(store,r.command.cwd)||
    digest(r.command.binary.file)!==r.command.binary.sha256)throw Error('Локальное выполнение не подтверждено для этих входов');
 return {actionId:r.actionId,receiptId:id,exitCode:r.exitCode,commandHash:r.commandHash,source:r.command.source,outputHash:hash(r.output),scope:'local-observation-only'};
}
function index(receipts,projectId,workId){
 return safePath(receipts.root,'local-index/'+hash([projectId,workId])+'.json');
}
function matching(receipts,store,workId,paths){
 const records=[];
 const ids=require('./store.cjs').json(index(receipts,store.project().id,workId),[]);
 if(!Array.isArray(ids))return records;
 for(const id of new Set(ids.slice(0,20))){
  try{
   const r=receipts.read(id);
   if(r.workId!==workId||r.projectId!==store.project().id||r.format!=='project-desk-local'||r.exitCode!==0)continue;
   const source=r.command.cwd;
   const files=manifest(store.resolve(source));
   if(!files.length||!files.every(f=>paths.some(p=>p==='.'||source+'/'+f.path===p||(source+'/'+f.path).startsWith(p+'/'))))continue;
   const proof=verify(receipts,store,workId,id);
   if(hash(files)!==proof.source)continue;
   records.push({...proof,kind:'local',inputCount:files.length,completedAt:r.completedAt,taskId:r.taskId});
   if(records.length===5)break;
  }catch{continue;}
 }
 return records;
}
module.exports={observe,issue,verify,matching};
