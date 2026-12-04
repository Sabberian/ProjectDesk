const fs=require('node:fs'),path=require('node:path'),{createHash,randomUUID}=require('node:crypto');
const {atomic}=require('./store.cjs'),{safePath}=require('./backups.cjs');
const version=/^\d+\.\d+\.\d+$/;
function validate(value,current){
 if(value?.format!=='project-desk-local-update'||value.schema!==1||!version.test(value.version)||value.fromVersion!==current||!version.test(current))throw Error('Неверный пакет или исходная версия обновления');
 if(!/^[a-f0-9]{40}$/.test(value.sourceRevision))throw Error('Не указан commit исходного кода');
 if(value.nativeResources!==undefined)require('./native-update-resources.cjs').validate(value.nativeResources);
 for(const [key,v] of [['installer',value.version],['rollback',current]]){
  const f=value[key];if(!f||f.file!==`ProjectDesk-Setup-${v}.exe`||!Number.isSafeInteger(f.size)||f.size<1||f.size>512*1024**2||!/^[a-f0-9]{64}$/.test(f.sha256))throw Error('Неверный установщик в пакете: '+key);
 }
 return value;
}
async function hash(file){const h=createHash('sha256');for await(const chunk of fs.createReadStream(file))h.update(chunk);return h.digest('hex');}
async function verify(file,entry){const stat=await fs.promises.lstat(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.size!==entry.size||await hash(file)!==entry.sha256)throw Error('SHA-256, размер или тип файла не совпали: '+entry.file);}
async function importPackage(manifest,home,current){
 manifest=path.resolve(manifest);const source=path.dirname(manifest);
 safePath(source,path.basename(manifest));
 const stat=await fs.promises.lstat(manifest);if(!stat.isFile()||stat.size>32768)throw Error('Неверный размер манифеста');
 const bytes=await fs.promises.readFile(manifest),m=validate(JSON.parse(bytes),current);
 const a=m.version.split('.').map(Number),b=current.split('.').map(Number);
 if(!a.some((n,i)=>n>b[i]&&a.slice(0,i).every((p,j)=>p===b[j])))throw Error('Выберите более новую версию');
 const entries=[{...m.rollback,version:current},{...m.installer,version:m.version}];
 const cached=entry=>safePath(home,'updates/installers/'+entry.version+'/'+entry.file);
 // Validate the pair before any copy; verified cache bytes need no duplicate staging.
 const missing=[];for(const entry of entries){await verify(safePath(source,entry.file),entry);if(fs.existsSync(cached(entry)))await verify(cached(entry),entry);else missing.push(entry);}
 const staging=safePath(home,'updates/imports/'+randomUUID()),space=require('./disk-space.cjs');
 const initialBytes=missing.reduce((n,e)=>n+e.size,0);
 const check=(stageBytes,cacheBytes)=>space.assertAllocations([{label:'local-update-stage',path:home,bytes:stageBytes},{label:'local-update-cache',path:home,bytes:cacheBytes}],{purpose:'импорта обновления'});
 const storagePreflight={measuredAt:new Date().toISOString(),scope:'installer staging and cache only',volumes:check(initialBytes,initialBytes)};
 await fs.promises.mkdir(staging,{recursive:true});
 try{
  // Verify BOTH copies before publishing either. A failed import cannot replace
  // an existing verified installer or expose a half-verified candidate.
  let remaining=initialBytes;
  for(const entry of missing){
   check(remaining,initialBytes);
   const input=safePath(source,entry.file);
   const output=safePath(staging,entry.file);await fs.promises.copyFile(input,output,fs.constants.COPYFILE_EXCL);await verify(output,entry);
   remaining-=entry.size;
  }
  for(const entry of entries){
   const folder=safePath(home,'updates/installers/'+entry.version);await fs.promises.mkdir(folder,{recursive:true});
   const target=safePath(folder,entry.file);
   if(!fs.existsSync(target)){check(0,entries.filter(e=>!fs.existsSync(cached(e))).reduce((n,e)=>n+e.size,0));await fs.promises.copyFile(safePath(staging,entry.file),target,fs.constants.COPYFILE_EXCL);}
   await verify(target,entry);
   atomic(safePath(folder,'verified.json'),{version:entry.version,size:entry.size,sha256:entry.sha256,source:'local',verifiedAt:new Date().toISOString()});
  }
  const candidate={version:m.version,fromVersion:current,sha256:m.installer.sha256,fromSha256:m.rollback.sha256,sourceRevision:m.sourceRevision,manifestSha256:createHash('sha256').update(bytes).digest('hex'),storagePreflight,importedAt:new Date().toISOString()};
  if(require('./update-compatibility.cjs').compatible(m.dataCompatibility))candidate.dataCompatibility=m.dataCompatibility;
  if(m.nativeResources)candidate.nativeResources=require('./native-update-resources.cjs').validate(m.nativeResources);
  atomic(safePath(home,'updates/local-candidate.json'),candidate);return candidate;
 }finally{await fs.promises.rm(staging,{recursive:true,force:true});}
}
module.exports={validate,importPackage,hash};
