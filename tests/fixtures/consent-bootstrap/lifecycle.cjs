const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
const mode=process.argv[2],file=process.argv[3];
if(mode==='child')setInterval(()=>fs.writeFileSync(file+'.heartbeat',String(Date.now())),100);
else{
  const child=spawn(process.execPath,[__filename,'child',file],{windowsHide:true,stdio:'ignore'});child.unref();
  fs.writeFileSync(file,JSON.stringify({parent:process.pid,child:child.pid}));
  if(mode==='success'||mode==='error')setTimeout(()=>process.exit(mode==='success'?0:7),300);
  else setInterval(()=>{},1000);
}
