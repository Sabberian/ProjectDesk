const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const b=require('./backups.cjs');
const hash=text=>createHash('sha256').update(text).digest('hex');
function inventory(parent,projectId){return b.list(parent,projectId).map(c=>({...c,manifestHash:b.digest(b.safePath(c.path,'snapshot.json'))})).sort((a,z)=>z.createdAt.localeCompare(a.createdAt)||a.name.localeCompare(z.name));}
function fingerprint(copies){return hash(JSON.stringify(copies.map(c=>[c.name,c.manifestHash])));}
function plan(parent,projectId,keep=7){
  if(keep!=='calendar'&&(!Number.isInteger(keep)||keep<2||keep>365))throw Error('Оставьте от 2 до 365 автоматических копий');
  parent=path.resolve(parent);b.safePath(parent,'validation');
  const copies=inventory(parent,projectId),automatic=copies.filter(c=>c.reason==='automatic'),remove=keep==='calendar'?require('./backup-storage.cjs').rotation(automatic):automatic.slice(keep),retained=automatic.filter(c=>!remove.includes(c));
  return {parent,projectId,keep,fingerprint:fingerprint(copies),copies:remove,retained:retained.slice(0,2),bytes:remove.reduce((n,c)=>n+c.bytes,0),automatic:automatic.length,manual:copies.length-automatic.length,totalBytes:copies.reduce((n,c)=>n+c.bytes,0)};
}
function assertChild(parent,copy){
  if(path.dirname(path.resolve(copy.path))!==path.resolve(parent)||!copy.name.startsWith('ProjectDesk-')||path.basename(copy.path)!==copy.name)throw Error('Копия находится вне выбранной папки');
  b.safePath(parent,copy.name+'/snapshot.json');
  if(fs.readdirSync(copy.path).some(name=>!['payload','snapshot.json'].includes(name)))throw Error('В папке копии есть посторонние файлы; очистка остановлена');
}
function cleanup(expected,projectRoot,onProgress=()=>{}){
  const parent=path.resolve(expected.parent);
  if(b.isWithin(parent,projectRoot))throw Error('Папка копий должна находиться вне проекта');
  const current=plan(parent,expected.projectId,expected.keep);
  if(current.fingerprint!==expected.fingerprint)throw Error('Список копий изменился. Обновите предпросмотр очистки.');
  if(!current.copies.length)return {removed:0,bytes:0,errors:[]};
  // Validate every candidate before deleting anything. Retained copies must be recoverable.
  const checked=new Map(),all=[...current.retained,...current.copies];let done=0;
  for(const c of all){assertChild(parent,c);const result=b.verify(c.path);if(b.digest(b.safePath(c.path,'snapshot.json'))!==c.manifestHash)throw Error('Манифест изменился. Обновите предпросмотр очистки.');checked.set(c.path,result.manifest);onProgress({phase:'cleanupVerify',done:++done,total:all.length});}
  let removed=0,bytes=0;const errors=[];
  for(const c of current.copies){
    try{
      assertChild(parent,c);const m=checked.get(c.path);
      // Recheck immediately before removal; never recurse into an unknown directory.
      b.verify(c.path);if(b.digest(b.safePath(c.path,'snapshot.json'))!==c.manifestHash)throw Error('Манифест изменился');
      const payload=b.safePath(c.path,'payload'),actual=b.walk(payload,{maxBytes:64*1024**3,maxFiles:500000});
      for(const f of m.files)fs.unlinkSync(b.safePath(payload,f.path));
      for(const d of actual.directories.sort((a,z)=>z.split('/').length-a.split('/').length))fs.rmdirSync(b.safePath(payload,d));
      fs.rmdirSync(payload);fs.unlinkSync(b.safePath(c.path,'snapshot.json'));fs.rmdirSync(c.path);removed++;bytes+=c.bytes;
    }catch(e){errors.push({name:c.name,message:'Копия не удалена полностью: '+e.message});}
    onProgress({phase:'cleanup',done:removed+errors.length,total:current.copies.length});
  }
  return {removed,bytes,errors};
}
module.exports={plan,cleanup};
