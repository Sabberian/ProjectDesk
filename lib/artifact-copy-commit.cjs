'use strict';
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const P=require('./artifact-copy-paths.cjs');
const S=require('./artifact-copy-stream.cjs'),{MAX}=S;
// In-process ownership only. After restart, an orphan temp requires explicit recovery review.
const ownedTemps=new Map();
const sha=b=>createHash('sha256').update(b).digest('hex');
function tempPath(target,a){return path.join(path.dirname(target),'.artifact-copy-'+sha(a.path+'\0'+a.expectedSourceHash)+'.tmp');}
function verifyTemp(temp,target,a){
  P.ancestors(target);P.ancestors(temp);const t=fs.lstatSync(temp),d=fs.lstatSync(target),owner=ownedTemps.get(temp);
  if(!owner||owner.dev!==t.dev||owner.ino!==t.ino)P.fail('orphan_link_requires_review');
  if(!t.isFile()||!d.isFile()||t.nlink!==2||d.nlink!==2||t.ino!==d.ino||t.dev!==d.dev||
    S.scan(temp,a.expectedSize,{links:2}).hash!==a.expectedSourceHash)P.fail('unrecognized_recovery_link');
}
// Called ONLY under withLock, after host authorization; check() repeats host/path checks.
function commit(ctx,a,source,check){
  const checkSource=()=>S.assertIdentity(P.checked(ctx.workerRoot,a.sourcePath),source.identity);
  const target=path.resolve(ctx.workerRoot,a.path),temp=tempPath(target,a);
  let published=false,owned=false,fd;
  try{
    check();checkSource();
    const existing=P.stat(target);
    if(existing){
      if(a.expectedHash!==a.expectedSourceHash)P.fail('destination_conflict');
      // Recover ONLY the reserved deterministic temp linked to this exact verified target.
      if(existing.nlink===2){
        if(!ownedTemps.has(temp))return {status:'reconciliation_required',error:'orphan_link_requires_review',published:true};
        verifyTemp(temp,target,a);check();fs.unlinkSync(temp);ownedTemps.delete(temp);
      }
      P.checked(ctx.workerRoot,a.path);
      if(S.scan(target,a.expectedSize).hash!==a.expectedSourceHash)P.fail('destination_conflict');
      check();checkSource();
      return {status:'verified_noop'};
    }
    if(a.expectedHash!==null)P.fail('destination_missing');
    P.parents(ctx.workerRoot,a.path);check();
    P.checked(ctx.workerRoot,a.path,{missing:true});
    P.ancestors(temp);fd=fs.openSync(temp,'wx');owned=true;ownedTemps.set(temp,fs.fstatSync(fd));
    const copied=S.scan(P.checked(ctx.workerRoot,a.sourcePath),a.expectedSize,{identity:source.identity,writeFd:fd});
    if(copied.hash!==a.expectedSourceHash)P.fail('source_hash');
    fs.fsyncSync(fd);fs.closeSync(fd);fd=undefined;
    const tempSnapshot=S.scan(temp,a.expectedSize);
    const owner=ownedTemps.get(temp);
    if(tempSnapshot.identity.dev!==owner.dev||tempSnapshot.identity.ino!==owner.ino)P.fail('temp_identity_changed');
    if(tempSnapshot.hash!==a.expectedSourceHash)P.fail('temp_readback');
    check();checkSource();
    P.checked(ctx.workerRoot,a.path,{missing:true});
    S.assertIdentity(temp,tempSnapshot.identity);
    // link is atomic/no-clobber; unsupported volumes fail closed, never rename fallback.
    fs.linkSync(temp,target);published=true;
    verifyTemp(temp,target,a);fs.unlinkSync(temp);ownedTemps.delete(temp);owned=false;
    P.checked(ctx.workerRoot,a.path);
    if(S.scan(target,a.expectedSize).hash!==a.expectedSourceHash)P.fail('target_readback');
    return {status:'created'};
  }catch(e){
    if(published)return {status:'reconciliation_required',error:e.code||e.message,published:true};
    throw e;
  }finally{
    if(fd!==undefined){
      try{fs.closeSync(fd);}catch(e){
        throw Object.assign(Error('reconciliation_required:temp_close:'+e.message),{code:'reconciliation_required'});
      }
    }
    // Never delete target. Post-publication leftovers retained for identity-based reconciliation.
    if(owned&&!published){
      try{P.ancestors(temp);const st=fs.lstatSync(temp),own=ownedTemps.get(temp);
        if(!own||!st.isFile()||st.nlink!==1||st.dev!==own.dev||st.ino!==own.ino)P.fail('temp_identity_changed');
        fs.unlinkSync(temp);ownedTemps.delete(temp);}
      catch(e){throw Object.assign(Error('reconciliation_required:temp_cleanup:'+e.message),{code:'reconciliation_required'});}
    }
  }
}
module.exports={MAX,sha,commit,tempPath};
