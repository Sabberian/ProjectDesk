'use strict';
const path=require('node:path');
const {digest}=require('./backups.cjs');
const evidence=require('./runner-receipts.cjs');
const {assess}=require('./receipt-applicability.cjs');
const {cleanRecipe}=require('./tools-config.cjs');
const {json}=require('./store.cjs');
// Scope: verification of a recorded isolated test only. This never approves
// re-execution, release, or reuse as proof of transitive inputs.
function capture(recipe,source,environment,workId){
 if(recipe.local||recipe.network||recipe.metricStage!=='test')return null;
 const pin=name=>digest(path.join(__dirname,name));
 return {schema:1,format:'project-desk-runner-receipt',version:2,
   core:evidence.hash([pin('runner-receipts.cjs'),pin('receipt-stage.cjs'),pin('receipt-applicability.cjs')]),
   engine:evidence.hash([pin('builds.cjs'),pin('tools-config.cjs'),pin('native-admission.cjs'),...(recipe.packCheck?[pin('pack-check.cjs'),pin('archive-read.cjs')]:[]),...(recipe.contract?[pin('recipe-contract.cjs')]:[]),...(recipe.testRuntime?[pin('test-runtime.cjs')]:[])]),
   scope:JSON.stringify([workId||null,recipe.source]),stage:'isolated-test-record',mode:'read',
   tools:{environment},inputs:{source:evidence.hash(source),recipe:evidence.hash(recipe)},
   index:null,item:null,multiplier:null,projection:null};
}
function inspect(builds,store,raw,id){
 const history=reason=>({status:'history',reasons:[reason],next:'establish-evidence'});
 try{
   const recipe=cleanRecipe(raw),receipt=builds.receipts.read(id);
   if(receipt.projectId!==store.project().id||receipt.recipeId!==recipe.id||!receipt.observedStage||
      !/^[a-f0-9-]{36}$/.test(receipt.jobId))return history('unknown-contract');
   const job=json(store.resolve('.builds/jobs/'+receipt.jobId+'.json'));
   if(!job||job.receiptId!==id||job.id!==receipt.jobId||job.status!=='completed'||job.exitCode!==0||
      job.executionMode!=='isolated'||evidence.hash(job.log)!==receipt.logHash||
      (job.artifacts||null)!==(receipt.artifacts?.path||null))return history('job');
   if(job.artifacts&&evidence.hash(evidence.manifest(store.resolve(job.artifacts)))!==receipt.artifacts.manifestHash)
      return history('artifacts');
   const source=evidence.manifest(store.resolve(recipe.source),{excludeBuilds:recipe.source==='files'});
   if(recipe.toolPins)require('./recipe-pins.cjs').verify(recipe,builds.nodePath);
   const environment=evidence.environment(builds.binary(),builds.nodePath,recipe);
   const contract=capture(recipe,source,environment,job.workId);
   if(!contract||receipt.observedStage.scope!==contract.scope)return history('scope');
   const proof={contract:receipt.observedStage,receiptHash:evidence.hash(receipt)};
   const current={contract,projectId:store.project().id,recipeId:recipe.id,recipeHash:evidence.hash(recipe),sourceHash:evidence.hash(source),environment};
   const result=assess(id,()=>({receipt,proof,current}));
   if(result.status==='applicable'){
     const verified=builds.verifyReceipt(store,recipe,id);
     if(evidence.hash(verified)!==proof.receiptHash)return history('changed');
     if(recipe.args[0]==='frozen-bundle.cjs')return {...result,reproduction:require('./reproduction.cjs').compare(builds,store,recipe,verified)};
   }
   return result;
 }catch{return history('verification-failed');}
}
module.exports={capture,inspect};
