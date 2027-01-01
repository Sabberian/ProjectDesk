'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
const base=path.join(require('node:os').homedir(),'AppData/Local');
const dir=path.join(base,'ProjectDeskP2');
const gate='@ASSET_PIPELINE@/serial_gate.py';
const python=path.join(base,'Programs/Python/Python311/python.exe');
const script=path.join(__dirname,'p2_host.py');
let busy=false;
function matches(root){
 const target=path.resolve(base,'../../@P2_PROJECT_RELATIVE@');
 return path.isAbsolute(gate)&&!target.includes('@P2_')&&process.platform==='win32'&&path.resolve(root)===target&&fs.existsSync(target)&&fs.realpathSync.native(target)===target;
}
function reports(){
 if(!fs.existsSync(dir)||fs.realpathSync.native(dir)!==dir)return [];
 const found=[];
 for(const item of fs.readdirSync(dir,{withFileTypes:true})){
  if(!item.isDirectory()||!/^[a-f0-9-]{36}$/.test(item.name))continue;
  const file=path.join(dir,item.name,'result.json');
  try{
   if(fs.realpathSync.native(file)!==file||fs.statSync(file).size>131072)continue;
   const r=JSON.parse(fs.readFileSync(file,'utf8'));
   if(!['verify','prepare','launch'].includes(r.mode)||!Number.isFinite(r.finished))continue;
   found.push({id:item.name,mode:r.mode,finished:r.finished,ok:r.exitCode===0,
      fileCount:r.files?.length||0,processes:(r.events||[]).map(({pid,exitCode,born,job,terminalConfirmed,assigned,parentExitedFirst})=>({pid,exitCode,born,owned:job===item.name&&assigned===true&&Number.isFinite(born)&&Number.isFinite(terminalConfirmed)&&terminalConfirmed>=born,parentExitedFirst:!!parentExitedFirst}))});
  }catch{/* unfinished or unusable receipt */}
 }
 return found.sort((a,b)=>b.finished-a.finished).slice(0,10);
}
function status(root){
 if(!matches(root))return undefined;
 return {ownerMethod:'p2Host',operations:['prepare','verify'],busy,
    installed:[gate,python,script].every(p=>fs.existsSync(p)),
    startGiB:5.5,commitGiB:12,emergencyGiB:[2,6],game:'owner-only separate approval',reports:reports()};
}
async function run(root,mode){
 if(!matches(root)||!['verify','prepare'].includes(mode))throw Error('Unsupported P2 operation');
 if(busy)throw Error('P2 busy');
 busy=true;
 try{
  fs.mkdirSync(dir,{recursive:true});
  if(fs.realpathSync.native(dir)!==dir)throw Error('Unexpected P2 path');
  const journal=path.join(dir,'admission-'+require('node:crypto').randomUUID()+'.json');
  const output=await new Promise((resolve,reject)=>{
   const child=spawn(python,[gate,'--',python,'-I','-B',script,mode],
    {env:{...process.env,ASSET_AUTHORIZED_START_RAM_GIB:'5.5'},windowsHide:true,cwd:__dirname,stdio:['ignore','pipe','pipe']});
   let out='',err='';
   const log=(code,error)=>fs.writeFileSync(journal,JSON.stringify({mode,code,error,finished:Date.now(),
     stdout:out,stderr:err.replace(/(bearer |token=|password=)[^\s&]+/ig,'$1[redacted]')}),{flag:'wx'});
   child.stdout.on('data',b=>{out+=b;});
   child.stderr.on('data',b=>{err+=b;});
   let failure;
   child.on('error',e=>{failure=e.code;});
   child.on('close',code=>{
    try{log(code,failure);}catch(e){reject(e);return;}
    if(code===0&&!failure)resolve(out);
    else reject(Error('P2 '+mode+' failed. '+path.basename(journal)));
   });
  });
  const id=path.basename(output.trim().split(/\r?\n/).find(x=>x.startsWith(dir+path.sep))||'');
  const r=reports().find(r=>r.id===id&&r.mode===mode);
  if(!r?.ok)throw Error('No terminal P2 result');
  return r;
 }finally{busy=false;}
}
module.exports={run,status,get busy(){return busy;}};
