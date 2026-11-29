const fs=require('node:fs'),path=require('node:path'),readline=require('node:readline');
const {atomic,json}=require('./store.cjs');
const valid=id=>typeof id==='string'&&/^[a-f0-9-]{36}$/i.test(id);
class CodexArchive {
 constructor(root){this.root=root;this.pending=null;}
 index(){return json(path.join(this.root,'index.json'),[]);}
 async import(home){if(this.pending)return this.pending;this.pending=this.run(home).finally(()=>this.pending=null);return this.pending;}
 async run(home){
  const titles=new Map();const titleFile=path.join(home,'session_index.jsonl');
  if(fs.existsSync(titleFile))for await(const line of readline.createInterface({input:fs.createReadStream(titleFile),crlfDelay:Infinity})){try{const r=JSON.parse(line);if(valid(r.id))titles.set(r.id,r.thread_name||r.title);}catch{}}
  const files=[];function walk(dir){if(!fs.existsSync(dir))return;for(const entry of fs.readdirSync(dir,{withFileTypes:true})){if(entry.isSymbolicLink())continue;const file=path.join(dir,entry.name);if(entry.isDirectory())walk(file);else if(entry.name.endsWith('.jsonl'))files.push(file);}}
  walk(path.join(home,'sessions'));walk(path.join(home,'archived_sessions'));
  const previous=this.index(),entries=new Map(previous.map(e=>[e.id,e]));let updated=0;const errors=[];
  for(const file of files){try{
   const stat=fs.statSync(file);const suffix=file.match(/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.jsonl$/i)?.[1];
   if(!valid(suffix))continue;const old=entries.get(suffix);if(old?.bytes===stat.size&&old?.mtime===stat.mtimeMs)continue;
   const messages=[];let meta={},badLines=0;
   // Parse a fixed snapshot so an actively growing Codex chat remains a consistent, repeatable import.
   const folder=path.join(this.root,suffix);fs.mkdirSync(folder,{recursive:true});
   const tmp=path.join(folder,'session.snapshot.tmp');await new Promise((resolve,reject)=>{const input=fs.createReadStream(file,{start:0,end:Math.max(0,stat.size-1)}),output=fs.createWriteStream(tmp);input.on('error',reject);output.on('error',reject);output.on('finish',resolve);input.pipe(output);});
   for await(const line of readline.createInterface({input:fs.createReadStream(tmp),crlfDelay:Infinity})){
    let row;try{row=JSON.parse(line);}catch{badLines++;continue;}const p=row.payload;
    if(row.type==='session_meta'){meta=p||{};continue;}
    if(row.type==='response_item'&&p?.type==='message'&&['user','assistant'].includes(p.role)){
     const parts=(p.content||[]).map(c=>c.text||(c.type==='input_image'||c.type==='image'?'[Изображение: '+(c.image_url||c.url||'см. исходный журнал')+']':'')).filter(Boolean);
     if(parts.length)messages.push({id:suffix+'-'+messages.length,role:p.role,text:parts.join('\n'),createdAt:row.timestamp,channel:p.channel});
    }
   }
   const entry={id:suffix,title:titles.get(suffix)||messages.find(m=>m.role==='user'&&!/^<|^# AGENTS/.test(m.text))?.text.slice(0,100)||suffix,cwd:meta.cwd||old?.cwd||'',createdAt:meta.timestamp,updatedAt:new Date(stat.mtimeMs).toISOString(),archived:file.includes('archived_sessions'),bytes:stat.size,mtime:stat.mtimeMs,messages:messages.length,badLines};
   atomic(path.join(folder,'messages.json'),messages);fs.renameSync(tmp,path.join(folder,'session.jsonl'));entries.set(suffix,entry);updated++;
  }catch(error){errors.push({file:path.basename(file),error:error.message});}}
  atomic(path.join(this.root,'index.json'),[...entries.values()].sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)));const result={total:entries.size,updated,errors,at:new Date().toISOString()};atomic(path.join(this.root,'last-import.json'),result);return result;
 }
 async importClient(client,inventory=[]){
  const known=new Map(this.index().map(entry=>[entry.id,entry])),titles=new Map(inventory.map(t=>[t.id,t.title]));let updated=0;const errors=[];
  for(const archived of [false,true]){let cursor;do{
   const page=await client.call('thread/list',{limit:100,archived,...(cursor?{cursor}:{})},60000);
   for(const thread of page.data||[]){if(!valid(thread.id)||thread.ephemeral)continue;try{
    const old=known.get(thread.id),title=thread.name||titles.get(thread.id)||old?.title||thread.preview||thread.id;
    if(old?.bytes){known.set(thread.id,{...old,title,archived,cwd:thread.cwd||old.cwd});continue;}
    const stamp=Number(thread.updatedAt)||0;if(old?.serverUpdatedAt===stamp){known.set(thread.id,{...old,title,archived});continue;}
    const raw=await client.call('thread/read',{threadId:thread.id,includeTurns:true},180000),messages=[];
    for(const turn of raw.thread.turns||[])for(const item of turn.items||[]){
     let text,role;if(item.type==='userMessage'){role='user';text=(item.content||[]).map(c=>c.text||(c.type==='image'||c.type==='localImage'?'[Изображение — см. исходный журнал]':'')).filter(Boolean).join('\n');}
     if(item.type==='agentMessage'){role='assistant';text=item.text;}
     if(role&&text)messages.push({id:item.id||thread.id+'-'+messages.length,role,text,createdAt:new Date(item.startedAtMs||Number(turn.startedAt)*1000||stamp*1000||Date.now()).toISOString(),channel:item.phase});
    }
    const folder=path.join(this.root,thread.id);atomic(path.join(folder,'thread.json'),raw);atomic(path.join(folder,'messages.json'),messages);
    known.set(thread.id,{id:thread.id,title,cwd:thread.cwd||'',updatedAt:new Date(stamp*1000||Date.now()).toISOString(),archived,messages:messages.length,source:'codex-history',serverUpdatedAt:stamp});updated++;
   }catch(error){errors.push({id:thread.id,error:error.message});}}
   cursor=page.nextCursor;
  }while(cursor);}
  atomic(path.join(this.root,'index.json'),[...known.values()].sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)));const result={total:known.size,updated,errors,at:new Date().toISOString()};atomic(path.join(this.root,'last-import.json'),result);return result;
 }
 page(id,offset=0){if(!valid(id)||!this.index().some(e=>e.id===id))throw Error('Чат не найден');const all=json(path.join(this.root,id,'messages.json'),[]);offset=Math.max(0,Number(offset)||0);return {messages:all.slice(offset,offset+40),total:all.length,next:offset+40<all.length?offset+40:null};}
}
module.exports={CodexArchive};
