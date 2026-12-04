const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
// App-server schemas: https://github.com/openai/codex/tree/main/codex-rs/app-server-protocol/schema/json/v2
// Keep the existing thread.json/messages.json format readable by older releases.
function writer(file){const temporary=file+'.'+randomUUID()+'.tmp';let fd=fs.openSync(temporary,'wx');return {
 write(text){const bytes=Buffer.from(text);for(let n=0;n<bytes.length;){const wrote=fs.writeSync(fd,bytes,n,bytes.length-n);if(!wrote)throw Error('Не удалось записать архив');n+=wrote;}},
 finish(){if(fd!==null){fs.fsyncSync(fd);fs.closeSync(fd);fd=null;}},
 publish(){this.finish();fs.renameSync(temporary,file);},
 abort(){if(fd!==null){fs.closeSync(fd);fd=null;}try{fs.unlinkSync(temporary);}catch(e){if(e.code!=='ENOENT')throw e;}}
 };}
function fields(output,object,omit){for(const [key,value]of Object.entries(object))if(key!==omit&&value!==undefined)output.write(JSON.stringify(key)+':'+JSON.stringify(value)+',');}
function idle(thread){if(thread.status?.type==='active')throw Error('Разговор ещё работает. Предыдущий архив сохранён; обновите после завершения.');}
async function* pages(client,method,args){let cursor;const seen=new Set();for(let count=0;count<100000;count++){
 const page=await client.call(method,{...args,...(cursor?{cursor}:{})},180000);if(!Array.isArray(page.data))throw Error('Codex не вернул страницу истории');yield page.data;
 if(page.nextCursor==null)return;if(typeof page.nextCursor!=='string'||!page.nextCursor||seen.has(page.nextCursor))throw Error('Повторяющийся или повреждённый курсор истории');seen.add(page.nextCursor);cursor=page.nextCursor;
 }throw Error('Превышено число страниц истории; прежний архив сохранён');}
async function importThread(client,thread,folder){
 const raw=await client.call('thread/read',{threadId:thread.id,includeTurns:false},180000);if(raw.thread?.id!==thread.id)throw Error('Codex вернул другой разговор');idle(raw.thread);
 fs.mkdirSync(folder,{recursive:true});const output=writer(path.join(folder,'thread.json'));let messages;
 try{
  messages=writer(path.join(folder,'messages.json'));messages.write('[');output.write('{');fields(output,raw,'thread');output.write('"thread":{');fields(output,raw.thread,'turns');output.write('"turns":[');
  let turns=0,count=0;
  for await(const batch of pages(client,'thread/turns/list',{threadId:thread.id,limit:20,sortDirection:'asc',itemsView:'notLoaded'}))for(const turn of batch){
   if(typeof turn.id!=='string'||!turn.id)throw Error('Повреждён идентификатор хода');if(turn.status==='inProgress')throw Error('Разговор изменяется. Предыдущий архив сохранён.');
   output.write((turns++?',':'')+'{');fields(output,{...turn,itemsView:'full'},'items');output.write('"items":[');let items=0;
   for await(const entries of pages(client,'thread/items/list',{threadId:thread.id,turnId:turn.id,limit:40,sortDirection:'asc'}))for(const entry of entries){
    if(entry.turnId!==turn.id||!entry.item||typeof entry.item!=='object')throw Error('Codex вернул элементы другого хода');
    const item={...entry.item,...(entry.startedAtMs!=null?{startedAtMs:entry.startedAtMs}:{}),...(entry.completedAtMs!=null?{completedAtMs:entry.completedAtMs}:{})};output.write((items++?',':'')+JSON.stringify(item));
    let text,role;if(item.type==='userMessage'){role='user';text=(item.content||[]).map(c=>c.text||(c.type==='image'||c.type==='localImage'?'[Изображение — см. исходный журнал]':'')).filter(Boolean).join('\n');}if(item.type==='agentMessage'){role='assistant';text=item.text;}
    if(role&&text){messages.write((count?',':'')+JSON.stringify({id:item.id||thread.id+'-'+count,role,text,createdAt:new Date(item.startedAtMs||Number(turn.startedAt)*1000||Number(thread.updatedAt)*1000||Date.now()).toISOString(),channel:item.phase}));count++;}
   }
   output.write(']}');
  }
  output.write(']}}');messages.write(']');output.finish();messages.finish();
  const after=await client.call('thread/read',{threadId:thread.id,includeTurns:false},180000);if(after.thread?.id!==thread.id||after.thread.updatedAt!==raw.thread.updatedAt)throw Error('Разговор изменился во время импорта; предыдущий архив сохранён');idle(after.thread);
  // Fetch errors publish nothing. Each final file is replaced atomically, raw first.
  output.publish();messages.publish();return {messages:count,serverUpdatedAt:Number(raw.thread.updatedAt)||Number(thread.updatedAt)||0};
 }finally{try{output.abort();}finally{messages?.abort();}}
}
module.exports={importThread,pages,writer};
