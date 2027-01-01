'use strict';
const path=require('node:path'),{randomUUID}=require('node:crypto');
const P=require('./artifact-copy-paths.cjs'),C=require('./artifact-copy-commit.cjs');
const S=require('./artifact-copy-stream.cjs');
const {withLock}=require('./artifact-copy-lock.cjs');
function validate(a,envelope){
  const keys=['sourcePath','path','expectedSourceHash','expectedSize','expectedHash'];
  if(!a||Object.keys(a).length!==keys.length||keys.some(k=>!Object.hasOwn(a,k)))P.fail('invalid_fields');
  if(Buffer.byteLength(JSON.stringify(envelope),'utf8')>8192)P.fail('request_too_large');
  P.relative(a.sourcePath);P.relative(a.path);
  if(a.path.toLowerCase()===a.sourcePath.toLowerCase())P.fail('same_path');
  if(typeof a.expectedSourceHash!=='string'||!/^[a-f0-9]{64}$/.test(a.expectedSourceHash)||
    !(a.expectedHash===null||typeof a.expectedHash==='string'&&/^[a-f0-9]{64}$/.test(a.expectedHash)))P.fail('invalid_hash');
  if(!Number.isInteger(a.expectedSize)||a.expectedSize<0||a.expectedSize>C.MAX)P.fail('invalid_size');
}
function authorize(ctx,a){
  if(!ctx||!ctx.workerId||!ctx.workId||!ctx.mappingId||!ctx.workerRoot||!ctx.originalRoot||
    ctx.active!==true||ctx.approved!==true||ctx.reviewId||ctx.followUp)P.fail('host_context_required');
  if(P.same(ctx.originalRoot,ctx.workerRoot))P.fail('original_fallback');
  if(!P.covered(a.sourcePath,ctx.readPaths)||!P.covered(a.path,ctx.writePaths)||
    !P.covered(a.sourcePath,ctx.goalPaths)||!P.covered(a.path,ctx.goalPaths))P.fail('assignment_scope');
  P.rootCheck(ctx.workerRoot);
  for(const p of [a.sourcePath,a.path]){
    if(!P.same(ctx.resolveMapped(p),path.resolve(ctx.workerRoot,p)))P.fail('mapping_fallback');
  }
  return ctx;
}
function artifactCopy(a,envelope,getContext){
  validate(a,envelope);
  const initial=authorize(getContext(),a),operationId=randomUUID();let entered=false;
  const check=()=>{
    const now=authorize(getContext(),a);
    if(now.mappingId!==initial.mappingId||now.workerId!==initial.workerId||
      now.workId!==initial.workId||!P.same(now.workerRoot,initial.workerRoot)||
      !P.same(now.originalRoot,initial.originalRoot))P.fail('stale_mapping');
    return now;
  };
  let result;
  try{
    result=withLock(initial.originalRoot,()=>{
      check();
      const source=P.checked(initial.workerRoot,a.sourcePath);
      const snapshot=S.scan(source,a.expectedSize),actual=snapshot.hash;
      if(actual!==a.expectedSourceHash)P.fail('source_hash');
      entered=true;
      return C.commit(initial,a,snapshot,check);
    });
  }catch(e){
    // If lock release/cleanup failed after commit began, outcome may be unknown.
    if(!entered)throw e;
    if(e.code!=='reconciliation_required'&&!/lock_/.test(e.code||''))throw e;
    result={status:'reconciliation_required',error:e.code||e.message};
  }
  return {operationId,...result,sourcePath:a.sourcePath,path:a.path,
    ...(result.status==='created'||result.status==='verified_noop'?{sourceHash:a.expectedSourceHash,hash:a.expectedSourceHash,size:a.expectedSize}:{}),
    workerId:initial.workerId,workId:initial.workId,mappingId:initial.mappingId,
    verifiedAt:new Date().toISOString(),toolVersion:'artifact-copy/2'};
}
module.exports={artifactCopy,validate,authorize};
