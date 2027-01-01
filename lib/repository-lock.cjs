const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
async function withRepositoryLock(commonDir,work,queue=false){
 if(process.platform!=='win32')throw Error('Блокировка общей кодовой базы доступна в Windows');
 const file=path.join(commonDir,'projectdesk.lock');
 if(fs.existsSync(file)&&fs.lstatSync(file).isSymbolicLink())throw Error('Недопустимая ссылка блокировки');
 const child=spawn(path.join(Object.entries(process.env).find(([key])=>key.toUpperCase()==='SYSTEMROOT')?.[1], 'System32/WindowsPowerShell/v1.0/powershell.exe'),['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path.join(__dirname,'../assets/repository-lock.ps1'),'-LockPath',file,...(queue?['-Queue']:[])],{windowsHide:true,stdio:['pipe','pipe','pipe']});
 let lost=false;child.on('exit',()=>{lost=true;});child.stdin.on('error',()=>{});child.stderr.resume();
 try{
  await new Promise((resolve,reject)=>{let output='',settled=false;const finish=error=>{if(settled)return;settled=true;clearTimeout(timer);error?reject(error):resolve();};const timer=setTimeout(()=>finish(Error('Не удалось получить блокировку репозитория')),55000);child.once('error',finish);child.once('exit',()=>finish(Error('Общая кодовая база занята другим процессом')));child.stdout.on('data',chunk=>{output+=chunk;if(output.includes('LOCKED'))finish();});});
  const result=await work(()=>{if(lost)throw Error('Потеряна блокировка общей кодовой базы');});
  if(lost)throw Error('Потеряна блокировка общей кодовой базы');return result;
 }finally{child.stdin.end('\n');if(child.exitCode===null)await new Promise(resolve=>{const timer=setTimeout(()=>{child.kill();resolve();},2000);child.once('exit',()=>{clearTimeout(timer);resolve();});});}
}
module.exports={withRepositoryLock};
