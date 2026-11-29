const fs=require('node:fs');
const {createHash}=require('node:crypto');
const hash=text=>createHash('sha256').update(text).digest('hex');
module.exports=Store=>Object.assign(Store.prototype,{
  readChunk(relative,offset=0,maxChars=12000){
    if(!Number.isInteger(offset)||offset<0||!Number.isInteger(maxChars)||maxChars<1||maxChars>24000)throw Error('Размер части — от 1 до 24000 символов; offset неотрицательный');
    const p=this.resolve(relative);if(fs.statSync(p).size>16*1024*1024)throw Error('Текстовый файл больше 16 MiB. Разделите его на несколько документов.');
    const bytes=fs.readFileSync(p),text=bytes.toString('utf8'),end=Math.min(text.length,offset+maxChars);
    return {path:relative,text:text.slice(offset,end),hash:hash(bytes),offset,totalChars:text.length,nextOffset:end<text.length?end:null,truncated:end<text.length};
  },
  instructionRequirements(){
    const files=[];const walk=dir=>{for(const f of this.files(dir)){if(f.directory)walk(f.path);else if(/\.(md|txt)$/i.test(f.name))files.push({path:f.path,hash:this.fingerprint(f.path)});}};walk('instructions');files.sort((a,b)=>a.path.localeCompare(b.path));
    return {files,stamp:hash(JSON.stringify(files))};
  },
  documentPage(section,offset=0,limit=50){
    if(section&&!['notes','knowledge','instructions','skills'].includes(section))throw Error('Неизвестный раздел');
    if(!Number.isInteger(offset)||offset<0||!Number.isInteger(limit)||limit<1||limit>100)throw Error('Некорректная страница');
    const all=this.documents().filter(d=>!section||d.section===section);return {entries:all.slice(offset,offset+limit),total:all.length,nextOffset:offset+limit<all.length?offset+limit:null};
  },
  taskPage(taskId,offset=0,limit=30){
    if(!Number.isInteger(offset)||offset<0||!Number.isInteger(limit)||limit<1||limit>50)throw Error('Некорректная страница комментариев');
    const t=this.task(taskId);return {...t,title:t.title.slice(0,300),description:t.description.slice(0,12000),comments:t.comments.slice(offset,offset+limit).map(c=>({...c,text:c.text.slice(0,12000)})),commentCount:t.comments.length,nextCommentsOffset:offset+limit<t.comments.length?offset+limit:null,descriptionTruncated:t.description.length>12000,fullRecordPath:`tasks/${t.id}.json`};
  },
  projectContext({taskId,query}={},requirements=this.instructionRequirements()){
    const tasks=this.list('tasks'),docs=this.documents();let budget=12000;
    const instructions=[];for(const f of requirements.files){const info=this.readChunk(f.path,0,Math.max(1,Math.min(24000,budget||1)));if(info.totalChars<=budget){instructions.push({path:f.path,text:info.text,hash:f.hash});budget-=info.totalChars;}}
    const included=new Set(instructions.map(d=>d.path)),missing=requirements.files.filter(d=>!included.has(d.path));
    const counts=Object.fromEntries(['planned','active','waiting','done'].map(status=>[status,tasks.filter(t=>t.status===status).length]));
    const order={active:0,waiting:1,planned:2,done:3};tasks.sort((a,b)=>order[a.status]-order[b.status]||(b.updatedAt||'').localeCompare(a.updatedAt||''));
    const mapPath=this.resolve('knowledge/map.md'),map=fs.existsSync(mapPath)?this.readChunk('knowledge/map.md',0,5000):null;
    const p=this.project();
    const cp=this.latestCheckpoint();if(cp){cp.summary=cp.summary.slice(0,2000);cp.nextStep=cp.nextStep.slice(0,2000);}
    const memory=this.memoryList({status:'active',limit:8});
    return {briefs:this.contextPack({taskId,maxChars:4000}),memory:{entries:memory.entries.map(({path,title,kind,source,verifiedAt,related})=>({path,title:title.slice(0,160),kind,source:String(source||'').slice(0,160),verifiedAt,related:String(related||'').slice(0,160)})),total:memory.total,hint:'Hypotheses are unverified. Read sources and full records with memory_list/file_read before relying on them. Stale records are excluded from this overview.'},project:{id:p.id,name:p.name.slice(0,200),description:(p.description||'').slice(0,1000),root:this.root},instructions,instructionStamp:requirements.stamp,requiresReading:missing.slice(0,30),remainingInstructionsCount:missing.length,instructionsReady:missing.length===0,instructionHint:missing.length?'Before making changes, read every required instruction through file_read. For the full instruction list use document_list(section=instructions).':'All required instructions included.',map,taskCounts:counts,tasks:tasks.slice(0,25).map(t=>({id:t.id,title:t.title.slice(0,160),status:t.status,priority:t.priority,workId:t.workId||null,dependsOn:t.dependsOn||[],execution:t.execution||null,type:t.type.slice(0,60),revision:t.revision,commentCount:t.comments.length})),totalTasks:tasks.length,documents:docs.slice(0,25).map(d=>({path:d.path,section:d.section})),totalDocuments:docs.length,selectedTask:taskId?this.taskPage(taskId):null,relevant:query?this.search(query,6).results:null,checkpoint:cp,hint:'Use task_read for task details and comments; document_list and file_list for pagination; file_read for text chunks. Task edits require the current revision.'};
  }
});


