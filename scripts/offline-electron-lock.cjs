const path=require('node:path'),{spawn}=require('node:child_process');
async function withArchiveLock(archive,work){
 if(process.platform!=='win32')throw Error('Windows archive lock required');
 const child=spawn(path.join(process.env.SystemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(__dirname,'offline-electron-lock.ps1'),'-Archive',archive],{windowsHide:true,stdio:['pipe','pipe','pipe']});
 let stderr='',lost=false;child.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-2000);});child.on('exit',()=>{lost=true;});child.stdin.on('error',()=>{});
 try{
  await new Promise((resolve,reject)=>{let text='';const timer=setTimeout(()=>reject(Error('Archive lock timed out')),10000);const finish=error=>{clearTimeout(timer);error?reject(error):resolve();};child.once('error',finish);child.once('exit',()=>finish(Error(stderr||'Archive lock closed')));child.stdout.on('data',chunk=>{text+=chunk;if(text.includes('LOCKED'))finish();});});
  const result=await work();if(lost)throw Error('Archive lock was lost during packaging');return result;
 }finally{child.stdin.end('\n');if(child.exitCode===null){await new Promise(resolve=>{const timer=setTimeout(()=>{child.kill();resolve();},2000);child.once('exit',()=>{clearTimeout(timer);resolve();});});}}
}
module.exports={withArchiveLock};
