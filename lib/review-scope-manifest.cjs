const fs=require('node:fs');
const {createHash}=require('node:crypto');
const reserved=new Set(['.git','.reviews','.orchestrator','.requests','.history','.builds','chats','checkpoints','node_modules']);
function relative(value){
 if(typeof value!=='string'||value.length>1000||!value.startsWith('files/')||value.split('/').some(s=>!s||s==='.'||s==='..'||reserved.has(s.toLowerCase())||/[\\:<>"|?*\x00-\x1f]/.test(s)||/[. ]$/.test(s)||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(s)))throw Error('Недопустимый путь манифеста ревью');
 return value;
}
function readManifest(store,ref){
 const file=store.resolve(relative(ref.path));
 if(!/^[a-f0-9]{64}$/.test(ref.sha256)||!fs.statSync(file).isFile()||fs.statSync(file).size>4*1024**2)throw Error('Недопустимый манифест ревью');
 const bytes=fs.readFileSync(file);
 if(createHash('sha256').update(bytes).digest('hex')!==ref.sha256)throw Error('Хеш манифеста ревью изменился');
 const rows=JSON.parse(bytes);
 if(!Array.isArray(rows)||!rows.length||rows.length>5000)throw Error('Некорректное число файлов манифеста ревью');
 const paths=rows.map(relative);
 if(new Set(paths.map(p=>p.toLowerCase())).size!==paths.length)throw Error('Повтор пути манифеста ревью');
 for(const p of paths)if(!fs.statSync(store.resolve(p)).isFile())throw Error('Манифест ревью должен указывать точные файлы');
 return paths;
}
module.exports={readManifest,relative};
