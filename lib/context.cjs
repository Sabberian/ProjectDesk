const fs=require('node:fs');
const {createHash}=require('node:crypto');
const hash=text=>createHash('sha256').update(text).digest('hex');
const commentLimit = 12000;
function splitsSurrogatePair(text, offset){
  return offset > 0 && offset < text.length
    && /[\uD800-\uDBFF]/.test(text[offset - 1]) && /[\uDC00-\uDFFF]/.test(text[offset]);
}
function commentChunk(text, offset){
  let end = Math.min(offset + commentLimit, text.length);
  if(splitsSurrogatePair(text,end))end--;
  return {text:text.slice(offset,end),textOffset:offset,textNextOffset:end<text.length?end:null,textTruncated:end<text.length};
}

// Private immutable strings. No file handles or temporary files survive capture.
const snapshots=new Set(),owners=new WeakMap();
const MAX_BYTES=32*1024**2,MAX_UNITS=32*1024**2,TTL=300000;
function discard(entry){
  if(!entry)return;
  clearTimeout(entry.timer);
  snapshots.delete(entry);
}
function changed(reason='Файл изменился или версия недоступна'){
  throw Object.assign(Error(reason+'. Начните чтение заново.'),{code:'ESTALE'});
}
function stamp(path,stat){
  if(!stat.isFile()||stat.size>BigInt(Number.MAX_SAFE_INTEGER))throw Error('Требуется обычный файл допустимого размера');
  return hash(JSON.stringify([path,...[stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs,stat.birthtimeNs].map(String)]));
}
function capture(store,relative,p,before,size){
  if(size>MAX_BYTES)changed('Лимит снимка 32 МиБ превышен');
  const proof=require('./snapshot-proof.cjs'),protectedRead=proof.packaged(),canonical=protectedRead?fs.realpathSync.native(p):null;
  const fd=fs.openSync(p,'r');
  try{
    if(stamp(p,fs.fstatSync(fd,{bigint:true}))!==before)changed();
    const bytes=Buffer.allocUnsafe(4096),original=createHash('sha256');
    const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}),parts=[];
    for(let pos=0;pos<size;){
      const n=fs.readSync(fd,bytes,0,Math.min(bytes.length,size-pos),pos);
      if(!n)changed();
      const chunk=bytes.subarray(0,n);
      original.update(chunk);
      parts.push(decoder.decode(chunk,{stream:true}));
      pos+=n;
    }
    parts.push(decoder.decode());
    const digest=original.digest('hex');
    if(protectedRead){
      if(!proof.verify(store.resolve(relative),size,digest,undefined,fs.fstatSync(fd,{bigint:true}),canonical,fd))changed('Не получен стабильный снимок файла');
    }else{
    const check=createHash('sha256'),buf=Buffer.allocUnsafe(65536);
    for(let pos=0;pos<size;){
      const n=fs.readSync(fd,buf,0,Math.min(buf.length,size-pos),pos);
      if(!n)changed();
      check.update(buf.subarray(0,n));
      pos+=n;
    }
    if(check.digest('hex')!==digest)changed();
    }
    if(stamp(p,fs.fstatSync(fd,{bigint:true}))!==before||
       stamp(p,fs.statSync(store.resolve(relative),{bigint:true}))!==before)changed();
    return {text:parts.join(''),hash:digest};
  }finally{fs.closeSync(fd);}
}
function readPage(store,relative,offset,maxChars,version,preview=false){
  if(!Number.isSafeInteger(offset)||offset<0||!Number.isInteger(maxChars)||maxChars<1||maxChars>24000)throw Error('Размер части — от 1 до 24000 символов; offset неотрицательный');
  let p;
  try{p=store.resolve(relative);}catch(error){
    if(!preview&&version!==undefined){
      const path=require('node:path');
      const alias=typeof relative==='string'&&typeof store.root==='string'&&!path.isAbsolute(relative)&&!relative.includes(':')?(store.snapshotKey?store.snapshotKey(relative):path.resolve(store.root,relative)):null;
      for(const item of snapshots){
        if(item.owner===owners.get(store)&&item.version===version&&(item.relative===relative||item.path===alias))discard(item);
      }
    }
    throw error;
  }
  if(!owners.has(store))owners.set(store,Symbol());
  const owner=owners.get(store);
  let entry;
  for(const item of snapshots){
    if(item.expires<=Date.now()){discard(item);continue;}
    if(!preview&&item.owner===owner&&item.path===p)entry=item;
  }
  if(version!==undefined&&entry?.version!==version)changed();
  let stat,before;
  try{stat=fs.statSync(p,{bigint:true});before=stamp(p,stat);}
  catch(error){if(entry){discard(entry);changed();}throw error;}
  if(entry&&offset===0&&version===undefined){discard(entry);entry=null;}
  if(entry&&entry.stamp!==before){discard(entry);changed();}
  const fresh=!entry;
  if(fresh){
    const data=capture(store,relative,p,before,Number(stat.size));
    entry={...data,owner,relative,path:p,stamp:before,version:require('node:crypto').randomBytes(32).toString('hex')};
  }
  const totalChars=entry.text.length;
  if(offset>totalChars)throw Error('offset за концом файла');
  if(/[\uDC00-\uDFFF]/.test(entry.text[offset]))throw Error('offset внутри суррогатной пары');
  let end=Math.min(totalChars,offset+maxChars);
  if(/[\uD800-\uDBFF]/.test(entry.text[end-1]))end+=maxChars===1?1:-1;
  const truncated=end<totalChars;
  if(!truncated)discard(entry);
  else if(fresh&&!preview){
    let units=totalChars;
    for(const item of snapshots)units+=item.text.length;
    if(snapshots.size>=8||units>MAX_UNITS)changed('Лимит хранения снимков исчерпан');
    entry.expires=Date.now()+TTL;
    entry.timer=setTimeout(()=>discard(entry),TTL);
    entry.timer.unref();
    snapshots.add(entry);
  }
  // Detach returned pages so a retained response cannot pin the entire string.
  const text=Buffer.from(entry.text.slice(offset,end)).toString('utf8');
  return {path:relative,text,hash:entry.hash,version:entry.version,offset,totalChars,nextOffset:truncated?end:null,truncated};
}
module.exports=Store=>Object.assign(Store.prototype,{
  readChunk(relative,offset=0,maxChars=12000,version=undefined){
    return readPage(this,relative,offset,maxChars,version);
  },
  instructionRequirements(){
    const files=[];const walk=dir=>{for(const f of this.files(dir)){if(f.directory)walk(f.path);else if(/\.(md|txt)$/i.test(f.name))files.push({path:f.path,hash:this.fingerprint(f.path)});}};walk('instructions');const repositoryRules='files/codebase/AGENTS.md',rules=this.resolve(repositoryRules);if(fs.existsSync(rules)){if(fs.statSync(rules).size>16*1024**2)throw Error('AGENTS.md общей кодовой базы превышает 16 MiB: разделите инструкции');files.push({path:repositoryRules,hash:this.fingerprint(repositoryRules)});}files.sort((a,b)=>a.path.localeCompare(b.path));
    return {files,stamp:hash(JSON.stringify(files))};
  },
  documentPage(section,offset=0,limit=50){
    if(section&&!['notes','knowledge','instructions','skills'].includes(section))throw Error('Неизвестный раздел');
    if(!Number.isInteger(offset)||offset<0||!Number.isInteger(limit)||limit<1||limit>100)throw Error('Некорректная страница');
    const all=this.documents().filter(d=>!section||d.section===section);return {entries:all.slice(offset,offset+limit),total:all.length,nextOffset:offset+limit<all.length?offset+limit:null};
  },
  taskPage(taskId,offset=0,limit=30){
    if(!Number.isInteger(offset)||offset<0||!Number.isInteger(limit)||limit<1||limit>50)throw Error('Некорректная страница комментариев');
    const t=this.task(taskId);return {...t,requirementsVersion:require('./queue-insights.cjs').requirements(t),title:t.title.slice(0,300),description:t.description.slice(0,12000),comments:t.comments.slice(offset,offset+limit).map((c,index)=>({...c,commentIndex:offset+index,...commentChunk(c.text,0)})),commentCount:t.commentCount,nextCommentsOffset:offset+limit<t.comments.length?offset+limit:null,descriptionTruncated:t.description.length>12000,fullRecordPath:`tasks/${t.id}.json`};
  },
  taskComment(taskId,commentIndex,textOffset,revision){
    if(!Number.isInteger(commentIndex)||commentIndex<0||!Number.isInteger(textOffset)||textOffset<0
       ||!Number.isInteger(revision)||revision<1)throw Error('Некорректная позиция или ревизия комментария');
    const t=this.task(taskId);
    if(t.revision!==revision)throw Error('Задача изменилась. Заново прочитайте страницу комментариев.');
    const comment=t.comments[commentIndex];
    if(!comment||textOffset>comment.text.length)throw Error('Позиция вне комментария');
    if(splitsSurrogatePair(comment.text,textOffset))throw Error('Позиция внутри суррогатной пары UTF-16');
    return {...comment,taskId,revision,commentIndex,...commentChunk(comment.text,textOffset)};
  },
  projectContext({taskId,query}={},requirements=this.instructionRequirements()){
    const tasks=this.taskSummaries({context:true}),docs=this.documents();let budget=12000;
    const instructions=[];for(const f of requirements.files){const info=readPage(this,f.path,0,Math.max(1,Math.min(24000,budget||1)),undefined,true);if(info.hash!==f.hash)changed();if(info.totalChars<=budget){instructions.push({path:f.path,text:info.text,hash:f.hash});budget-=info.totalChars;}}
    const included=new Set(instructions.map(d=>d.path)),missing=requirements.files.filter(d=>!included.has(d.path));
    const counts=Object.fromEntries(['planned','active','waiting','done','cancelled','superseded'].map(status=>[status,tasks.filter(t=>t.status===status).length]));
    const order={active:0,waiting:1,planned:2,done:3,cancelled:4,superseded:5};tasks.sort((a,b)=>order[a.status]-order[b.status]||(b.updatedAt||'').localeCompare(a.updatedAt||''));
    const selected=taskId?this.taskPage(taskId):null;
    const scopedTasks=selected?tasks.filter(t=>t.id===taskId||(selected.dependsOn||[]).includes(t.id)).slice(0,12):tasks.slice(0,25);
    const mapPath=this.resolve('knowledge/map.md'),map=fs.existsSync(mapPath)?readPage(this,'knowledge/map.md',0,5000,undefined,true):null;
    const p=this.project();
    const cp=selected?null:this.latestCheckpoint();if(cp){cp.summary=cp.summary.slice(0,2000);cp.nextStep=cp.nextStep.slice(0,2000);}
    const memory=this.memoryList({status:'active',limit:8});
    return {briefs:this.contextPack({taskId,maxChars:4000}),memory:{entries:memory.entries.map(({path,title,kind,source,verifiedAt,related})=>({path,title:title.slice(0,160),kind,source:String(source||'').slice(0,160),verifiedAt,related:String(related||'').slice(0,160)})),total:memory.total,hint:'Hypotheses are unverified. Read sources and full records with memory_list/file_read before relying on them. Stale records are excluded from this overview.'},project:{id:p.id,name:p.name.slice(0,200),description:(p.description||'').slice(0,1000),root:this.root},instructions,instructionStamp:requirements.stamp,requiresReading:missing.slice(0,30),remainingInstructionsCount:missing.length,instructionsReady:missing.length===0,instructionHint:missing.length?'Before making changes, read every required instruction through file_read. For the full instruction list use document_list(section=instructions).':'All required instructions included.',map,taskCounts:counts,tasks:scopedTasks.map(t=>({id:t.id,title:t.title.slice(0,160),status:t.status,priority:t.priority,workId:t.workId||null,dependsOn:t.dependsOn||[],execution:t.execution||null,type:(t.type||'task').slice(0,60),revision:t.revision,commentCount:t.commentCount})),totalTasks:tasks.length,documents:docs.slice(0,25).map(d=>({path:d.path,section:d.section})),totalDocuments:docs.length,selectedTask:selected,relevant:query?this.search(query,6).results:null,checkpoint:cp,hint:'Use task_read for task details and comments; document_list and file_list for pagination; file_read for text chunks. Task edits require the current revision.'};
  }
});


