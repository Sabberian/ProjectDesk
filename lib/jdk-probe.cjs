'use strict';
const fs=require('node:fs'),path=require('node:path');
function config(r,files){
 const error=()=>{throw Error('Для проверки JDK нужен изолированный javac без сети, -proc:none и один -classpath из относительных JAR с SHA-256 в указанном порядке');};
 if(!path.isAbsolute(r.command)||r.local||r.network||!/(^|[\\/])javac(?:\.exe)?$/i.test(r.command)||!Array.isArray(files)||!files.length||files.length>64)error();
 const cp=r.args.findIndex(a=>a==='-cp'||a==='-classpath'||a==='--class-path');
 if(cp<0||!r.args.includes('-proc:none')||r.args.filter(a=>['-classpath','--class-path','-cp'].includes(a)).length!==1)error();
 if(r.args.some((a,i)=>i!==cp+1&&!['-proc:none','-verbose','-g','-classpath','-cp','--class-path','-d'].includes(a)&&
  !(r.args[i-1]==='-d'&&a===r.output)&&!(/^[\w][\w./-]*\.java$/.test(a)&&!a.includes('..'))))error();
 const names=r.args[cp+1]?.split(path.delimiter);
 if(!names||names.length!==files.length||new Set(names.map(x=>x.toLowerCase())).size!==names.length)error();
 return files.map((f,i)=>{
  if(typeof f?.sha256!=="string"||f?.path!==names[i]||!/^([\w-][\w.-]*\/)*[\w-][\w.-]*\.jar$/i.test(f.path)||f.path.includes('..')||!/^[a-f0-9]{64}$/.test(f.sha256))error();
  return {path:f.path,sha256:f.sha256};
 });
}
function verify(files,manifest){
 const rows=new Map(manifest.map(x=>[x.path,x]));
 for(const file of files)if(rows.get(file.path)?.sha256!==file.sha256)throw Error('JDK до запуска: отсутствует или изменён JAR '+file.path);
}
async function probe(c,stage,command,files,env){
 const dir=fs.mkdtempSync(path.join(stage,'pd-jdk-')),name=path.basename(dir);
 try{
  fs.writeFileSync(path.join(dir,'DeskProbe.java'),'final class DeskProbe { String value; }',{flag:'wx'});
  const args=['-proc:none','-implicit:none','-sourcepath',name,'-classpath',files.map(f=>f.path).join(path.delimiter),'-d',name,name+'/DeskProbe.java'];
  const result=await c.call('command/exec',{command:[command,...args],cwd:stage,env,timeoutMs:20000,sandboxPolicy:{type:'workspaceWrite',writableRoots:[stage],networkAccess:false,excludeTmpdirEnvVar:true,excludeSlashTmp:true}},50000);
  if(result.exitCode!==0||!fs.existsSync(path.join(dir,'DeskProbe.class')))throw Error('javac '+result.exitCode+' '+String(result.stderr||result.stdout||'').slice(0,1200));
  return {status:'passed',files,checkedAt:new Date().toISOString()};
 }catch(e){throw Error('JDK до запуска, открытие и закрытие JAR через Core: '+e.message.slice(0,1400));}
 finally{fs.rmSync(dir,{recursive:true,force:true});}
}
module.exports={config,verify,probe};
