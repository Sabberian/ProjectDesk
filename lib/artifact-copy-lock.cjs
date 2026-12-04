'use strict';
const fs=require('node:fs'),path=require('node:path');
const {rootCheck,ancestors,fail}=require('./artifact-copy-paths.cjs');
// Same namespace and PID format as Store's write wrappers, including mapped Store.
// No Store mutation may be called inside this synchronous, non-reentrant lock.
function withLock(root,fn,timeout=5000){
  rootCheck(root);const file=path.join(root,'.history','write.lock');
  ancestors(file);fs.mkdirSync(path.dirname(file),{recursive:true});ancestors(file);
  const started=Date.now();let fd;
  while(fd===undefined){
    try{fd=fs.openSync(file,'wx');}catch(e){
      if(e.code!=='EEXIST')throw e;
      ancestors(file);
      if(Date.now()-started>=timeout)fail('mutation_lock_busy_reconcile_if_stale');
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,20);
    }
  }
  let result,error;
  try{
    fs.writeFileSync(fd,String(process.pid));fs.fsyncSync(fd);
    result=fn();if(result&&typeof result.then==='function')fail('async_lock_callback');
  }catch(e){error=e;}
  finally{
    try{
      const own=fs.fstatSync(fd),current=fs.lstatSync(file);
      if(current.isSymbolicLink()||current.nlink!==1||current.dev!==own.dev||current.ino!==own.ino)
        fail('lock_identity_changed');
      fs.closeSync(fd);fd=undefined;fs.unlinkSync(file);
    }catch(e){if(!error)error=Object.assign(Error('reconciliation_required:lock_release:'+e.message),{code:'reconciliation_required'});}
    finally{if(fd!==undefined)fs.closeSync(fd);}
  }
  if(error)throw error;return result;
}
module.exports={withLock};
