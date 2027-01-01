'use strict';
const fs=require('node:fs'),{createHash}=require('node:crypto');
const P=require('./artifact-copy-paths.cjs');
const MAX=128*1024*1024,CHUNK_SIZE=64*1024;
function sameIdentity(a,b){
  return a.isFile()&&b.isFile()&&a.dev===b.dev&&a.ino===b.ino&&a.nlink===b.nlink&&
    a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;
}
function assertIdentity(file,identity){
  P.ancestors(file);
  if(!sameIdentity(fs.lstatSync(file),identity))P.fail('file_changed');
}
// Synchronous bounded IO keeps the existing host mutation lock synchronous.
// Never retain chunks; an optional destination fd receives each chunk completely.
function scan(file,size,{links=1,identity,writeFd}={}){
  if(!Number.isInteger(size)||size<0||size>MAX)P.fail('invalid_size');
  P.ancestors(file);const before=fs.lstatSync(file);
  if(!before.isFile()||before.nlink!==links||before.size!==size)P.fail('file_identity');
  if(identity&&!sameIdentity(before,identity))P.fail('file_changed');
  const fd=fs.openSync(file,fs.constants.O_RDONLY|(fs.constants.O_NOFOLLOW||0));
  try{
    const first=fs.fstatSync(fd);
    if(!sameIdentity(first,before))P.fail('file_changed');
    const buffer=Buffer.alloc(CHUNK_SIZE),hash=createHash('sha256');let total=0;
    for(;;){
      // Probe one byte beyond expectedSize without allocating a file-sized buffer.
      const count=fs.readSync(fd,buffer,0,Math.min(CHUNK_SIZE,size-total+1),null);
      if(count===0)break;
      total+=count;if(total>size)P.fail('file_changed');
      hash.update(buffer.subarray(0,count));
      if(writeFd!==undefined){
        let offset=0;
        while(offset<count){
          const n=fs.writeSync(writeFd,buffer,offset,count-offset,null);
          if(!Number.isInteger(n)||n<=0||n>count-offset)P.fail('write_no_progress');
          offset+=n;
        }
      }
    }
    const after=fs.fstatSync(fd);
    if(total!==size||!sameIdentity(after,first))P.fail('file_changed');
    assertIdentity(file,first);
    return {hash:hash.digest('hex'),identity:first};
  }finally{fs.closeSync(fd);}
}
module.exports={MAX,CHUNK_SIZE,scan,assertIdentity};
