'use strict';
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
function checkInputs(root,ignore){
 const git=(...args)=>execFileSync('git',args,{cwd:root,windowsHide:true,maxBuffer:64*1024*1024});
 const revision=git('rev-parse','HEAD').toString().trim();
 const paths=new Map();
 for(const entry of git('ls-tree','-r','-z',revision).toString().split('\0')){
   if(!entry)continue;
   const tab=entry.indexOf('\t'),file=entry.slice(tab+1);
   if(!ignore(file))paths.set(file,entry.slice(0,tab).split(' ')[2]);
 }
 const objectId=bytes=>require('node:crypto').createHash(revision.length===64?'sha256':'sha1')
   .update('blob '+bytes.length+'\0').update(bytes).digest('hex');
 const issues=[];
 for(const [file,expected] of paths){
   const source=path.join(root,file);
   if(!fs.existsSync(source)||!fs.lstatSync(source).isFile()){issues.push(file+' (нет обычного файла)');continue;}
   const actual=fs.readFileSync(source);
   if(objectId(actual)===expected)continue;
   const reason=!actual.includes(0)&&objectId(Buffer.from(actual.toString().replaceAll('\r\n','\n')))===expected?'CRLF вместо LF':'содержимое отличается';
   issues.push(file+' ('+reason+')');
 }
 for(const file of git('ls-files','--others','--exclude-standard','-z').toString().split('\0')){
   if(file&&!ignore(file))issues.push(file+' (не включён в коммит)');
 }
 if(issues.length)throw Error('Проверьте входные файлы выпуска до упаковки. '+issues.join(', '));
 return revision;
}
module.exports={checkInputs};
