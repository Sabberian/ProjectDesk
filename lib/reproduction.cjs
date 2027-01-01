'use strict';
const fs=require('node:fs'),path=require('node:path');
const {digest}=require('./backups.cjs');
const {hash}=require('./runner-receipts.cjs');
function compare(builds,store,r,current){
 const unknown=reason=>({state:'unknown',reason});
 if(r.command!=='$node'||r.local||r.network||r.args.length!==1||r.args[0]!=='frozen-bundle.cjs'||r.output!=='out'||!r.toolPins||r.testRuntime)return unknown('external-inputs');
 try{
  const src=current.inputClosure.source;
  if(src.some(x=>!x.path.startsWith('payload/')&&!['bundle-lock.json','frozen-bundle.cjs'].includes(x.path))||
    src.find(x=>x.path==='frozen-bundle.cjs')?.sha256!==digest(path.join(__dirname,'frozen-bundle.cjs')))return unknown('builder');
  const expected=require('./frozen-bundle.cjs').bundle(store.resolve(r.source));
  const file=store.resolve(current.artifacts.path+'/identity.json');
  if(fs.statSync(file).size>512*1024)return unknown('identity');
  const value=JSON.parse(fs.readFileSync(file,'utf8'));
  if(!Array.isArray(value.runtime.modules)||!value.runtime.modules.length||value.runtime.builder!==digest(path.join(__dirname,'frozen-bundle.cjs'))||
    value.runtime.executable!==digest(builds.nodePath)||value.output!==expected.output||value.files!==expected.files||
    value.output!==digest(store.resolve(current.artifacts.path+'/bundle.json')))return unknown('changed');
  const list=store.list('.builds/jobs').filter(j=>j.recipeId===r.id&&j.id!==current.jobId&&j.status==='completed'&&j.receiptId).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).slice(0,8);
  for(const job of list){
   try{
    const prior=builds.verifyReceipt(store,r,job.receiptId);
    if(prior.id===current.id||prior.jobId!==job.id||prior.artifacts?.path===current.artifacts.path||
       prior.artifacts?.manifestHash!==current.artifacts.manifestHash||hash(prior.observedStage||null)!==hash(current.observedStage))continue;
    return {state:'reproduced',scope:'frozen-data-only',sha256:expected.output,prior:prior.id,modules:value.runtime.modules.length,files:value.files};
   }catch{/* stale observation cannot serve as the second execution */}
  }
  return unknown('second-execution');
 }catch{return unknown('missing-input');}
}
module.exports={compare};