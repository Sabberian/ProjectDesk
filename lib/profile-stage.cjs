'use strict';
// Owner-only provisioning of a closed, disposable source. No source deletion.
const fs=require('node:fs'),path=require('node:path');
const {digest}=require('./backups.cjs'),{hash}=require('./runner-receipts.cjs');
const {assertProfileSpace}=require('./profile-space.cjs');
function directory(root){
 if(!path.isAbsolute(root)||fs.realpathSync.native(root)!==root||!fs.lstatSync(root).isDirectory())throw Error('Нужен существующий каталог без ссылок');
}
function list(root,{archiveInput=false}={}){
 directory(root);
 const files=[],dirs=[];
 function walk(rel,depth){
  if(depth>40||files.length+dirs.length>50000)throw Error('Превышен размер профиля');
  const full=path.join(root,rel);const st=fs.lstatSync(full);
  if(st.isSymbolicLink()||st.nlink>1&&st.isFile()&&!(archiveInput&&/^(?:\.?minecraft\/)?mods\/[^/]+\.jar$/i.test(rel)))throw Error('Ссылки профиля не поддерживаются');
  if(st.isDirectory()){
   if(rel)dirs.push(rel);
   for(const name of fs.readdirSync(full).sort())walk(rel?rel+'/'+name:name,depth+1);
  }else if(st.isFile()){
   const type=/^(?:\.?minecraft\/)?saves\//i.test(rel)?'worlds':/^(?:\.?minecraft\/)?mods\/[^/]+\.jar$/i.test(rel)?'jars':'profile';
   files.push({rel,type,bytes:st.size,sha256:digest(full)});
  }else throw Error('Неизвестный тип файла');
 }
 walk('',0);
 return {files,dirs};
}
function stage({source,output,cache,expected},measurement){
 directory(source);directory(cache);
 const parent=path.dirname(output);directory(parent);
 if(!/^[A-Za-z0-9._ -]{1,110}$/.test(path.basename(output))||/[. ]$/.test(output)||fs.existsSync(output))throw Error('Требуется новый профиль');
 const paths=[source,output,cache].map(x=>path.resolve(x).toLowerCase()+path.sep);
 if(paths.some((x,i)=>paths.some((y,j)=>i!==j&&x.startsWith(y))))throw Error('Области пересекаются');
 const snapshot=list(source,{archiveInput:true}),pin=hash(snapshot);
 if(expected!==undefined&&expected!==pin)throw Error('Состав исходной копии изменился');
 const plan={profile:[{path:output,bytes:0}],temporary:[],artifacts:[],jars:[],worlds:[]};
 const missing=new Map(),hits=new Map();
 for(const f of snapshot.files){
  plan[f.type].push({path:path.join(output,f.rel),bytes:f.bytes,sha256:f.sha256});
  if(f.type!=='jars')continue;
  const file=path.join(cache,f.sha256+'.jar');
  if(!fs.existsSync(file))missing.set(file,f);
  else{
   const st=fs.lstatSync(file);
   if(!st.isFile()||st.nlink!==1||st.size!==f.bytes||digest(file)!==f.sha256)throw Error('Повреждён кэш JAR');
   hits.set(file,f);
  }
 }
 for(const [file,f] of missing)plan.artifacts.push({path:file,bytes:f.bytes});
 const {volumes}=assertProfileSpace(plan,measurement);
 const report={pin,volumes:volumes.map(({allocations,...v})=>v),worldFiles:plan.worlds.length,reused:hits.size,newJars:missing.size};
 if(expected===undefined)return report;
 function copy(src,dst,f){
  if(!fs.lstatSync(src).isFile()||fs.realpathSync.native(src)!==src)throw Error('Путь изменился');
  fs.copyFileSync(src,dst,fs.constants.COPYFILE_EXCL);
  if(digest(dst)!==f.sha256)throw Error('SHA-256 не совпадает');
 }
 for(const [file,f] of missing){
  const draft=file+'.'+require('node:crypto').randomUUID()+'.part';
  try{copy(path.join(source,f.rel),draft,f);fs.linkSync(draft,file);}
  finally{if(fs.existsSync(draft))fs.unlinkSync(draft);}
 }
 const temp=fs.mkdtempSync(path.join(parent,'.profile-'));
 try{
  for(const d of snapshot.dirs)fs.mkdirSync(path.join(temp,d));
  for(const f of snapshot.files)copy(f.type==='jars'?path.join(cache,f.sha256+'.jar'):path.join(source,f.rel),path.join(temp,f.rel),f);
  if(hash(list(temp))!==pin||hash(list(source,{archiveInput:true}))!==pin||fs.existsSync(output))throw Error('Профиль изменился');
  fs.renameSync(temp,output);
 }catch(e){if(fs.existsSync(temp)&&fs.realpathSync.native(temp)===temp&&path.dirname(temp)===parent)fs.rmSync(temp,{recursive:true,force:true});throw e;}
 return {...report,published:true};
}
module.exports={stage,list};
if(require.main===module){
 const [source,output,cache,expected]=process.argv.slice(2);
 if(process.argv.length<5||process.argv.length>6)throw Error('SOURCE NEW_PROFILE CACHE [PIN]');
 console.log(JSON.stringify(stage({source,output,cache,expected})));
}
