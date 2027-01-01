const fs=require('node:fs');
const {createHash}=require('node:crypto');
const reserved=new Set(['.git','.reviews','.orchestrator','.requests','.history','.builds','chats','checkpoints','node_modules']);
function relative(value,entry=false,basePaths=[]){
 const existingNote=entry&&typeof value==='string'&&value.startsWith('notes/tasks/')&&basePaths.includes(value);
 if(typeof value!=='string'||value.length>1000||!(existingNote||value.startsWith('files/')||entry&&value.startsWith('specs/'))||value.split('/').some(s=>!s||s==='.'||s==='..'||reserved.has(s.toLowerCase())||/[\\:<>"|?*\x00-\x1f]/.test(s)||/[. ]$/.test(s)||/~[0-9]/i.test(s)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(s)))throw Error('Недопустимый путь манифеста ревью');
 return value;
}
function describe(store,ref,workId,basePaths=[]){
 const file=store.resolve(relative(ref.path)),stat=fs.statSync(file);
 if(!/^[a-f0-9]{64}$/.test(ref.sha256)||!stat.isFile()||stat.size>4*1024**2)throw Error('Недопустимый манифест ревью');
 const bytes=fs.readFileSync(file);
 if(createHash('sha256').update(bytes).digest('hex')!==ref.sha256)throw Error('Хеш манифеста ревью изменился');
 const data=JSON.parse(bytes),legacy=Array.isArray(data);
 if(!legacy&&(data?.schema!==1||!workId||data.workId!==workId))throw Error('Манифест другого направления или формата');
 const rows=legacy?data:data.entries;
 if(!Array.isArray(rows)||!rows.length||rows.length>5000)throw Error('Некорректное число файлов манифеста ревью');
 const seen=new Set(),paths=[];let total=0;
 for(const [index,row] of rows.entries()){
  const path=legacy?row:row?.path;
  let name;
  try {
   name=relative(path,!legacy,basePaths);
  } catch (error) {
   const roots=legacy?'files/':'files/ или specs/';
   const hint=typeof path==='string'&&path.startsWith('notes/')
    ? ' Для заметок допустимы только точные пути исходной области в формате schema 1.'
    : '';
   throw Error(error.message+' (запись №'+(index+1)+'). Допустимые каталоги: '+roots+'.'+hint);
  }
  const key=name.toLowerCase();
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
