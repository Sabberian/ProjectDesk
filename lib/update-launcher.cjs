const fs=require('node:fs');
const path=require('node:path');
const {spawn}=require('node:child_process');

const quote=value=>"'"+value.replaceAll("'","''")+"'";

function startProcess(powershell,script,job,env){
  const cwd=path.dirname(script);
  const command=[
    "$ErrorActionPreference='Stop'",
    "$ProgressPreference='SilentlyContinue'",
    "$env:PSModulePath=Join-Path $PSHOME 'Modules'",
    "$helper=Start-Process -FilePath "+quote(powershell)+
      " -ArgumentList "+quote('-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "'+script+'" -Plan "'+job+'"')+
      ' -WorkingDirectory '+quote(cwd)+' -WindowStyle Hidden -RedirectStandardOutput '+quote(job+'.helper.log')+
      ' -RedirectStandardError '+quote(job+'.helper-errors.log')+' -PassThru',
    '[Console]::WriteLine($helper.Id)'
  ].join('; ');
  return new Promise((resolve,reject)=>{
    const child=spawn(powershell,['-NoLogo','-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(command,'utf16le').toString('base64')],{
      cwd,env,stdio:['ignore','pipe','pipe'],windowsHide:true
    });
    let output='',errors='';
    const timer=setTimeout(()=>{child.kill();reject(Error('Превышено время запуска помощника'));},10000);
    child.stdout.on('data',chunk=>{
      output+=chunk;
      // The helper can inherit a Windows pipe handle. Wait for the PID
      // line, not for EOF, which might only come after installation.
      const line=output.match(/^([1-9]\d*)\r?\n/);
      if(!line)return;
      clearTimeout(timer);
      resolve(Number(line[1]));
      child.stdout.destroy();
      child.stderr.destroy();
      child.unref();
    });
    child.stderr.on('data',chunk=>{errors+=chunk;});
    child.once('error',error=>{clearTimeout(timer);reject(error);});
    child.once('close',code=>{
      clearTimeout(timer);
      const pid=Number(output.trim());
      if(code===0&&Number.isInteger(pid)&&pid>0)resolve(pid);
      else reject(Error('Не удалось запустить помощник: '+errors.trim().slice(-600)));
    });
  });
}

async function launchHelper(script,job,{nonce,timeout=15000}={}){
  const powershell=path.join(process.env.SystemRoot||'C:\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const env={...process.env};
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  const pid=await startProcess(powershell,script,job,env);
  const deadline=Date.now()+timeout;
  while(Date.now()<deadline){
    let ready;
    try{ready=JSON.parse(fs.readFileSync(job+'.ready','utf8'));}catch(error){if(error.code!=='ENOENT')throw error;}
    if(ready?.pid===pid&&ready.nonce===nonce)return pid;
    try{process.kill(pid,0);}catch(error){if(error.code==='ESRCH')break;throw error;}
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  const log=job+'.helper-errors.log';
  const detail=fs.existsSync(log)?fs.readFileSync(log,'utf8').trim().slice(-600):'';
  throw Error((detail||'Помощник не подтвердил готовность')+'. Журнал: '+log);
}

module.exports={launchHelper};
