'use strict';
const fs=require('node:fs'),path=require('node:path');
const executable=path.join(__dirname,'SnapshotProof.exe');
function verify(file,size,expected,helper=executable,identity=fs.statSync(file,{bigint:true}),canonical=fs.realpathSync.native(file),fd){
 try{
  for(const name of [helper,helper+'.sha256']){
    const stat=fs.lstatSync(name);
    if(stat.isSymbolicLink()||!stat.isFile()||stat.nlink!==1||stat.size>1024*1024)return false;
  }
  if(fs.realpathSync.native(helper).toLowerCase()!==path.resolve(helper).toLowerCase())return false;
  if(require('node:crypto').createHash('sha256').update(fs.readFileSync(helper)).digest('hex')!==fs.readFileSync(helper+'.sha256','utf8'))return false;
 }catch{return false;}
 const result=require('node:child_process').spawnSync(helper,[file,String(size),String(identity.dev),String(identity.ino),canonical,...(fd===undefined?[]:['inherited'])],{
  ...(fd===undefined?{}:{stdio:[fd,'pipe','ignore']}),
  cwd:path.dirname(helper),windowsHide:true,encoding:'utf8',timeout:8000,maxBuffer:1024,
  env:{SystemRoot:process.env.SystemRoot,windir:process.env.SystemRoot}
 });
 return !result.error&&result.status===0&&result.stdout===expected;
}
function packaged(){return process.platform==='win32'&&path.basename(path.resolve(__dirname,'../..')).toLowerCase()==='resources';}
module.exports={verify,packaged};
