const fs=require('node:fs'),path=require('node:path'),readline=require('node:readline'),{atomic,json,id}=require('./store.cjs');
function archive(file){const dest=file+'.corrupt-'+id();fs.renameSync(file,dest);return dest;}
function startup(s,recover){
 const file=s.resolve('chats/runtime.json');let rt=json(file,{});
 if(rt.status==='working'){rt={...rt,status:'paused',reason:'Приложение было закрыто. Продолжение запускается вручную.'};atomic(file,rt);}
 const stream=s.resolve('chats/stream.json');
 try{const data=json(stream,{});if(!data||Array.isArray(data)||typeof data!=='object'||Object.values(data).some(x=>typeof x!=='string'))throw new SyntaxError('Некорректный stream.json');}
 catch(e){if(!(e instanceof SyntaxError))throw e;const saved=archive(stream);atomic(stream,{});return {archived:saved};}
 recover(s);return {};
}
function findSession(home,threadId,required=true){
 if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(threadId||''))throw Error('В проекте нет сохранённой сессии Codex');
 const root=path.join(home,'sessions'),suffix='-'+threadId.toLowerCase()+'.jsonl';
 function find(dir,depth){for(const e of fs.readdirSync(dir,{withFileTypes:true}).reverse()){
   if(depth&&e.isDirectory()&&/^\d{2,4}$/.test(e.name)){const f=find(path.join(dir,e.name),depth-1);if(f)return f;}
   if(!depth&&e.isFile()&&e.name.toLowerCase().endsWith(suffix))return path.join(dir,e.name);
 }return null;}
 const file=fs.existsSync(root)?find(root,3):null;if(!file&&required)throw Error('Локальный журнал этой сессии Codex не найден');return file;
}
async function readFinals(file,after){
 const out=[];
 for await(const line of readline.createInterface({input:fs.createReadStream(file),crlfDelay:Infinity})){
  if(!line.includes('"type":"task_complete"')||line.length>1048576)continue;
  let r;try{r=JSON.parse(line);}catch{continue;}
  const p=r.payload,at=Date.parse(r.timestamp);
  if(p?.type!=='task_complete'||!Number.isFinite(at)||at<=after||typeof p.last_agent_message!=='string'||!p.last_agent_message.trim()||!p.turn_id)continue;
  out.push({id:'codex-final-'+p.turn_id,createdAt:r.timestamp,role:'assistant',text:p.last_agent_message,source:'codex-sync'});
  if(out.length>30)out.shift();
 }return out;
}
async function syncFinals(s,home,guard=()=>{}){
 guard();const rt=json(s.resolve('chats/runtime.json'),{}),file=findSession(home,rt.threadId);
 const listFile=s.resolve('chats/messages.json'),before=json(listFile,[]),after=before.reduce((t,m)=>!m.partial&&!m.source&&['user','assistant'].includes(m.role)?Math.max(t,Date.parse(m.createdAt)||0):t,0);
 const candidates=await readFinals(file,after);
 guard();
 if(json(s.resolve('chats/runtime.json'),{}).threadId!==rt.threadId)throw Error('Сессия проекта изменилась');
 const messages=json(listFile,[]),ids=new Set(messages.map(m=>m.id)),known=new Set(messages.filter(m=>m.role==='assistant'&&!m.partial).map(m=>m.text));
 const fresh=candidates.filter(m=>!ids.has(m.id)&&!known.has(m.text));
 if(fresh.length)atomic(listFile,messages.concat(fresh));
 return {added:fresh.length};
}
module.exports={findSession,startup,syncFinals,readFinals};
