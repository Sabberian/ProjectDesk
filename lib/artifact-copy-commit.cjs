'use strict';
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const P=require('./artifact-copy-paths.cjs');
const MAX=25*1024*1024;
// In-process ownership only. After restart, an orphan temp requires explicit recovery review.
const ownedTemps=new Map();
const sha=b=>createHash('sha256').update(b).digest('hex');
function bytes(file,size,links=1){
  if(!Number.isInteger(size)||size<0||size>MAX)P.fail('invalid_size');
  P.ancestors(file);const before=fs.lstatSync(file);
  if(!before.isFile()||before.nlink!==links||before.size!==size)P.fail('file_identity');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try{
    const first=fs.fstatSync(fd);
    if(first.dev!==before.dev||first.ino!==before.ino||first.nlink!==links||first.size!==size)P.fail('file_changed');
    const data=Buffer.alloc(size+1);let n=0,r;
    do{r=fs.readSync(fd,data,n,data.length-n,null);n+=r;}while(r&&n<data.length);
    const after=fs.fstatSync(fd),now=fs.lstatSync(file);
    if(n!==size||after.size!==size||after.nlink!==links||after.mtimeMs!==first.mtimeMs||
      after.ctimeMs!==first.ctimeMs||now.isSymbolicLink()||now.dev!==first.dev||now.ino!==first.ino)P.fail('file_changed');
    return data.subarray(0,size);
  }finally{fs.closeSync(fd);}
}
function tempPath(target,a){return path.join(path.dirname(target),'.artifact-copy-'+sha(a.path+'\0'+a.expectedSourceHash)+'.tmp');}
function verifyTemp(temp,target,a){
  P.ancestors(temp);const t=fs.lstatSync(temp),d=fs.lstatSync(target),owner=ownedTemps.get(temp);
  if(!owner||owner.dev!==t.dev||owner.ino!==t.ino)P.fail('orphan_link_requires_review');
  if(!t.isFile()||!d.isFile()||t.nlink!==2||d.nlink!==2||t.ino!==d.ino||t.dev!==d.dev||
    sha(bytes(temp,a.expectedSize,2))!==a.expectedSourceHash)P.fail('unrecognized_recovery_link');
}
// Called ONLY under withLock, after host authorization; check() repeats host/path checks.
function commit(ctx,a,data,check){
  const target=path.resolve(ctx.workerRoot,a.path),temp=tempPath(target,a);
  let published=false,owned=false,fd;
  try{
    check();P.checked(ctx.workerRoot,a.sourcePath);
    const existing=P.stat(target);
    if(existing){
      if(a.expectedHash!==a.expectedSourceHash)P.fail('destination_conflict');
      // Recover ONLY the reserved deterministic temp linked to this exact verified target.
      if(existing.nlink===2){
        if(!ownedTemps.has(temp))return {status:'reconciliation_required',error:'orphan_link_requires_review',published:true};
        verifyTemp(temp,target,a);check();fs.unlinkSync(temp);ownedTemps.delete(temp);
      }
      P.checked(ctx.workerRoot,a.path);
      if(sha(bytes(target,a.expectedSize))!==a.expectedSourceHash)P.fail('destination_conflict');
      return {status:'verified_noop'};
    }
    if(a.expectedHash!==null)P.fail('destination_missing');
    P.parents(ctx.workerRoot,a.path);check();
    P.checked(ctx.workerRoot,a.path,{missing:true});
    P.ancestors(temp);fd=fs.openSync(temp,'wx');owned=true;ownedTemps.set(temp,fs.fstatSync(fd));
    fs.writeFileSync(fd,data);fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
    if(sha(bytes(temp,a.expectedSize))!==a.expectedSourceHash)P.fail('temp_readback');
    check();P.checked(ctx.workerRoot,a.sourcePath);
    P.checked(ctx.workerRoot,a.path,{missing:true});
    // link is atomic/no-clobber; unsupported volumes fail closed, never rename fallback.
    fs.linkSync(temp,target);published=true;
    verifyTemp(temp,target,a);fs.unlinkSync(temp);ownedTemps.delete(temp);owned=false;
    P.checked(ctx.workerRoot,a.path);
    if(sha(bytes(target,a.expectedSize))!==a.expectedSourceHash)P.fail('target_readback');
    return {status:'created'};
  }catch(e){
    if(published)return {status:'reconciliation_required',error:e.code||e.message,published:true};
    throw e;
  }finally{
    if(fd!==undefined)fs.closeSync(fd);
    // Never delete target. Post-publication leftovers retained for identity-based reconciliation.
    if(owned&&!published){
      try{P.ancestors(temp);const st=fs.lstatSync(temp),own=ownedTemps.get(temp);
        if(!own||!st.isFile()||st.nlink!==1||st.dev!==own.dev||st.ino!==own.ino)P.fail('temp_identity_changed');
        fs.unlinkSync(temp);ownedTemps.delete(temp);}
      catch(e){throw Object.assign(Error('reconciliation_required:temp_cleanup:'+e.message),{code:'reconciliation_required'});}
    }
  }
}
module.exports={MAX,sha,bytes,commit,tempPath};
