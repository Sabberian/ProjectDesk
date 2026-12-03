// Bootstrap test-process preload: errors refer only to deterministic fixtures.
const cp=require('node:child_process'),original=cp.execFileSync;
cp.execFileSync=function(file,args,options){
  try{return original.apply(this,arguments);}
  catch(error){if(file==='git'&&args.includes('merge'))console.error('FIXTURE_GIT_MERGE_FAILURE',String(error.stderr||'').slice(0,4000));throw error;}
};
