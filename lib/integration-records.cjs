'use strict';
const {hash}=require('./runner-receipts.cjs');
// Return a bounded proof summary. Raw logs and external command arguments stay with the owner.
function matching({workId,paths,recipes,jobs,read,verify}){
 const scope=new Set(paths);
 const covered=name=>{
  for(;;){
   if(scope.has(name))return true;
   const i=name.lastIndexOf('/');
   if(i<0)return scope.has('.');
   name=name.slice(0,i);
  }
 };
 const eligible=new Map(recipes.filter(r=>!r.local&&r.active).map(r=>[r.id,r]));
 const records=[];
 for(const job of jobs.filter(j=>j.workId===workId&&j.status==='completed'&&j.exitCode===0&&j.receiptId&&eligible.has(j.recipeId)).sort((a,b)=>String(b.finishedAt).localeCompare(String(a.finishedAt)))){
  try{
   const recipe=eligible.get(job.recipeId),r=read(job.receiptId);
   if(r.jobId!==job.id||r.recipeId!==job.recipeId||r.logHash!==hash(job.log))continue;
   const files=r.inputClosure?.source;
   if(!files?.length||!files.every(f=>covered(recipe.source+'/'+f.path)))continue;
   if(!verify(job.receiptId))continue;
   const counts={};
   for(const key of ['tests','pass','fail','skipped','cancelled']){
    const m=String(job.log).match(new RegExp('^ℹ '+key+' (\\d+)\\s*$','m'));
    if(m)counts[key]=Number(m[1]);
   }
   records.push({receiptId:job.receiptId,jobId:job.id,recipeId:recipe.id,exitCode:0,
    finishedAt:job.finishedAt,source:recipe.source,sourceHash:hash(files),inputCount:files.length,logHash:r.logHash,counts});
   if(records.length===5)break;
  }catch{continue;}
 }
 return records;
}
module.exports={matching};
