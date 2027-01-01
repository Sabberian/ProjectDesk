'use strict';
const fs=require('node:fs'),path=require('node:path'),{createHash,randomUUID}=require('node:crypto');
const b=require('./backups.cjs');
const identity=s=>s.dev+':'+s.ino;
function file(parent,name){
 if(name.split('/').some(part=>/[. ]$/.test(part)))throw Error('Неоднозначный путь');
 const p=b.safePath(parent,name),s=fs.lstatSync(p,{bigint:true});
 if(!s.isFile()||!s.ino||s.isSymbolicLink())throw Error('Необычный файл в снимке');
 return {p,s};
}
function load(parent,projectId,progress,excluded){
 const copies=b.list(parent,projectId).filter(c=>!excluded.has(c.name));
 const entries=new Map(),groups=new Map(),stamp=createHash('sha256');
 const total=copies.reduce((n,c)=>n+c.files,0);
 let done=0,logical=0,unique=0,builds=0,evidence=0;
 for(const copy of copies){
  if(!copy.name.startsWith('ProjectDesk-'))throw Error('Неизвестный тип папки');
  const m=b.validateManifest(copy.path);
  if(m.project.id!==projectId)throw Error('Изменился владелец копии');
  stamp.update(copy.name).update(b.digest(b.safePath(copy.path,'snapshot.json')));
  for(const f of m.files){
   const name=copy.name+'/payload/'+f.path;
   const {s}=file(parent,name),id=identity(s);
   if(s.size!==BigInt(f.size))throw Error('Изменился размер файла');
   stamp.update(JSON.stringify([name,id,String(s.nlink),String(s.mtimeNs)]));
   logical+=f.size;
   if(!entries.has(id)){
    unique+=f.size;
    if(f.path.startsWith('files/builds/'))builds+=f.size;
    if(f.path.includes('/evidence/'))evidence+=f.size;
    entries.set(id,{id,size:f.size,hash:f.hash,mtime:s.mtimeNs,links:Number(s.nlink),readonly:(s.mode&128n)===0n,names:[]});
   }
   const e=entries.get(id);
   if(e.hash!==f.hash||e.mtime!==s.mtimeNs||e.size!==f.size||e.links!==Number(s.nlink))throw Error('Противоречивые данные снимков');
   e.names.push(name);
   if(++done%500===0)progress({phase:'estimate',done,total});
  }
 }
 let savings=0,duplicates=0,skipped=0;
 for(const e of entries.values()){
  if(e.names.length!==e.links||!e.size||e.readonly){skipped+=e.size;continue;}
  const key=e.size+':'+e.hash;
  let group=groups.get(key);
  if(!group||group.links+e.links>1000){
   group={source:e,links:e.links};groups.set(key,group);continue;
  }
  group.links+=e.links;e.source=group.source;e.source.used=true;savings+=e.size;duplicates++;
 }
 const metrics={projectId,logical,unique,savings,duplicates,skipped,builds,evidence,files:total,copies:copies.length,stamp:stamp.digest('hex')};
 return {entries,metrics};
}
function checked(parent,e,name){
 const {p,s}=file(parent,name);
 if(identity(s)!==e.id||BigInt(e.size)!==s.size||s.mtimeNs!==e.mtime||Number(s.nlink)!==e.links)throw Error('Файл изменился после анализа');
 return p;
}
function optimize(parent,projectId,expected,progress=()=>{},excluded=new Set(),archive=null){
 if(!projectId||!path.isAbsolute(parent))throw Error('Не задано хранилище');
 const {entries,metrics}=load(parent,projectId,progress,excluded);
 if(expected==null)return metrics;
 if(expected!==metrics.stamp)throw Error('Снимки изменились. Повторите анализ.');
 let done=0,bytes=0,replaced=0;
 // Validate every independent copy before merging. Keep disk reads in snapshot order.
 for(const e of entries.values()){
  if(!archive?.all&&!e.source&&!e.used)continue;
  const p=checked(parent,e,e.names[0]);
  if(b.digest(p)!==e.hash){
   if(!archive)throw Error('Неверная контрольная сумма в '+e.names[0].split('/')[0]+'. Изменения не внесены.');
   e.suspect=true;
   archive.isolate(e);
  }else if(archive)archive.stage(e,p);
  checked(parent,e,e.names[0]);
  if(++done%100===0)progress({phase:'verify',done,total:entries.size});
 }
 if(archive)archive.verify(metrics);
 for(const e of entries.values()){
  if(!e.source||e.suspect||e.source.suspect)continue;
  const source=e.source;
  for(const name of e.names){
   const from=checked(parent,source,source.names[0]),to=checked(parent,e,name);
   // A crash cannot leave a missing payload. Only the new link is temporary.
   const tmp=b.safePath(parent,'.merge-'+randomUUID());
   fs.linkSync(from,tmp);source.links++;
   let moved=false;
   try{
    checked(parent,e,name);checked(parent,source,path.basename(tmp));
    fs.renameSync(tmp,to);moved=true;e.links--;
    checked(parent,source,name);
   }finally{
    if(!moved&&identity(fs.lstatSync(tmp,{bigint:true}))===source.id)fs.unlinkSync(tmp);
   }
  }
  if(e.links!==0)throw Error('Изменилось число ссылок');
  bytes+=e.size;
  if(archive&&replaced%1000===0)archive.check();
  if(++replaced%100===0)progress({phase:'optimize',done:replaced,total:metrics.duplicates});
 }
 return {...metrics,bytes,replaced};
}
// Retain the newest point in each time bucket in addition to the most recent two.
function rotation(copies){
 const auto=copies.filter(c=>c.reason==='automatic').sort((a,b)=>Date.parse(b.createdAt)-Date.parse(a.createdAt));
 const keep=new Set(auto.slice(0,2));
 for(const [limit,period] of [[7,86400000],[4,604800000],[3,0]]){
  const dates=new Set();
  for(const c of auto){
   const t=Date.parse(c.createdAt),key=period?Math.floor((t+(period===604800000?3*86400000:0))/period):new Date(t).toISOString().slice(0,7);
   if(!dates.has(key)){dates.add(key);keep.add(c);}
   if(dates.size===limit)break;
  }
 }
 return auto.filter(c=>!keep.has(c));
}
module.exports={optimize,rotation};
