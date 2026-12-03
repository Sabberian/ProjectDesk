const fs=require('node:fs'),path=require('node:path'),readline=require('node:readline'),{spawnSync}=require('node:child_process');
const {CodexArchive}=require('../lib/codex-archive.cjs');
const id='12345678-1234-1234-1234-123456789bbb';
async function sample(mode,root){
 if(!['legacy','streamed'].includes(mode))throw Error('Unknown sample');const home=path.join(root,'home'),file=path.join(home,'sessions','rollout-'+id+'.jsonl'),out=path.join(root,mode);fs.mkdirSync(out);
 global.gc?.();const before=process.memoryUsage(),peak={rss:before.rss,heapUsed:before.heapUsed,external:before.external},measure=()=>{const m=process.memoryUsage();for(const key of Object.keys(peak))peak[key]=Math.max(peak[key],m[key]);};
 const timer=setInterval(measure,10),started=performance.now();let count;
 try{
  if(mode==='legacy'){
   fs.copyFileSync(file,path.join(out,'session.jsonl'));const messages=[];
   for await(const line of readline.createInterface({input:fs.createReadStream(file),crlfDelay:Infinity})){const row=JSON.parse(line),p=row.payload;messages.push({id:id+'-'+messages.length,role:p.role,text:p.content[0].text,createdAt:row.timestamp});}
   fs.writeFileSync(path.join(out,'messages.json'),JSON.stringify(messages,null,2));count=messages.length;measure();
  }else{const archive=new CodexArchive(out),result=await archive.import(home);if(result.errors.length)throw Error(JSON.stringify(result.errors));count=archive.index()[0].messages;measure();}
 }finally{clearInterval(timer);}
 if(count!==20000)throw Error('Incomplete import');const elapsedMs=performance.now()-started;global.gc?.();return {mode,count,elapsedMs,before,sampledPeak:peak,afterGC:process.memoryUsage()};
}
(async()=>{
 if(process.argv[2]==='--sample'){console.log(JSON.stringify(await sample(process.argv[3],process.argv[4])));return;}
 const root=fs.mkdtempSync(path.resolve(__dirname,'../.work/import-benchmark-')),sessions=path.join(root,'home/sessions');fs.mkdirSync(sessions,{recursive:true});const file=path.join(sessions,'rollout-'+id+'.jsonl'),fd=fs.openSync(file,'wx');
 try{for(let i=0;i<20000;i++)fs.writeSync(fd,JSON.stringify({type:'response_item',timestamp:'2026-01-01T00:00:00Z',payload:{type:'message',role:i?'assistant':'user',content:[{type:'output_text',text:'Message '+i+' '+ 'Unicode archive 😀 '.repeat(60)}]}})+'\n');}finally{fs.closeSync(fd);}
 const samples=[];for(const mode of ['legacy','streamed']){const r=spawnSync(process.execPath,['--expose-gc',__filename,'--sample',mode,root],{encoding:'utf8',windowsHide:true,maxBuffer:1024*1024});if(r.error)throw r.error;if(r.status!==0)throw Error(r.stderr||'Sample failed');samples.push(JSON.parse(r.stdout));}
 const result={scope:'20,000-message local JSONL import in isolated sequential Node processes; baseline reproduces the former accumulate-all-message strategy; memory sampled at 10ms and completion',bytes:fs.statSync(file).size,samples};fs.writeFileSync(path.join(root,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({root,bytes:result.bytes,samples:samples.map(s=>({mode:s.mode,elapsedMs:Math.round(s.elapsedMs),sampledPeakRSSMiB:Math.round(s.sampledPeak.rss/1048576),sampledPeakHeapMiB:Math.round(s.sampledPeak.heapUsed/1048576)}))}));
})().catch(e=>{console.error(e.message);process.exitCode=1;});
