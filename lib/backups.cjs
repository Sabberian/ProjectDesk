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
    const full=options.full===true,walkOptions={excludeTransient:true,includeWorkspaces:full,maxBytes:64*1024**3,maxFiles:500000};const before=walk(root,walkOptions),files=[];let done=0,reusedFiles=0,reusedBytes=0;
    const reuse=new Map();
    onProgress({phase:'estimate',done:0,total:before.files.length,logicalBytes:before.bytes});
    if(options.incremental===true){
      const copies=list(parent,p.id),previous=copies.find(copy=>copy.full===full);
      if(copies.length){
        // Reuse bytes across snapshot kinds, never reuse a different restore contract.
        const waiting=new Map(),remainingLinks=new Map();
        for(const f of before.files){
          const key=f.size+':'+digest(safePath(root,f.path));
          if(!waiting.has(key))waiting.set(key,[]);
          waiting.get(key).push(f.path);
          if(++done%20===0)onProgress({phase:'compare',done,total:before.files.length});
        }
        let exact=false;
        for(const copy of previous?[previous,...copies.filter(c=>c!==previous)]:copies){
          const m=validateManifest(copy.path);
          if(m.project.id!==p.id)throw Error('Изменился проект копии');
          if(copy===previous&&full&&m.full===true&&m.reason!=='automatic'&&m.originRoot===root&&m.files.length===before.files.length){
            const paths=new Map(m.files.map(f=>[f.path,f.size+':'+f.hash]));
            exact=JSON.stringify([...(m.directories||[])].sort())===JSON.stringify([...before.directories].sort())&&
              [...waiting].every(([key,names])=>names.every(name=>paths.get(name)===key));
          }
          for(const f of m.files){
            const key=f.size+':'+f.hash,names=waiting.get(key);
            if(!names)continue;
            // Empty files occupy no data clusters. Spreading them across one
            // NTFS link group can exhaust the per-file limit in a single copy.
            if(!f.size){waiting.delete(key);continue;}
            const source=safePath(copy.path,'payload/'+f.path);
            const stat=fs.lstatSync(source,{bigint:true});
            const inode=stat.dev+':'+stat.ino;
            // An old manifest may outlive its bytes. Do not propagate silent corruption
            // into a new daily point. The current project remains the source of truth.
            if(reason==='automatic'&&!remainingLinks.has(inode)&&digest(source)!==f.hash){
              remainingLinks.set(inode,0);continue;
            }
            let spare=remainingLinks.get(inode)??Math.max(0,1000-Number(stat.nlink));
            while(spare>0&&names.length){
              reuse.set(names.pop(),{path:source,hash:f.hash});spare--;
            }
            remainingLinks.set(inode,spare);
            if(!names.length)waiting.delete(key);
          }
          if(!waiting.size)break;
        }
        if(exact){
          verify(previous.path,onProgress);const after=walk(root,walkOptions);if(JSON.stringify(before.files)!==JSON.stringify(after.files)||JSON.stringify(before.directories)!==JSON.stringify(after.directories))throw Error('Проект изменился во время проверки контрольной точки');
          return {...previous,reason,verifiedAt:new Date().toISOString(),reusedSnapshot:true,reusedFiles:before.files.length,reusedBytes:before.bytes};
        }
      }
    }
    done=0;let remainingBytes=before.files.reduce((n,f)=>n+(reuse.has(f.path)?0:f.size),0);
    const automatic=reason==='automatic',reserve=automatic?Math.max(4*1024**3,options.reserveBytes||0):64*1024**2;
    if(automatic&&options.limitGiB){
      const used=require('./backup-storage.cjs').optimize(parent,p.id,null,onProgress).unique;
      if(used+remainingBytes>options.limitGiB*1024**3)throw Error('Превышен лимит данных снимков проекта. Проверьте раздел «Хранилище».');
    }
    const space=require('./disk-space.cjs').assertSpace(parent,remainingBytes,{reserve});
    onProgress({phase:'copy',done:0,total:before.files.length,logicalBytes:before.bytes,plannedBytes:remainingBytes,availableBytes:space.available,reserveBytes:reserve});
    for(const d of before.directories)fs.mkdirSync(safePath(payload,d),{recursive:true});
    for(const f of before.files){const source=safePath(root,f.path),target=safePath(payload,f.path);fs.mkdirSync(path.dirname(target),{recursive:true});let linked=false;const prior=reuse.get(f.path);if(prior){try{fs.linkSync(prior.path,target);linked=true;reusedFiles++;reusedBytes+=f.size;}catch(e){if(automatic&&options.limitGiB)throw e;if(!['EMLINK','EXDEV','EPERM','ENOTSUP','ENOENT','EACCES'].includes(e.code))throw e;require('./disk-space.cjs').assertSpace(parent,remainingBytes+f.size,{reserve});}}
      if(!linked){if(automatic&&done%500===0)require('./disk-space.cjs').assertSpace(parent,remainingBytes,{reserve});fs.copyFileSync(source,target,fs.constants.COPYFILE_EXCL);if(!prior)remainingBytes-=f.size;}
      files.push({path:f.path,size:f.size,hash:linked?prior.hash:digest(target)});done++;if(done%20===0||done===before.files.length)onProgress({phase:'copy',done,total:before.files.length});}
    const after=walk(root,walkOptions);if(JSON.stringify(before.files)!==JSON.stringify(after.files)||JSON.stringify(before.directories)!==JSON.stringify(after.directories))throw Error('Проект изменился во время копирования. Повторите создание копии.');
    atomic(path.join(temporary,'snapshot.json'),{format:'project-desk-snapshot',version:snapshotVersion(before,full),full,sharedBackupStorage:reusedFiles>0,reusedFiles,reusedBytes,originRoot:full?root:undefined,id:randomUUID(),createdAt:new Date().toISOString(),reason,project:{id:p.id,name:p.name},files,directories:before.directories,totalBytes:before.bytes});
    verify(temporary,onProgress);fs.renameSync(temporary,destination);complete=true;return {path:destination,name,createdAt:new Date().toISOString(),files:files.length,bytes:before.bytes,projectId:p.id,projectName:p.name,reason,full,reusedFiles,reusedBytes};
  }finally{if(!complete&&path.resolve(temporary).startsWith(parent+path.sep+'.incomplete-'))fs.rmSync(temporary,{recursive:true,force:true,maxRetries:3,retryDelay:100});}
}
// Private per-call ledger: never infer ownership from a .restore- prefix.
function restoreTemp(parent){
 const parentIdentity=fs.lstatSync(parent,{bigint:true}),root=path.join(parent,'.restore-'+randomUUID()),owned=new Map();
 const identity=p=>fs.lstatSync(p,{bigint:true});
 const same=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.birthtimeNs===b.birthtimeNs;
 const fail=p=>{throw Error('Небезопасная очистка restore temp: ownership/identity изменены: '+p);};
 const remember=(p,directory)=>{const s=identity(p);if(s.isSymbolicLink()||(directory?!s.isDirectory():!s.isFile()||s.nlink!==1n)||s.ino===0n)fail(p);owned.set(p,{stat:s,directory});};
 fs.mkdirSync(root);remember(root,true);
 const check=p=>{
  safePath(parent,path.basename(root));
  if(!same(identity(parent),parentIdentity)||!parentIdentity.isDirectory())fail(parent);
  const rel=path.relative(root,p);if(rel==='..'||rel.startsWith('..'+path.sep)||path.isAbsolute(rel))fail(p);
  let current=root;
  for(const part of ['',...(rel?rel.split(path.sep):[])]){
   if(part)current=path.join(current,part);
   const item=owned.get(current),s=identity(current);
   if(!item||!same(s,item.stat)||s.isSymbolicLink()||(item.directory?!s.isDirectory():!s.isFile()||s.nlink!==1n))fail(current);
  }
  return owned.get(p);
 };
 const mkdir=p=>{
  if(p===root){check(root);return;}
  if(owned.has(p)){check(p);return;}
  mkdir(path.dirname(p));check(path.dirname(p));fs.mkdirSync(p);remember(p,true);
 };
 const copy=(source,target)=>{
  mkdir(path.dirname(target));check(path.dirname(target));
  fs.copyFileSync(source,target,fs.constants.COPYFILE_EXCL);remember(target,false);
 };
 const cleanup=()=>{
  // Preflight the entire tree before any deletion or attribute change. Unknown
  // entries (including partial failed copies) remain for explicit recovery.
  const scan=p=>{const item=check(p);if(item.directory)for(const name of fs.readdirSync(p))scan(path.join(p,name));};
  scan(root);
  const remove=p=>{
   const item=check(p);
   if(item.directory){for(const name of fs.readdirSync(p))remove(path.join(p,name));check(p);fs.rmdirSync(p);return;}
   try{fs.unlinkSync(p);}
   catch(error){
    if(process.platform!=='win32'||!['EPERM','EACCES'].includes(error.code))throw error;
    check(p);
    // Pin the verified single-link copy; never chmod a path or a hardlink.
    const fd=fs.openSync(p,fs.constants.O_RDONLY| (fs.constants.O_NOFOLLOW||0));
    try{
     const s=fs.fstatSync(fd,{bigint:true});
     if(!same(s,item.stat)||!s.isFile()||s.nlink!==1n)fail(p);
     if((s.mode&0o200n)!==0n)throw error;
     check(p);fs.fchmodSync(fd,Number(s.mode)|0o200);
    }finally{fs.closeSync(fd);}
    check(p);fs.unlinkSync(p);
   }
  };
  remove(root);
 };
 return {root,mkdir,copy,cleanup};
}
function restore(backup,parent,onProgress=()=>{},options={}){
  const checked=verify(backup,onProgress),m=checked.manifest;parent=path.resolve(parent);backup=path.resolve(backup);if(isWithin(parent,backup))throw Error('Восстановление внутрь резервной копии запрещено');fs.mkdirSync(parent,{recursive:true});safePath(parent,'validation');
  const name=options.shortName?'p-'+randomUUID().slice(0,8):'Восстановлено - '+String(m.project.name).replace(/[<>:"/\\|?*\x00-\x1f]/g,'-').slice(0,70)+' - '+randomUUID().slice(0,8),destination=path.join(parent,name),temp=restoreTemp(parent),temporary=temp.root;let complete=false,moved=false,restoreError;
  try{
    for(const d of m.directories||[])temp.mkdir(safePath(temporary,d));
    for(const d of ['tasks','notes','knowledge','instructions','skills','files','chats','checkpoints','.history','.requests'])temp.mkdir(safePath(temporary,d));
    let done=0;for(const f of m.files){const source=safePath(path.join(backup,'payload'),f.path),target=safePath(temporary,f.path);temp.copy(source,target);if(digest(target)!==f.hash)throw Error('Ошибка восстановления: '+f.path);done++;if(done%20===0||done===m.files.length)onProgress({phase:'restore',done,total:m.files.length});}
    const s=new Store(temporary),old=s.project();
    // Only the verified restore operation may rebind a copied project identity.
    if(old.id!==m.project.id)throw Error('Identity проекта не совпадает с манифестом копии');
    // Validate the verified JSON projection before opening SQLite (which creates
    // untracked database files). Snapshot payloads deliberately exclude SQLite.
    const sourceQueueFile=s.resolve('.orchestrator/state.json'),sourceQueue=fs.existsSync(sourceQueueFile)?JSON.parse(fs.readFileSync(sourceQueueFile,'utf8')):null,restoredId=randomUUID();
    for(const job of sourceQueue?.jobs||[]){
      if(job.projectId!=null&&job.projectId!==old.id)throw Error('Worker относится к другому проекту в резервной копии');
    }
    atomic(s.resolve('project.json'),{...old,root:undefined,id:restoredId,name:old.name+' (восстановлено)',restoredFrom:m.project.id,restoredAt:new Date().toISOString()});
    atomic(s.resolve('chats/runtime.json'),{status:'paused',reason:'Проект восстановлен из резервной копии. Продолжение запускается вручную.'});atomic(s.resolve('chats/stream.json'),{});
    const spaces=s.resolve('.orchestrator/workspaces.json');if(m.full===true)require('./workspace-archive.cjs').relocate(s,m.originRoot,destination);else if(fs.existsSync(spaces))atomic(spaces,{version:1,goals:[],proposals:[],restoredFromBackup:true});const queueFile=s.resolve('.orchestrator/state.json'),queue=json(queueFile);if(queue){queue.enabled=false;for(const job of queue.jobs||[]){
      job.projectId=restoredId;
      require('./workspace-scope-sync.cjs').revoke(job,'Восстановлена копия: требуется проверка актуального назначения');
      if(!m.full){delete job.workspacePath;delete job.workspaceBase;delete job.workspaceWritePaths;}if(['running','starting','queued'].includes(job.status)){job.status='paused';job.reason='Восстановлена резервная копия; продолжение вручную.';}}atomic(queueFile,queue);}

    const workerDir=s.resolve('.orchestrator/workers');if(fs.existsSync(workerDir))for(const entry of fs.readdirSync(workerDir,{withFileTypes:true}))if(entry.isDirectory())atomic(s.resolve('.orchestrator/workers/'+entry.name+'/chats/runtime.json'),{status:'paused',reason:'Восстановлена независимая копия; продолжение вручную.'});
    fs.renameSync(temporary,destination);moved=true;try{if(m.full===true)require('./workspace-archive.cjs').repair(destination);}catch(error){if(isWithin(destination,parent)&&path.dirname(destination)===parent)fs.rmSync(destination,{recursive:true,force:true,maxRetries:3,retryDelay:100});throw error;}complete=true;return new Store(destination).project();
  }catch(error){restoreError=error;throw error;}finally{if(!complete&&!moved)try{temp.cleanup();}catch(cleanupError){
    const error=new AggregateError(restoreError?[restoreError,cleanupError]:[cleanupError],(restoreError?restoreError.message+'; ':'')+'Не удалось безопасно очистить restore temp: '+cleanupError.message,{cause:restoreError||cleanupError});
    error.code='RESTORE_CLEANUP_FAILED';error.cleanupError=cleanupError;error.temporaryPath=temporary;throw error;
  }}
}
function list(parent,projectId){if(!fs.existsSync(parent))return [];const out=[];for(const f of fs.readdirSync(parent,{withFileTypes:true})){if(!f.isDirectory()||f.isSymbolicLink()||f.name.startsWith('.'))continue;try{const p=path.join(parent,f.name),m=validateManifest(p);if(!projectId||m.project.id===projectId)out.push({path:p,name:f.name,createdAt:m.createdAt,projectId:m.project.id,projectName:m.project.name,files:m.files.length,bytes:m.totalBytes,reason:m.reason,full:m.full===true});}catch(e){if(require("./backup-volume.cjs").serious(e))throw e;}}return out.sort((a,b)=>b.createdAt.localeCompare(a.createdAt));}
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
function snapshotVersion(tree,full){return full||tree.bytes>4*1024**3||tree.files.length>100000||tree.directories.length>100000?2:1;}
module.exports={snapshotVersion,listForDisplay,isWithin,safeRelative,safePath,digest,walk,validateManifest,verify,snapshot,restore,list};
