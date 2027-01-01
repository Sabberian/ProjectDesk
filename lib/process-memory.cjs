const path=require('node:path'),{execFile}=require('node:child_process');
function summarize(rows,roots,excluded=[],owners={}){
 const byId=new Map(rows.map(row=>[row.pid,row])),blocked=new Set(excluded),groups=new Map(),sessions=new Map();
 for(const pid of roots)if(byId.has(pid)&&!blocked.has(pid))groups.set(pid,'service');
 for(const row of rows)if(row.isRelay&&!blocked.has(row.pid)){
   groups.set(row.pid,'agents');
   // The detached host has no observable link to a particular parent client.
   // Attribute only its own verified tree, never guess from clock proximity.
   if(row.createdAt)sessions.set(row.pid,'relay-'+require('node:crypto').createHash('sha256').update(JSON.stringify([row.pid,row.createdAt])).digest('hex').slice(0,12));
 }
 for(const [role,pids] of Object.entries(owners))for(const ref of pids){
   const pid=typeof ref==='number'?ref:ref.pid,row=byId.get(pid);
   if(ref.deskSession){
    const stamp=Date.parse(row?.createdAt),s=ref.deskSession;
    if(!Number.isFinite(stamp)||stamp<s.launchStarted-20||stamp>s.launchEnded+20)continue;
    sessions.set(pid,s.id);
   }
   if(row&&!blocked.has(pid)&&(role!=='ui'||row.isDesk))groups.set(pid,role);
 }
 for(let changed=true;changed;){
   changed=false;
   for(const row of rows){
     if(blocked.has(row.pid)||groups.has(row.pid)||!groups.has(row.parentPid))continue;
     const parent=byId.get(row.parentPid);
     if(parent.createdAt&&(!row.createdAt||row.createdAt<parent.createdAt))continue;
     const group=groups.get(row.parentPid);
     if(sessions.has(row.parentPid))sessions.set(row.pid,sessions.get(row.parentPid));
     groups.set(row.pid,group==='agents'&&!/^codex(\.exe)?$/i.test(row.name)?'tools':group);
     changed=true;
   }
 }
 const selected=[...groups].map(([pid,group])=>({...byId.get(pid),group})),mb=n=>Math.round(n/1048576*10)/10;
 const totals=items=>({workingSetMB:mb(items.reduce((n,p)=>n+p.workingSet,0)),privateMB:mb(items.reduce((n,p)=>n+p.privateBytes,0))});
 const breakdown=Object.fromEntries(['service','ui','agents','tools'].map(group=>[group,totals(selected.filter(row=>row.group===group))]));
 return {sampledAt:new Date().toISOString(),processes:selected.map(p=>({pid:p.pid,parentPid:p.parentPid,name:p.name,createdAt:p.createdAt,sessionId:sessions.get(p.pid)||null,group:p.group,workingSetMB:mb(p.workingSet),privateMB:mb(p.privateBytes)})),
   ...totals(selected),breakdown,scope:'verified-process-trees',note:'Shared pages can appear multiple times. Unlinked processes are excluded.'};
}
function measure(roots,{desktopPid,children=[],relayPath}={}){if(process.platform!=='win32')return Promise.reject(Error('Измерение процессов поддерживается в Windows'));if(!Array.isArray(roots)||roots.some(pid=>!Number.isInteger(pid)||pid<=0))return Promise.reject(Error('Некорректный процесс'));
 const script="$ErrorActionPreference='Stop'; $items=@(Get-CimInstance Win32_Process | ForEach-Object { @{pid=[int]$_.ProcessId; parentPid=[int]$_.ParentProcessId; name=$_.Name; createdAt=if($_.CreationDate){$_.CreationDate.ToUniversalTime().ToString('o')}else{$null}; isDesk=($_.ExecutablePath -eq $env:PD_MEASURE_DESK); isRelay=($env:PD_MEASURE_RELAY -and $_.ExecutablePath -eq $env:PD_MEASURE_RELAY -and $_.CommandLine -match ' --relay ProjectDeskConsent-[a-f0-9]{32} [a-f0-9]{32}$'); workingSet=[double]$_.WorkingSetSize; privateBytes=[double]$_.PrivatePageCount} }); @{rows=$items; excluded=$PID} | ConvertTo-Json -Compress -Depth 4";
 return new Promise((resolve,reject)=>execFile(path.join(Object.entries(process.env).find(([key])=>key.toUpperCase()==='SYSTEMROOT')?.[1], 'System32/WindowsPowerShell/v1.0/powershell.exe'),['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],{env:{...process.env,PD_MEASURE_DESK:process.execPath,PD_MEASURE_RELAY:relayPath||''},windowsHide:true,timeout:10000,maxBuffer:4*1024**2},(error,stdout)=>{if(error)return reject(Error('Не удалось измерить процессы: '+error.message));try{const result=JSON.parse(stdout);resolve(summarize(result.rows,roots,[result.excluded],{
   ui:desktopPid&&desktopPid!==process.pid?[desktopPid]:[],
   agents:children.filter(child=>child?.pid&&child.exitCode==null&&child.signalCode==null).map(child=>({pid:child.pid,deskSession:child.deskSession}))
 }));}catch(e){reject(e);}}));
}
module.exports={summarize,measure};
