const fs=require('node:fs'),path=require('node:path'),{createHash,randomUUID}=require('node:crypto');
const {Store,atomic,json,rawAtomic}=require('./store.cjs');
function isWithin(candidate,root){let a=path.resolve(candidate),b=path.resolve(root);if(process.platform==='win32'){a=a.toLowerCase();b=b.toLowerCase();}return a===b||a.startsWith(b+path.sep);}
function safeRelative(relative){if(typeof relative!=='string'||!relative||relative.includes('\\')||relative.includes(':')||path.posix.isAbsolute(relative)||path.posix.normalize(relative)!==relative||relative==='..'||relative.startsWith('../')||relative.split('/').some(s=>/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s)))throw Error('Недопустимый путь в резервной копии');return relative;}
function safePath(root,relative){safeRelative(relative);const target=path.resolve(root,relative);if(!target.startsWith(path.resolve(root)+path.sep))throw Error('Путь за пределами копии');let part=target;while(part!==path.dirname(part)){try{if(fs.lstatSync(part).isSymbolicLink())throw Error('Ссылки и junction-папки не поддерживаются');}catch(e){if(e.code!=='ENOENT')throw e;}part=path.dirname(part);}return target;}
// One reusable synchronous hash buffer per worker/module instance. Taking it out
// of the pool also keeps nested calls independent; only one buffer is retained.
let hashBuffer=null;
function digest(file){
 const fd=fs.openSync(file,'r');let buffer;
 try{buffer=hashBuffer||Buffer.alloc(1024*1024);hashBuffer=null;const h=createHash('sha256');let n;while((n=fs.readSync(fd,buffer,0,buffer.length,null))>0)h.update(buffer.subarray(0,n));return h.digest('hex');}
 finally{try{fs.closeSync(fd);}finally{if(buffer&&!hashBuffer)hashBuffer=buffer;}}
}
function walk(root,{excludeTransient=false,includeWorkspaces=false,maxBytes=4*1024**3,maxFiles=100000}={}){const out=[],directories=[];let bytes=0;const visit=(relative='',depth=0)=>{if(depth>50)throw Error('Слишком глубокая структура проекта');for(const f of fs.readdirSync(relative?safePath(root,relative):root,{withFileTypes:true})){const rel=relative?relative+'/'+f.name:f.name;if(excludeTransient&&(rel==='.history/write.lock'||/^\.history\/state\.sqlite(?:-.*)?$/.test(rel)||(!includeWorkspaces&&(rel.startsWith('.history/workspaces/')||rel==='.history/workspaces'))||rel.startsWith('.cache/')||rel==='.cache'||/\.[a-f0-9-]{36}\.tmp$/i.test(f.name)))continue;const p=safePath(root,rel);if(f.isSymbolicLink())throw Error('Резервное копирование ссылок не поддерживается: '+rel);if(f.isDirectory()){if(directories.length>=maxFiles)throw Error('Слишком много папок');directories.push(rel);visit(rel,depth+1);}else if(f.isFile()){const stat=fs.statSync(p);bytes+=stat.size;if(bytes>maxBytes||out.length>=maxFiles)throw Error('Превышен лимит размера или числа файлов резервной копии');out.push({path:rel,size:stat.size,mtimeMs:stat.mtimeMs});}}};visit();return {files:out,directories,bytes};}
function validateManifest(root){
  const manifestPath=safePath(root,'snapshot.json');if(fs.statSync(manifestPath).size>96*1024*1024)throw Error('Слишком большой манифест');
  const m=json(manifestPath);
  if(m?.format!=='project-desk-snapshot'||![1,2].includes(m.version)||!Array.isArray(m.files)||!m.project||!m.files.some(f=>f?.path==='project.json'))throw Error('Это не резервная копия Project Desk');
  if(typeof m.project.id!=='string'||typeof m.project.name!=='string'||typeof m.createdAt!=='string'||!Number.isFinite(Date.parse(m.createdAt)))throw Error('Повреждены сведения о копии');
  if(m.files.length>(m.version===2?500000:100000))throw Error('Слишком много файлов');let bytes=0;const seen=new Set();
  for(const f of m.files){if(!f||typeof f!=='object')throw Error('Повреждён манифест копии');safeRelative(f.path);const key=f.path.toLowerCase();if(seen.has(key)||!Number.isSafeInteger(f.size)||f.size<0||!/^[a-f0-9]{64}$/.test(f.hash))throw Error('Повреждён манифест копии');seen.add(key);bytes+=f.size;}
  if(bytes>(m.version===2?64:4)*1024**3)throw Error('Резервная копия превышает допустимый размер');if(m.totalBytes!==bytes)throw Error('Размер копии не совпадает с манифестом');return m;
}
function verify(root,onProgress=()=>{}){const m=validateManifest(root),payload=safePath(root,'payload'),actual=walk(payload,{maxBytes:(m.version===2?64:4)*1024**3,maxFiles:m.version===2?500000:100000});if(actual.files.length!==m.files.length)throw Error('Состав файлов не совпадает с манифестом');if(m.directories){if(!Array.isArray(m.directories)||m.directories.length>(m.version===2?500000:100000))throw Error('Некорректный список папок');for(const d of m.directories)safeRelative(d);if(JSON.stringify([...m.directories].sort())!==JSON.stringify([...actual.directories].sort()))throw Error('Состав папок не совпадает с манифестом');}let done=0;for(const f of m.files){const p=safePath(payload,f.path);if(!fs.existsSync(p)||fs.statSync(p).size!==f.size||digest(p)!==f.hash)throw Error('Файл повреждён или изменён: '+f.path);done++;if(done%20===0||done===m.files.length)onProgress({phase:'verify',done,total:m.files.length});}return {manifest:m,files:m.files.length,bytes:actual.bytes,verifiedAt:new Date().toISOString()};}
function snapshot(root,parent,reason='manual',onProgress=()=>{},options={}){
  root=path.resolve(root);parent=path.resolve(parent);if(isWithin(parent,root))throw Error('Папка копий должна находиться вне проекта');fs.mkdirSync(parent,{recursive:true});safePath(parent,'validation');
  require('./sqlite-store.cjs').flush(root,rawAtomic);const s=new Store(root),p=s.project(),name='ProjectDesk-'+p.name.replace(/[^\p{L}\p{N} _-]/gu,'-').slice(0,50)+'-'+new Date().toLocaleDateString('sv-SE')+'-'+randomUUID().slice(0,8),temporary=path.join(parent,'.incomplete-'+randomUUID()),destination=path.join(parent,name);
  fs.mkdirSync(temporary);const payload=path.join(temporary,'payload');fs.mkdirSync(payload);let complete=false;
  try{
    const full=options.full===true,walkOptions={excludeTransient:true,includeWorkspaces:full,maxBytes:(full?64:4)*1024**3,maxFiles:full?500000:100000};const before=walk(root,walkOptions),files=[];let done=0,reusedFiles=0,reusedBytes=0;
    const reuse=new Map();
    if(full&&options.incremental===true){
      const previous=list(parent,p.id).find(copy=>copy.full);
      if(previous){const manifest=validateManifest(previous.path),old=new Map(manifest.files.map(f=>[f.path,f]));
        for(const f of before.files){const candidate=old.get(f.path);if(candidate?.size===f.size){const hash=digest(safePath(root,f.path));if(hash===candidate.hash)reuse.set(f.path,{path:safePath(previous.path,'payload/'+f.path),hash});}if(++done%20===0)onProgress({phase:'compare',done,total:before.files.length});}
        if(previous.reason!=='automatic'&&manifest.files.length===before.files.length&&reuse.size===before.files.length&&JSON.stringify([...(manifest.directories||[])].sort())===JSON.stringify([...before.directories].sort())){
          verify(previous.path,onProgress);const after=walk(root,walkOptions);if(JSON.stringify(before.files)!==JSON.stringify(after.files)||JSON.stringify(before.directories)!==JSON.stringify(after.directories))throw Error('Проект изменился во время проверки контрольной точки');
          return {...previous,reason,verifiedAt:new Date().toISOString(),reusedSnapshot:true,reusedFiles:before.files.length,reusedBytes:before.bytes};
        }
      }
    }
    done=0;let remainingBytes=before.files.reduce((n,f)=>n+(reuse.has(f.path)?0:f.size),0);
    require('./disk-space.cjs').assertSpace(parent,remainingBytes);
    for(const d of before.directories)fs.mkdirSync(safePath(payload,d),{recursive:true});
    for(const f of before.files){const source=safePath(root,f.path),target=safePath(payload,f.path);fs.mkdirSync(path.dirname(target),{recursive:true});let linked=false;const prior=reuse.get(f.path);if(prior){try{fs.linkSync(prior.path,target);linked=true;reusedFiles++;reusedBytes+=f.size;}catch(e){if(!['EXDEV','EPERM','ENOTSUP','ENOENT','EACCES'].includes(e.code))throw e;require('./disk-space.cjs').assertSpace(parent,remainingBytes+f.size);}}
      if(!linked){fs.copyFileSync(source,target,fs.constants.COPYFILE_EXCL);if(!prior)remainingBytes-=f.size;}
      files.push({path:f.path,size:f.size,hash:linked?prior.hash:digest(target)});done++;if(done%20===0||done===before.files.length)onProgress({phase:'copy',done,total:before.files.length});}
    const after=walk(root,walkOptions);if(JSON.stringify(before.files)!==JSON.stringify(after.files)||JSON.stringify(before.directories)!==JSON.stringify(after.directories))throw Error('Проект изменился во время копирования. Повторите создание копии.');
    atomic(path.join(temporary,'snapshot.json'),{format:'project-desk-snapshot',version:full?2:1,full,sharedBackupStorage:reusedFiles>0,reusedFiles,reusedBytes,originRoot:full?root:undefined,id:randomUUID(),createdAt:new Date().toISOString(),reason,project:{id:p.id,name:p.name},files,directories:before.directories,totalBytes:before.bytes});
    verify(temporary,onProgress);fs.renameSync(temporary,destination);complete=true;return {path:destination,name,createdAt:new Date().toISOString(),files:files.length,bytes:before.bytes,projectId:p.id,projectName:p.name,reason,full,reusedFiles,reusedBytes};
  }finally{if(!complete&&path.resolve(temporary).startsWith(parent+path.sep+'.incomplete-'))fs.rmSync(temporary,{recursive:true,force:true,maxRetries:3,retryDelay:100});}
}
function restore(backup,parent,onProgress=()=>{},options={}){
  const checked=verify(backup,onProgress),m=checked.manifest;parent=path.resolve(parent);backup=path.resolve(backup);if(isWithin(parent,backup))throw Error('Восстановление внутрь резервной копии запрещено');fs.mkdirSync(parent,{recursive:true});safePath(parent,'validation');
  const name=options.shortName?'p-'+randomUUID().slice(0,8):'Восстановлено - '+String(m.project.name).replace(/[<>:"/\\|?*\x00-\x1f]/g,'-').slice(0,70)+' - '+randomUUID().slice(0,8),destination=path.join(parent,name),temporary=path.join(parent,'.restore-'+randomUUID());fs.mkdirSync(temporary);let complete=false;
  try{
    for(const d of m.directories||[])fs.mkdirSync(safePath(temporary,d),{recursive:true});
    for(const d of ['tasks','notes','knowledge','instructions','skills','files','chats','checkpoints','.history','.requests'])fs.mkdirSync(safePath(temporary,d),{recursive:true});
    let done=0;for(const f of m.files){const source=safePath(path.join(backup,'payload'),f.path),target=safePath(temporary,f.path);fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(source,target,fs.constants.COPYFILE_EXCL);if(digest(target)!==f.hash)throw Error('Ошибка восстановления: '+f.path);done++;if(done%20===0||done===m.files.length)onProgress({phase:'restore',done,total:m.files.length});}
    const s=new Store(temporary),old=s.project();atomic(s.resolve('project.json'),{...old,root:undefined,id:randomUUID(),name:old.name+' (восстановлено)',restoredFrom:m.project.id,restoredAt:new Date().toISOString()});
    atomic(s.resolve('chats/runtime.json'),{status:'paused',reason:'Проект восстановлен из резервной копии. Продолжение запускается вручную.'});atomic(s.resolve('chats/stream.json'),{});
    const spaces=s.resolve('.orchestrator/workspaces.json');if(m.full===true)require('./workspace-archive.cjs').relocate(s,m.originRoot,destination);else if(fs.existsSync(spaces))atomic(spaces,{version:1,goals:[],proposals:[],restoredFromBackup:true});const queueFile=s.resolve('.orchestrator/state.json'),queue=json(queueFile);if(queue){queue.enabled=false;for(const job of queue.jobs||[]){if(!m.full){delete job.workspacePath;delete job.workspaceBase;delete job.workspaceWritePaths;}if(['running','starting','queued'].includes(job.status)){job.status='paused';job.reason='Восстановлена резервная копия; продолжение вручную.';}}atomic(queueFile,queue);}

    const workerDir=s.resolve('.orchestrator/workers');if(fs.existsSync(workerDir))for(const entry of fs.readdirSync(workerDir,{withFileTypes:true}))if(entry.isDirectory())atomic(s.resolve('.orchestrator/workers/'+entry.name+'/chats/runtime.json'),{status:'paused',reason:'Восстановлена независимая копия; продолжение вручную.'});
    fs.renameSync(temporary,destination);try{if(m.full===true)require('./workspace-archive.cjs').repair(destination);}catch(error){if(isWithin(destination,parent)&&path.dirname(destination)===parent)fs.rmSync(destination,{recursive:true,force:true,maxRetries:3,retryDelay:100});throw error;}complete=true;return new Store(destination).project();
  }finally{if(!complete&&path.resolve(temporary).startsWith(parent+path.sep+'.restore-'))fs.rmSync(temporary,{recursive:true,force:true,maxRetries:3,retryDelay:100});}
}
function list(parent,projectId){if(!fs.existsSync(parent))return [];const out=[];for(const f of fs.readdirSync(parent,{withFileTypes:true})){if(!f.isDirectory()||f.isSymbolicLink()||f.name.startsWith('.'))continue;try{const p=path.join(parent,f.name),m=validateManifest(p);if(!projectId||m.project.id===projectId)out.push({path:p,name:f.name,createdAt:m.createdAt,projectId:m.project.id,projectName:m.project.name,files:m.files.length,bytes:m.totalBytes,reason:m.reason,full:m.full===true});}catch{}}return out.sort((a,b)=>b.createdAt.localeCompare(a.createdAt));}
// Display-only cache: restoration, reuse and cleanup always call fresh validators.
const displaySummaries=new Map();
// Force small independent strings rather than retaining slices of large JSON.
const displayText=(value,max)=>Buffer.from(value.slice(0,max),'utf8').toString('utf8');
function listForDisplay(parent,projectId){
 if(!fs.existsSync(parent))return [];const out=[];
 for(const entry of fs.readdirSync(parent,{withFileTypes:true})){
  if(!entry.isDirectory()||entry.isSymbolicLink()||entry.name.startsWith('.'))continue;
  const root=path.join(parent,entry.name),key=path.resolve(root);
  try{
   const file=safePath(root,'snapshot.json'),stat=fs.statSync(file),stamp=[stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs].join(':');
   let cached=displaySummaries.get(key);
   if(!cached||cached.stamp!==stamp){
    const m=validateManifest(root);if(m.project.id.length>200)throw Error('Invalid display identity');
    const summary={path:root,name:entry.name,createdAt:new Date(m.createdAt).toISOString(),projectId:displayText(m.project.id,200),projectName:displayText(m.project.name,512),files:m.files.length,bytes:m.totalBytes,reason:typeof m.reason==='string'?displayText(m.reason,100):null,full:m.full===true};
    cached={stamp,summary};
   }
   displaySummaries.delete(key);displaySummaries.set(key,cached);while(displaySummaries.size>128)displaySummaries.delete(displaySummaries.keys().next().value);
   if(!projectId||cached.summary.projectId===projectId)out.push({...cached.summary});
  }catch{displaySummaries.delete(key);}
 }
 return out.sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
}
module.exports={listForDisplay,isWithin,safeRelative,safePath,digest,walk,validateManifest,verify,snapshot,restore,list};
