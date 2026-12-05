const fs=require('node:fs');
const {createHash}=require('node:crypto');
const reserved=new Set(['.git','.reviews','.orchestrator','.requests','.history','.builds','chats','checkpoints','node_modules']);
function relative(value,entry=false){
 if(typeof value!=='string'||value.length>1000||!(value.startsWith('files/')||entry&&value.startsWith('specs/'))||value.split('/').some(s=>!s||s==='.'||s==='..'||reserved.has(s.toLowerCase())||/[\\:<>"|?*\x00-\x1f]/.test(s)||/[. ]$/.test(s)||/~[0-9]/i.test(s)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(s)))throw Error('Недопустимый путь манифеста ревью');
 return value;
}
function describe(store,ref,workId){
 const file=store.resolve(relative(ref.path)),stat=fs.statSync(file);
 if(!/^[a-f0-9]{64}$/.test(ref.sha256)||!stat.isFile()||stat.size>4*1024**2)throw Error('Недопустимый манифест ревью');
 const bytes=fs.readFileSync(file);
 if(createHash('sha256').update(bytes).digest('hex')!==ref.sha256)throw Error('Хеш манифеста ревью изменился');
 const data=JSON.parse(bytes),legacy=Array.isArray(data);
 if(!legacy&&(data?.schema!==1||!workId||data.workId!==workId))throw Error('Манифест другого направления или формата');
 const rows=legacy?data:data.entries;
 if(!Array.isArray(rows)||!rows.length||rows.length>5000)throw Error('Некорректное число файлов манифеста ревью');
 const seen=new Set(),paths=[];let total=0;
 for(const row of rows){
  const name=relative(legacy?row:row?.path,!legacy),key=name.toLowerCase();
  if(seen.has(key))throw Error('Повтор пути манифеста ревью');
  seen.add(key);
  const target=store.resolve(name),stat=fs.statSync(target);
  if(!stat.isFile())throw Error('Манифест ревью должен указывать точные файлы');
  total+=stat.size;if(total>256*1024**2)throw Error('Область ревью слишком велика');
  if(!legacy&&(row.size!==stat.size||!/^[a-f0-9]{64}$/.test(row.sha256)||require('./backups.cjs').digest(target)!==row.sha256))throw Error('Содержимое файла отличается от манифеста: '+name);
  paths.push(name);
 }
 return {legacy,paths};
}
module.exports={describe,relative};
