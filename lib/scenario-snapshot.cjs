'use strict';
// A closed, staged save only. Compare every part to its own recorded generation.
// Never infer file content from the cursor or the previous JSON response.
const fs=require('node:fs'),crypto=require('node:crypto'),proof=require('./snapshot-proof.cjs');
const same=(a,b)=>['dev','ino','size','mtimeNs','ctimeNs','birthtimeNs'].every(k=>a[k]===b[k])&&b.isFile()&&b.nlink===1n;
function matches(store,files,parts,budget){
 const opened=[],ids=new Set();
 try{
  if(!files||Array.isArray(files)||Object.keys(files).length!==parts.length)return false;
  for(const part of parts){
   const relative=Object.hasOwn(files,part.name)&&files[part.name];
   if(typeof relative!=='string'||relative.length>500||!/^files\/[a-zA-Z0-9._/-]+\.(?:dat|mca|nbt|json)$/.test(relative)||
      relative.split('/').some(s=>!s||s.startsWith('.')||s.endsWith('.')||/^(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$)/i.test(s)))return false;
   if(--budget.count<0)return false;
   const file=store.resolve(relative),st=fs.lstatSync(file,{bigint:true});
   const key=st.dev+':'+st.ino;
   if(!same(st,st)||ids.has(key)||st.size<1n||st.size>33554432n||st.size>budget.bytes)return false;
   budget.bytes-=st.size;ids.add(key);
   const fd=fs.openSync(file,'r');
   opened.push({file,relative,fd,st,part});
   if(!same(st,fs.fstatSync(fd,{bigint:true})))return false;
  }
  const bytes=Buffer.allocUnsafe(65536);
  for(const {file,fd,st,part} of opened){
   if(proof.packaged()){
    if(!proof.verify(file,Number(st.size),part.sha256,undefined,st,fs.realpathSync.native(file),fd))return false;
   }else{
    const hash=crypto.createHash('sha256');
    for(let i=0;i<Number(st.size);){
     const n=fs.readSync(fd,bytes,0,Math.min(bytes.length,Number(st.size)-i),i);
     if(!n)return false;
     hash.update(bytes.subarray(0,n));i+=n;
    }
    if(hash.digest('hex')!==part.sha256)return false;
   }
  }
  return opened.every(({file,relative,st,fd})=>store.resolve(relative)===file&&same(st,fs.fstatSync(fd,{bigint:true}))&&same(st,fs.lstatSync(file,{bigint:true})));
 }catch{return false;}
 finally{for(const {fd} of opened)fs.closeSync(fd);}
}
module.exports={matches};
