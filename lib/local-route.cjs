'use strict';
const fs=require('node:fs'),path=require('node:path');
const exec=require('node:child_process').execFileSync;
function tokens(helper=path.join(__dirname,'TokenProof.exe')){
 try{
  const sum=require('node:crypto').createHash('sha256').update(fs.readFileSync(helper)).digest('hex');
  if(sum!==fs.readFileSync(helper+'.sha256','ascii').trim())throw Error();
  return exec(helper,[String(process.pid)],{cwd:path.dirname(helper),encoding:'utf8',windowsHide:true,timeout:6000}).trim();
 }catch{throw Error('Не удалось проверить токен Windows. Проверьте установку Project Desk или выберите изолированный запуск.');}
}
function policy(command){
 const root=process.env.SystemRoot;
 const ps=path.join(root,'System32','WindowsPowerShell','v1.0','powershell.exe');
 if(command.toLowerCase()!==ps.toLowerCase())return 'unknown';
 try{
  return exec(ps,['-NoLogo','-NoProfile','-NonInteractive','-Command','Microsoft.PowerShell.Security\\Get-ExecutionPolicy'],{
   cwd:path.dirname(ps),env:{SystemRoot:root,PATH:path.join(root,'System32'),USERPROFILE:process.env.USERPROFILE},
   encoding:'utf8',windowsHide:true,timeout:8000}).trim();
 }catch{return 'unknown';}
}
function inspect(command,args,standard=false,read=tokens,getPolicy=policy){
 const pair=read();
 if(!/^([01]{2}):\1$/.test(pair))throw Error('Токены Project Desk и дочернего процесса различаются. Запуск остановлен.');
 const privileged=pair.slice(0,2)!=='00';
 if(standard&&privileged)throw Error('Запрошены обычные права. Project Desk передаст административный токен. Нужен запуск от обычного пользователя или изолированный рецепт.');
 let executionPolicy=null;
 if(/^(?:powershell|pwsh)\.exe$/i.test(path.win32.basename(command))&&args.some(a=>/^[-/]f(?:i(?:l(?:e)?)?)?(?:$|:)/i.test(a)||/\.ps1$/i.test(a))){
  executionPolicy=getPolicy(command);
  if(executionPolicy==='Restricted')throw Error('PowerShell Restricted запрещает запуск файла. Выберите согласованный исполняемый файл или другой разрешённый рецепт.');
  if(!['RemoteSigned','AllSigned','Unrestricted','Bypass'].includes(executionPolicy))throw Error('Не подтверждена политика запуска файла PowerShell. Проверьте интерпретатор.');
 }
 return {route:'local',parentElevated:pair[0]==='1',parentAdmin:pair[1]==='1',privileged,executionPolicy,
  description:privileged?'ВНИМАНИЕ. У Project Desk административные права. Команда наследует их.':'Обычные права Windows без повышения.'};
}
function verify(expected,command,args,standard=false){
 const current=inspect(command,args,standard);
 if(JSON.stringify(current)!==JSON.stringify(expected))throw Error('Права или политика Windows изменились. Проверьте локальный план заново.');
}
module.exports={inspect,verify,tokens,policy};
