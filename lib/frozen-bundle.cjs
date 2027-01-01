'use strict';
// A closed data-package recipe. Nothing from payload/ is loaded as program code.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
function runtime(){
 const sum=file=>{
  if(!path.isAbsolute(file)||fs.statSync(file).size>512*1024**2)throw Error('unknown runtime module');
  const fd=fs.openSync(file,'r'),h=crypto.createHash('sha256'),buf=Buffer.alloc(262144);
  try{for(let n;(n=fs.readSync(fd,buf,0,buf.length,null));)h.update(buf.subarray(0,n));return h.digest('hex');}
  finally{fs.closeSync(fd);}
 };
 const modules=process.report.getReport().sharedObjects;
 if(!modules.length||process.platform!=='win32'||process.env.NODE_OPTIONS||process.execArgv.length)throw Error('unknown runtime');
 return {node:process.version,platform:process.platform,arch:process.arch,executable:sum(process.execPath),builder:sum(__filename),
  modules:[...new Set(modules)].sort().map(f=>[path.basename(f),sum(f)])};
}
function bundle(root){
 const file=path.join(root,'bundle-lock.json');
 if(!fs.lstatSync(file).isFile()||fs.statSync(file).size>256*1024)throw Error('invalid lock');
 const lock=JSON.parse(fs.readFileSync(file,'utf8'));
 if(lock.version!==1||!Array.isArray(lock.files)||!lock.files.length||lock.files.length>512)throw Error('invalid inventory');
 const known=new Map();let total=0;
 function scan(dir){
  if(dir.split('/').length>16)throw Error('depth');
  for(const name of fs.readdirSync(path.join(root,dir)).sort()){
   if(!/^[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,100}$/.test(name))throw Error('unsupported path');
   const rel=dir+'/'+name,full=path.join(root,rel),s=fs.lstatSync(full);
   if(s.isDirectory())scan(rel);
   else if(s.isFile()&&s.nlink===1&&(total+=s.size)<=8*1024**2)known.set(rel,fs.readFileSync(full));
   else throw Error('untracked or oversized input');
  }
 }
 if(!fs.lstatSync(path.join(root,'payload')).isDirectory())throw Error('invalid payload');
 scan('payload');
 if(known.size!==lock.files.length)throw Error('inventory changed');
 const rows=lock.files.map(f=>{
  const data=known.get(f.path);
  if(!data||!['source','package','snapshot'].includes(f.kind)||typeof f.version!=='string'||!/^[a-zA-Z0-9_.+-]{1,80}$/.test(f.version)||sha(data)!==f.sha256)throw Error('unverified input');
  known.delete(f.path);
  return [f.path,f.kind,f.version,f.sha256,data.toString('base64')];
 });
 const data=Buffer.from(JSON.stringify({version:1,files:rows.sort((a,b)=>a[0]<b[0]?-1:1)}));
 const output=sha(data);
 if(lock.output!==output)throw Error('output SHA-256 mismatch');
 return {data,output,files:rows.length};
}
if(require.main===module){
 const root=process.cwd();
 const names=fs.readdirSync(root);
 if(names.some(x=>!['frozen-bundle.cjs','bundle-lock.json','payload'].includes(x)&&!/^\.pd-temp-[a-zA-Z0-9]{6}$/.test(x)))throw Error('unknown input');
 const start=runtime(),result=bundle(root);
 if(JSON.stringify(start)!==JSON.stringify(runtime()))throw Error('runtime changed');
 fs.mkdirSync('out');fs.writeFileSync('out/bundle.json',result.data,{flag:'wx'});
 fs.writeFileSync('out/identity.json',JSON.stringify({runtime:start,output:result.output,files:result.files}),{flag:'wx'});
 console.log('verified package',result.files,result.output);
}
module.exports={bundle};
