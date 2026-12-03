const fs=require('node:fs'),path=require('node:path'),{pipeline}=require('node:stream/promises');
const {readFileLines}=require('./bounded-lines.cjs'),{writer,pages}=require('./archive-thread-pages.cjs');
const {atomic,json}=require('./store.cjs');
const valid=id=>typeof id==='string'&&/^[a-f0-9-]{36}$/i.test(id);
class CodexArchive {
 constructor(root){this.root=root;this.pending=null;}
 index(){return json(path.join(this.root,'index.json'),[]);}
 async import(home){if(this.pending)return this.pending;this.pending=this.run(home).finally(()=>this.pending=null);return this.pending;}
 async run(home){
  const titles=new Map();const titleFile=path.join(home,'session_index.jsonl');
  if(fs.existsSync(titleFile))await readFileLines(titleFile,line=>{try{const r=JSON.parse(line);if(valid(r.id))titles.set(r.id,r.thread_name||r.title);}catch{}});
  const files=[];function walk(dir){if(!fs.existsSync(dir))return;for(const entry of fs.readdirSync(dir,{withFileTypes:true})){if(entry.isSymbolicLink())continue;const file=path.join(dir,entry.name);if(entry.isDirectory())walk(file);else if(entry.name.endsWith('.jsonl'))files.push(file);}}
  walk(path.join(home,'sessions'));walk(path.join(home,'archived_sessions'));
  const previous=this.index(),entries=new Map(previous.map(e=>[e.id,e]));let updated=0;const errors=[];
  for(const file of files){let projection;try{
   const stat=fs.statSync(file);const suffix=file.match(/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\.jsonl$/i)?.[1];
   if(!valid(suffix))continue;const old=entries.get(suffix);if(old?.bytes===stat.size&&old?.mtime===stat.mtimeMs)continue;
   let meta={},badLines=0,messageCount=0,firstTitle;
   // Parse a fixed snapshot so an actively growing Codex chat remains a consistent, repeatable import.
   const folder=path.join(this.root,suffix);fs.mkdirSync(folder,{recursive:true});
   const tmp=path.join(folder,'session.snapshot.tmp');await pipeline(fs.createReadStream(file,{start:0,end:Math.max(0,stat.size-1)}),fs.createWriteStream(tmp));
   projection=writer(path.join(folder,'messages.json'));projection.write('[');
   await readFileLines(tmp,line=>{
    let row;try{row=JSON.parse(line);}catch{badLines++;return;}const p=row.payload;
    if(row.type==='session_meta'){meta=p||{};return;}
    if(row.type==='response_item'&&p?.type==='message'&&['user','assistant'].includes(p.role)){
     const parts=(p.content||[]).map(c=>c.text||(c.type==='input_image'||c.type==='image'?'[Изображение: '+(/^data:/i.test(c.image_url||c.url||'')?'см. исходный журнал':c.image_url||c.url||'см. исходный журнал')+']':'')).filter(Boolean);
     if(parts.length){const text=parts.join('\n');if(!firstTitle&&p.role==='user'&&!/^<|^# AGENTS/.test(text))firstTitle=text.slice(0,100);projection.write((messageCount?',':'')+JSON.stringify({id:suffix+'-'+messageCount,role:p.role,text,createdAt:row.timestamp,channel:p.channel}));messageCount++;}
    }
   });
   projection.write(']');projection.finish();
   const entry={id:suffix,title:titles.get(suffix)||firstTitle||suffix,cwd:meta.cwd||old?.cwd||'',createdAt:meta.timestamp,updatedAt:new Date(stat.mtimeMs).toISOString(),archived:file.includes('archived_sessions'),bytes:stat.size,mtime:stat.mtimeMs,messages:messageCount,badLines};
   fs.renameSync(tmp,path.join(folder,'session.jsonl'));projection.publish();entries.set(suffix,entry);updated++;
  }catch(error){errors.push({file:path.basename(file),error:error.message});}finally{projection?.abort();}}
  atomic(path.join(this.root,'index.json'),[...entries.values()].sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)));const result={total:entries.size,updated,errors,at:new Date().toISOString()};atomic(path.join(this.root,'last-import.json'),result);return result;
 }
 async importClient(client,inventory=[]){
  const known=new Map(this.index().map(entry=>[entry.id,entry])),titles=new Map(inventory.map(t=>[t.id,t.title]));let updated=0;const errors=[];
  for(const archived of [false,true]){for await(const batch of pages(client,'thread/list',{limit:100,archived})){
   for(const thread of batch){if(!valid(thread.id)||thread.ephemeral)continue;try{
    const old=known.get(thread.id),title=thread.name||titles.get(thread.id)||old?.title||thread.preview||thread.id;
    if(old?.bytes){known.set(thread.id,{...old,title,archived,cwd:thread.cwd||old.cwd});continue;}
    const stamp=Number(thread.updatedAt)||0;if(old?.serverUpdatedAt===stamp){known.set(thread.id,{...old,title,archived});continue;}
    const result=await require('./archive-thread-pages.cjs').importThread(client,thread,path.join(this.root,thread.id));
    known.set(thread.id,{id:thread.id,title,cwd:thread.cwd||'',updatedAt:new Date(result.serverUpdatedAt*1000||Date.now()).toISOString(),archived,messages:result.messages,source:'codex-history',serverUpdatedAt:result.serverUpdatedAt});updated++;
   }catch(error){errors.push({id:thread.id,error:error.message});}}
  }}
  atomic(path.join(this.root,'index.json'),[...known.values()].sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)));const result={total:known.size,updated,errors,at:new Date().toISOString()};atomic(path.join(this.root,'last-import.json'),result);return result;
 }
 page(id,offset=0){if(!valid(id)||!this.index().some(e=>e.id===id))throw Error('Чат не найден');return require('./json-array-page.cjs').page(path.join(this.root,id,'messages.json'),offset);}
}
module.exports={CodexArchive};
