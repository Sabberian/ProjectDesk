'use strict';
const fs=require('node:fs'),path=require('node:path'),source=require('./codebase-git.cjs');
const map=files=>new Map(files.map(f=>[f.path,f]));
const same=(a,b)=>a?.oid===b?.oid&&a?.mode===b?.mode;
function disjoint(current,base,changes){
 if(current.head===base)return;
 try{source.git(current.root,['merge-base','--is-ancestor',source.oid(base),current.head]);}
 catch{throw Error('Общая база изменилась: история разошлась');}
 const before=map(source.tree(current,base)),now=map(source.tree(current));
 const changed=[...new Set([...before.keys(),...now.keys()])].filter(p=>!same(before.get(p),now.get(p)));
 for(const p of changed){
  const k=p.toLowerCase();
  if(/(^|\/)\.(gitmodules|gitattributes)$/.test(k)||changes.some(c=>{
    const f=c.path.toLowerCase();
    return f===k||f.startsWith(k+'/')||k.startsWith(f+'/');
  }))throw Error('Общая база изменилась. Конфликт: '+p);
 }
}
async function replay(current,p,directory){
 disjoint(current,p.base,p.changes);
 const before=map(source.tree(current)),accepted=map(source.tree(current,p.commit));
 const tmp=fs.mkdtempSync(path.join(directory,'recheck-'));
 try{
  const env={GIT_INDEX_FILE:path.join(tmp,'index')};
  const git=(args,input)=>source.git(current.root,args,{env,input}).trim();
  git(['read-tree',current.head]);
  for(const c of p.changes){
   source.filePath(c.path);
   const item=accepted.get(c.path);
   if(c.sha256===null&&!item)git(['update-index','--force-remove','--',c.path]);
   else if(item&&c.sha256)git(['update-index','--add','--cacheinfo',item.mode,item.oid,c.path]);
   else throw Error('Несоответствие предложения: '+c.path);
  }
  const tree=source.oid(git(['write-tree']));
  const files=source.tree(current,tree),result=map(files);
  for(const c of p.changes){
   if(!same(result.get(c.path),accepted.get(c.path)))throw Error('Неверный результат переноса: '+c.path);
   before.delete(c.path);result.delete(c.path);
  }
  if(before.size!==result.size||[...before].some(([name,item])=>!same(result.get(name),item)))throw Error('Затронуты посторонние файлы');
  const snapshot=map(await source.materialize(current,files,path.join(tmp,'candidate')));
  for(const c of p.changes)if((snapshot.get(c.path)?.sha256||null)!==c.sha256)throw Error('Не совпал SHA-256: '+c.path);
  const commit=source.oid(git(['commit-tree',tree,'-p',current.head],'ProjectDesk verified transfer '+p.id+'\n'));
  return {commit,base:current.head,source:p.commit,requiresCombinedTest:true};
 }finally{fs.rmSync(tmp,{recursive:true,force:true});}
}
module.exports={disjoint,replay};
