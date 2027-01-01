'use strict';
const fs=require('node:fs/promises'),path=require('node:path');
async function removeStage(dir,identity){
 for(let attempt=0;;attempt++){
  try{
   const now=await fs.lstat(dir,{bigint:true});
   if(!identity||!identity.ino||!now.isDirectory()||now.isSymbolicLink()||
      identity.dev!==now.dev||identity.ino!==now.ino||await fs.realpath(dir)!==path.resolve(dir))
      throw Error('Временная копия подменена');
   await fs.rm(dir,{recursive:true,force:true});
   return;
  }catch(error){
   if(error.code==='ENOENT')return;
   if(attempt>=6||!['EBUSY','EPERM','ENOTEMPTY','EACCES'].includes(error.code))throw error;
   await new Promise(resolve=>setTimeout(resolve,100*(2**attempt)));
  }
 }
}
module.exports={removeStage};
