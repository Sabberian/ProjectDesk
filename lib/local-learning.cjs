'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createHash}=require('node:crypto');
const {atomic}=require('./store.cjs');
const {collect,sync,guidance}=require('./incident-feedback.cjs');
function profile(home,local=process.env.LOCALAPPDATA||os.homedir(),device=os.hostname()){
 const key=createHash('sha256').update(JSON.stringify([device,os.homedir(),path.resolve(home)])).digest('hex');
 const file=path.join(local,'ProjectDesk','profiles',key,'feedback.json');
 function read(){
  try{
   const st=fs.lstatSync(file);
   if(!st.isFile()||st.size>65536||st.isSymbolicLink()||st.nlink!==1)return null;
   const data=JSON.parse(fs.readFileSync(file,'utf8'));
   if(data.key===key&&data.format===1&&Array.isArray(data.approved))return data;
  }catch{}
  return null;
 }
 function init(owner=null){
  if(fs.existsSync(file))throw Error('Профиль уже создан');
  fs.mkdirSync(path.dirname(file),{recursive:true});
  fs.writeFileSync(file,JSON.stringify({key,format:1,owner,approved:[],disabled:[],revision:0,previous:[]},null,2),{flag:'wx'});
 }
 function update(data,next){
  if(JSON.stringify(data.approved)===JSON.stringify(next))return;
  atomic(file,{...data,revision:data.revision+1,previous:data.approved,approved:next});
 }
 function learn(streams,desk,signals=[]){
  const cfg=read();if(!cfg)return [];
  const groups=collect(streams,signals);
  const known=new Set(cfg.approved);
  for(const g of groups.values()){
   if(g.size<2)continue;
   const key=g.values().next().value.key;
   // Single-project recommendations stay with their project.
   if(['monitor','reviewLoop'].includes(key)&&new Set([...g.values()].map(e=>e.project).filter(Boolean)).size<2)continue;
   known.add(key);
  }
  update(cfg,[...known].filter(k=>!(cfg.disabled||[]).includes(k)));
  if(!desk||!cfg.owner||desk.project().id!==cfg.owner.id||path.resolve(desk.root)!==cfg.owner.root)return [];
  return sync(desk,groups);
 }
 function rollback(){
  const cfg=read();if(!cfg||!cfg.revision)throw Error('Нет предыдущей версии');
  const disabled=[...new Set([...cfg.disabled,...cfg.approved.filter(k=>!cfg.previous.includes(k))])];
  atomic(file,{...cfg,approved:cfg.previous,revision:cfg.revision+1,disabled});
 }
 return {file,read,init,learn,rollback,prompt:role=>guidance(role,read()||{})};
}
module.exports={profile};