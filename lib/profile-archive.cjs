'use strict';
// Host API. Only profiles created here can ever become quarantine candidates.
// An owner supplies dedicated sibling directories; no in-place adoption.
const fs=require('node:fs'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const {stage,list}=require('./profile-stage.cjs');
const {hash}=require('./runner-receipts.cjs');
const {atomic,json}=require('./store.cjs');
const exists=f=>fs.existsSync(f);
function busy(){
 if(process.platform!=='win32')return true;
 const dir=path.join(process.env.SystemRoot,'System32');
 const rows=execFileSync(path.join(dir,'tasklist.exe'),['/FO','CSV','/NH'],{windowsHide:true,encoding:'utf8',timeout:8000});
 return !/^"[^"]+","\d+"/m.test(rows)||/^"(?:javaw?|prismlauncher|minecraftlauncher)\.exe",/im.test(rows);
}
function safe(dir){
 if(!path.isAbsolute(dir)||fs.realpathSync.native(dir)!==dir||!fs.lstatSync(dir).isDirectory())throw Error('Нужен основной каталог без ссылок');
}
function paths(root,id){
 safe(root);
 if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id))throw Error('Недопустимый ID');
 const active=path.join(root,'instances'),archive=path.join(root,'quarantine'),ledger=path.join(root,'ledger');
 for(const d of [active,archive,ledger])safe(d);
 return {active:path.join(active,'ProjectDesk-'+id),archive:path.join(archive,id),file:path.join(ledger,id+'.json')};
}
function inspectTree(dir){
 const tree=list(dir);
 return {pin:hash(tree),saves:hash(tree.files.filter(f=>f.type==='worlds')),worldFiles:tree.files.filter(f=>f.type==='worlds').length};
}
function create(root,{taskId,workId,role,source,cache,expected}){
 if(![taskId,workId].every(s=>typeof s==='string'&&/^[\w-]{1,80}$/.test(s))||!['temporary','current','rollback','pinned'].includes(role)||!/^[a-f0-9]{64}$/.test(expected))throw Error('Укажите происхождение и роль профиля');
 const id=randomUUID(),p=paths(root,id);
 const report=stage({source,cache,output:p.active,expected});
 const initial=inspectTree(p.active);
 if(initial.pin!==report.pin)throw Error('Снимок изменён');
 const record={id,taskId,workId,role,initial,active:p.active,state:'created',createdAt:new Date().toISOString()};
 atomic(p.file,record);return record;
}
function read(root,id){
 const p=paths(root,id),r=json(p.file);
 if(!r||r.id!==id||r.active!==p.active||!r.initial?.pin)throw Error('Не подтверждено происхождение');
 return {p,r};
}
// Acceptance and receipt validation stay with the host. A job's output contains
// profile-state.json with identity, the two observed hashes and terminal flags.
function close(root,id,verify,running=busy){
 const {p,r}=read(root,id);
 if(r.state!=='created'||r.pinned||running()||r.role!=='temporary')throw Error('Профиль занят или закреплён');
 const {acceptance,receipt,observation}=verify(r.workId,r.taskId,r.id);
 if(!acceptance?.hash||!acceptance.reviewIds?.length||!receipt?.id||!acceptance.history?.checkedReceipts?.includes(receipt.id)||
    r.workId!==acceptance.workId||receipt.exitCode!==0||observation?.profile!==id||observation.taskId!==r.taskId||
    observation.origin!==r.initial.pin||observation.terminal!==true||observation.saved!==true||observation.reopened!==true)
  throw Error('Нет связанного завершённого сохранения и приёмки');
 const final=inspectTree(p.active);
 if(observation.pin!==final.pin||observation.saves!==final.saves||running())throw Error('Снимок закрытого профиля изменился');
 atomic(p.file,{...r,state:'accepted',final,receipt:receipt.id,acceptance:acceptance.hash});
}
function plan(root,id,running=busy){
 const {p,r}=read(root,id);
 const a=exists(p.active),q=exists(p.archive);
 if(a===q)return {action:'hold',reason:'ambiguous'};
 if(r.role!=='temporary'||r.pinned)return {action:'hold',reason:'protected'};
 if(!r.final||!r.receipt||!r.acceptance)return {action:'hold',reason:'unverified'};
 if(running())return {action:'hold',reason:'busy'};
 if(hash(inspectTree(a?p.active:p.archive))!==hash(r.final))return {action:'hold',reason:'changed'};
 if(r.state==='restored'||a&&r.state==='restoring')return {action:'hold',reason:'restored'};
 return {action:q?'restore':'archive',reason:q?'quarantined':'accepted',pin:r.final.pin};
}
function transfer(root,id,action,pin,running=busy){
 const {p,r}=read(root,id);
 if(!['restore','archive'].includes(action))throw Error('Операция недоступна');
 const restoring=action==='restore',src=restoring?p.archive:p.active,dst=restoring?p.active:p.archive;
 const result=plan(root,id,running);
 if(!pin||pin!==r.final?.pin||result.action==='hold'&&!(restoring&&result.reason==='restored'))throw Error('Нужна новая проверка профиля');
 if(!exists(src)&&exists(dst)&&hash(inspectTree(dst))===hash(r.final)){
  if(r.state!== (restoring?'restored':'archived'))atomic(p.file,{...r,state:restoring?'restored':'archived'});
  return 'already-applied';
 }
 if(result.action!==action||exists(dst)||running())throw Error('Операция остановлена');
 atomic(p.file,{...r,state:restoring?'restoring':'archiving'});
 fs.renameSync(src,dst);
 if(hash(inspectTree(dst))!==hash(r.final))throw Error('Содержимое изменилось');
 atomic(p.file,{...r,state:restoring?'restored':'archived'});
 return 'applied';
}
// Owner-only sweep. Re-read the lease after asynchronous proof lookup.
// Unknown profiles, restored copies and pins never become candidates.
async function archiveAccepted(root,id,verify,running=busy){
 const {r}=read(root,id);
 if(r.role!=='temporary'||r.pinned)return {action:'hold',reason:'protected'};
 if(!['created','accepted','archiving'].includes(r.state))return {action:'hold',reason:r.state};
 if(running())return {action:'hold',reason:'busy'};
 const proof=await verify(r.workId,r.taskId,id);
 const current=read(root,id).r;
 if(hash(current)!==hash(r)||running())return {action:'hold',reason:'changed'};
 if(r.state==='created')close(root,id,()=>proof,running);
 const record=read(root,id).r;
 const {acceptance:a,receipt:b,observation:o}=proof;
 if(!a?.hash||!a.reviewIds?.length||a.workId!==record.workId||a.hash!==record.acceptance||
    !b?.id||b.id!==record.receipt||b.exitCode!==0||!a.history?.checkedReceipts?.includes(b.id)||
    o?.profile!==id||o.taskId!==record.taskId||o.origin!==record.initial.pin||
    o.pin!==record.final?.pin||o.saves!==record.final?.saves||
    o.terminal!==true||o.saved!==true||o.reopened!==true)
  throw Error('Изменилась приёмка');
 const check=plan(root,id,running);
 if(check.action==='hold')return check;
 // After a crash between rename and ledger update, only reconcile the ledger.
 if(check.action==='restore'&&record.state!=='archiving')return {action:'hold',reason:'unexpected location'};
 return {action:'archive',result:transfer(root,id,'archive',check.pin,running)};
}
module.exports={create,close,plan,transfer,inspectTree,busy,archiveAccepted};

// Local owner interface; no MCP method for filesystem moves.
async function main(){
 const [action,root,project,id,pin,...args]=process.argv.slice(2);
 if(!['create','inspect','plan','archive-accepted','archive','restore'].includes(action))throw Error('Нужна операция профиля');
 safe(root);
 if(action==='create'){
  const [workId,taskId,role]=args;
  if(!project||!id||!pin||args.length!==3)throw Error('Нужны исходник, кэш, хеш, направление, задача и роль');
  return create(root,{source:project,cache:id,expected:pin,taskId,workId,role});
 }
 if(action==='inspect')return inspectTree(root);
 if(action==='restore')return transfer(root,id,action,pin);
 if(!path.isAbsolute(project))throw Error('Проверьте корневую папку проекта');
 const client=new (require('./service-rpc.cjs').ServiceClient)(path.join(process.env.APPDATA,'project-desk'));
 const ids=['plan','archive-accepted'].includes(action)?fs.readdirSync(path.join(root,'ledger')).filter(n=>/^[a-f0-9-]{36}\.json$/.test(n)).map(n=>n.slice(0,-5)):[id];
 const rows=[];
 try{
  await client.connect(30000);
  for(const key of ids){
   try{
    if(action==='archive-accepted'){
     const verify=(work,task,profile)=>client.call('profileArchiveProof',project,work,task,profile);
     rows.push({id:key,...await archiveAccepted(root,key,verify)});continue;
    }
    const {r}=read(root,key);
    if(r.role==='temporary'&&!r.pinned&&['created','accepted','archiving'].includes(r.state)){
     if(busy())throw Error('Закройте игру и лаунчер перед проверкой');
     const proof=await client.call('profileArchiveProof',project,r.workId,r.taskId,key);
     if(r.state==='created')close(root,key,()=>proof);
     else if(proof.receipt.id!==r.receipt||proof.acceptance.hash!==r.acceptance||proof.observation.pin!==r.final?.pin||proof.observation.saves!==r.final?.saves||!proof.observation.terminal||!proof.observation.saved||!proof.observation.reopened)throw Error('Изменилась приёмка');
    }
    if(action==='archive'){if(!['created','accepted','archiving','archived'].includes(r.state)||r.state==='archived'&&!exists(paths(root,key).archive))throw Error('Состояние изменилось');return transfer(root,key,action,pin);}
    rows.push({id:key,task:r.taskId,role:r.role,...plan(root,key)});
   }catch(e){if(action==='archive')throw e;rows.push({id:key,action:'hold',reason:e.message});}
  }
 }finally{client.close();}
 return rows;
}
if(require.main===module)main().then(r=>console.log(JSON.stringify(r))).catch(e=>{console.error(e.message);process.exitCode=1});
