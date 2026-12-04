const path=require('node:path'),{execFile}=require('node:child_process');

// Creation time is required: a recycled PID is not the process we own.
function tree(rows,roots){
 const selected=new Set(roots);
 for(let changed=true;changed;){changed=false;for(const row of rows)if(selected.has(row.parentPid)&&!selected.has(row.pid)){selected.add(row.pid);changed=true;}}
 return rows.filter(row=>selected.has(row.pid));
}
function remaining(rows,identities){
 if(!Array.isArray(identities)||identities.some(p=>!Number.isInteger(p.pid)||p.pid<=0||typeof p.createdAt!=='string'||!p.createdAt))throw Error('Нет проверяемой идентичности процессов');
 return identities.filter(old=>rows.some(row=>row.pid===old.pid&&row.createdAt===old.createdAt));
}
async function snapshot(){
 if(process.platform!=='win32')throw Error('Проверка завершения процессов доступна только в Windows');
 const script="$ErrorActionPreference='Stop'; @(Get-CimInstance Win32_Process | Where-Object { $null -ne $_.CreationDate } | ForEach-Object { @{pid=[int]$_.ProcessId; parentPid=[int]$_.ParentProcessId; createdAt=$_.CreationDate.ToUniversalTime().ToString('o')} }) | ConvertTo-Json -Compress";
 const executable=path.join(process.env.SystemRoot||process.env.SYSTEMROOT,'System32/WindowsPowerShell/v1.0/powershell.exe');
 return new Promise((resolve,reject)=>execFile(executable,['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{windowsHide:true,timeout:10000,maxBuffer:4*1024**2},(error,stdout)=>{if(error)return reject(Error('Не подтверждено состояние процессов: '+error.message));try{const rows=JSON.parse(stdout);if(!Array.isArray(rows)||rows.some(p=>!Number.isInteger(p.pid)||typeof p.createdAt!=='string'||!p.createdAt))throw Error('Неполный снимок процессов');resolve(rows);}catch(e){reject(e);}}));
}
module.exports={tree,remaining,snapshot};
