const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const id = () => randomUUID();
function rawAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.' + id() + '.tmp';
  try {
    fs.writeFileSync(tmp, typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value, null, 2), 'utf8');
    for(let attempt=0;;attempt++)try{fs.renameSync(tmp,file);break;}catch(e){
      if(process.platform!=='win32'||!['EPERM','EACCES','EBUSY'].includes(e.code)||attempt>=5)throw e;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10*2**attempt);
    }
  } finally {try{if(fs.existsSync(tmp))fs.unlinkSync(tmp);}catch{}}
}
const database=require("./sqlite-store.cjs");
function atomic(file,value){if(!database.write(file,value,rawAtomic))rawAtomic(file,value);}
function json(file, fallback = null) {
  const result=database.read(file,fallback,rawAtomic);if(result.managed)return result.value;
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch(e) { if(e.code === 'ENOENT') return fallback; throw e; }
}
const states = ['planned', 'active', 'waiting', 'done', 'cancelled', 'superseded'];
class Store {
  constructor(root) { this.root = path.resolve(root); }
  resolve(relative = '.') {
    if(path.isAbsolute(relative)||relative.includes(':'))throw Error('Используйте относительный путь проекта');
    const p = path.resolve(this.root, relative);
    if (p !== this.root && !p.startsWith(this.root + path.sep)) throw Error('Путь вне проекта');
    // Reject junctions/symlinks, including ancestors, to preserve project boundaries.
    let current = p;
    while (current !== path.dirname(current)) {
      try{if(fs.lstatSync(current).isSymbolicLink())throw Error('Ссылки на внешние папки не поддерживаются');}catch(e){if(e.code!=='ENOENT')throw e;}
      current = path.dirname(current);
    }
    return p;
  }
  create(name, description='') {
    if(fs.existsSync(this.root)&&fs.readdirSync(this.root).length)throw Error('Папка уже существует и не пуста. Выберите другое название.');
    if (fs.existsSync(path.join(this.root, 'project.json'))) throw Error('Здесь уже есть проект');
    for (const dir of ['tasks','notes','knowledge','instructions','skills','files','chats','checkpoints','.history','.requests']) fs.mkdirSync(this.resolve(dir), {recursive:true});
    atomic(this.resolve('project.json'), {version:1,id:id(),name,description,createdAt:new Date().toISOString()});
    atomic(this.resolve('instructions/README.md'), '# Инструкции проекта\n\nОпишите цели и ограничения проекта. Агент предлагает изменения ваших записей через подтверждение.\n');
    atomic(this.resolve('knowledge/map.md'), '# Карта проекта\n\nПроект создан. Здесь агент поддерживает краткое описание текущего состояния и ссылки на важные материалы.\n');
    atomic(this.resolve('.history/ownership.json'),{'knowledge/map.md':'agent','instructions/README.md':'user'});atomic(this.resolve('.history/document-stamps.json'),{'knowledge/map.md':this.fingerprint('knowledge/map.md')});
    return this.project();
  }
  project() { const p=json(this.resolve('project.json')); if(!p) throw Error('project.json не найден');if(p.version!==1)throw Error('Неподдерживаемый формат проекта. Нужна совместимая версия приложения; данные не изменены.');if(typeof p.id!=='string'||!/^[a-f0-9-]{36}$/.test(p.id)||typeof p.name!=='string'||!p.name.trim()||p.description!==undefined&&typeof p.description!=='string')throw Error('Повреждены сведения project.json');return {...p,root:this.root}; }
  taskSummaries(options){return database.taskSummaries(this.root,relative=>this.resolve(relative),rawAtomic,options);}
  list(dir) {if(['tasks','.requests','checkpoints'].includes(dir))return database.list(this.root,dir,file=>json(file),rawAtomic); const p=this.resolve(dir); if(!fs.existsSync(p)) return []; return fs.readdirSync(p).filter(n=>n.endsWith('.json')).map(n=>json(this.resolve(`${dir}/${n}`))).filter(Boolean); }
  task(taskId) { if(!/^[a-zA-Z0-9-]+$/.test(taskId)) throw Error('Некорректный ID'); const t=json(this.resolve(`tasks/${taskId}.json`)); if(!t) throw Error('Задача не найдена'); return t; }
  saveTask(data, actor='user') {
    data=Object.fromEntries(Object.entries(data).filter(([k])=>['id','title','description','status','priority','type','parentId','revision','attachments','dependsOn','execution','workId',...(actor==='user'?['comments','author','agentModel']:[])].includes(k)));
    const old=data.id ? this.task(data.id) : null;
    if(old && data.revision != null && data.revision !== old.revision) throw Error('Задача изменена. Обновите её перед сохранением.');
    const t={id:id(),title:'',description:'',status:'planned',priority:'normal',type:'task',parentId:null,comments:[],attachments:[],author:actor,...old,...data};
    if(actor==='user'&&old&&(t.title!==old.title||t.description!==old.description))t.author='user';
    if(!t.title?.trim()) throw Error('Укажите название задачи');
    if(!states.includes(t.status)) throw Error('Некорректный статус');
    if(!['low','normal','high','urgent'].includes(t.priority)) throw Error('Некорректный приоритет');
    if(t.parentId) { if(t.parentId===t.id) throw Error('Задача не может быть своей подзадачей'); let p=this.task(t.parentId); const seen=new Set([t.id]); while(p) { if(seen.has(p.id)) throw Error('Цикл подзадач'); seen.add(p.id); p=p.parentId ? this.task(p.parentId) : null; } }
    t.dependsOn = require('./task-plan.cjs').validateDependencies(this,t);
    if(t.execution?.authority==='documentary'&&t.execution.writePaths===undefined)t.execution={...t.execution,writePaths:['notes/tasks/'+t.id]};
    t.execution = require('./task-plan.cjs').executionPlan(t.execution);
    if(!old&&t.status==='planned'&&t.execution.authority==='implementation'&&!t.execution.exclusive.includes('asset-pipeline')&&
       /^(?:requiredTools|обязательные инструменты)\s*:\s*[^\r\n]*\bbuild_run\b/im.test(t.description)){
      t.execution=require('./task-plan.cjs').executionPlan({...t.execution,exclusive:[...t.execution.exclusive,'asset-pipeline']});
    }
    require('./task-authority.cjs').documentary(t);
    if(old?.status==='done'&&t.status!=='done'&&this.list('tasks').some(other=>other.status==='active'&&(other.dependsOn||[]).includes(t.id)))throw Error('От этой задачи уже зависит работающий исполнитель');
    if(t.status==='active' && t.dependsOn.some(dependency=>this.task(dependency).status!=='done')) throw Error('Сначала завершите зависимости задачи');
    if(actor==='agent' && old?.author==='user' && (t.title!==old.title || t.description!==old.description)) return this.request('editTask',{...t},'Изменить вашу задачу');
    if(old) this.archive(`tasks/${t.id}.json`,Buffer.from(JSON.stringify(old,null,2)),'task');
    t.revision=(old?.revision||0)+1; t.updatedAt=new Date().toISOString();
    // Never import historical done cards into a fresh reflection batch.
    if(!t.firstCompletedAt&&old?.status==='done')t.firstCompletedAt='legacy';
    if(t.status==='done'&&!t.firstCompletedAt)t.firstCompletedAt=t.updatedAt;
    atomic(this.resolve(`tasks/${t.id}.json`),t);
    require('./workspace-scope-sync.cjs').taskChanged(this,t);
    return t;
  }
  comment(taskId,text,actor='user',delivery=null) {
    if(!text?.trim())throw Error('Комментарий пуст');
    const t=this.task(taskId); t.comments.push({id:id(),text,author:actor,createdAt:new Date().toISOString(),...(delivery?{delivery}:{})});
    this.archive(`tasks/${t.id}.json`,Buffer.from(JSON.stringify(this.task(taskId),null,2)),'task');
    t.revision++;t.updatedAt=new Date().toISOString();atomic(this.resolve(`tasks/${t.id}.json`),t);
    require('./workspace-scope-sync.cjs').taskChanged(this,t);return t;
  }
  documents() {
    const out=[];
    for(const dir of ['notes','knowledge','instructions','skills']) {
      const walk=rel=> { for(const f of this.files(rel)) { if(f.directory) walk(f.path); else if(/\.(md|txt)$/i.test(f.name)) out.push({path:f.path,name:f.name,section:dir}); } }; walk(dir);
    } return out;
  }
  writeDocument(relative,text,actor='user',expectedHash) {
    if(typeof text!=='string')throw Error('Документ должен содержать текст');if(Buffer.byteLength(text,'utf8')>2*1024*1024)throw Error('Документ больше 2 MiB. Разделите его на несколько файлов.');
    if(relative!==path.posix.normalize(relative)||relative.includes('\\'))throw Error('Некорректный путь документа');
    if(!/^(notes|knowledge|instructions|skills)\/.+\.(md|txt)$/i.test(relative)) throw Error('Выберите текстовый документ в разделе знаний');
    const p=this.resolve(relative);const metaFile=this.resolve('.history/ownership.json'),stampFile=this.resolve('.history/document-stamps.json'),owners=json(metaFile,{}),stamps=json(stampFile,{}),key=process.platform==='win32'?relative.toLowerCase():relative,same=k=>(process.platform==='win32'?k.toLowerCase():k)===key,matching=Object.keys(owners).filter(same),knownStamp=Object.entries(stamps).find(([k])=>same(k))?.[1];
    if(expectedHash!==undefined&&expectedHash!==this.fingerprint(relative))throw Error('Документ изменён другим участником. Откройте его заново перед сохранением.');
    if(actor==='agent' && fs.existsSync(p) && (!matching.length||matching.some(k=>owners[k]!=='agent')||knownStamp&&knownStamp!==this.fingerprint(relative))) return this.request('writeDocument',{path:relative,text},'Изменить вашу запись');
    if(fs.existsSync(p)) this.archive(relative,fs.readFileSync(p),'document');
    atomic(p,text);for(const old of Object.keys(owners).filter(same))delete owners[old];for(const old of Object.keys(stamps).filter(same))delete stamps[old];owners[key]=actor;stamps[key]=createHash('sha256').update(text,'utf8').digest('hex');atomic(metaFile,owners);atomic(stampFile,stamps);return {path:relative,saved:true,hash:createHash('sha256').update(text,'utf8').digest('hex')};
  }
  request(kind,data,label) {
    const r={id:id(),kind,data,label,status:'pending',createdAt:new Date().toISOString()};
    if(kind==='writeDocument'||kind==='deleteFile'){
      if(kind==='deleteFile'&&!/^(files|notes|knowledge|skills)\//.test(data.path))throw Error('Удаление этого файла запрещено');
      r.beforeHash=this.fingerprint(data.path);if(kind==='writeDocument')r.beforeText=fs.existsSync(this.resolve(data.path))?this.text(data.path):'';
    }
    if(kind==='editTask'){const old=this.task(data.id);r.beforeText=`${old.title}\n\n${old.description}`;r.afterText=`${data.title}\n\n${data.description}`;}
    atomic(this.resolve(`.requests/${r.id}.json`),r); return {approvalRequired:true,requestId:r.id};
  }
  approve(requestId,accept) {
    if(!/^[\w-]+$/.test(requestId)) throw Error('Некорректный ID');
    const file=this.resolve(`.requests/${requestId}.json`), r=json(file); if(!r || r.status!=='pending') throw Error('Запрос уже обработан');
    if(accept) {
      if(Object.hasOwn(r,'beforeHash')&&this.fingerprint(r.data.path)!==r.beforeHash)throw Error('Файл изменился после запроса. Отклоните запрос и попросите агента подготовить новое изменение.');
      if(r.kind==='writeDocument') this.writeDocument(r.data.path,r.data.text,'user');
      else if(r.kind==='editTask') this.saveTask(r.data,'user');
      else if(r.kind==='deleteFile') this.trash(r.data.path);
      else throw Error('Неизвестный запрос');
    }
    r.status=accept?'accepted':'declined'; atomic(file,r); return r;
  }
  files(relative='files') {
    return fs.readdirSync(this.resolve(relative),{withFileTypes:true}).filter(f=>!f.isSymbolicLink()).map(f=>({name:f.name,path:path.posix.join(relative.replaceAll('\\','/'),f.name),directory:f.isDirectory()})).sort((a,b)=>Number(b.directory)-Number(a.directory)||a.name.localeCompare(b.name));
  }
  text(relative) { const p=this.resolve(relative); if(fs.statSync(p).size>2*1024*1024) throw Error('Файл слишком большой для текстового просмотра'); return fs.readFileSync(p,'utf8'); }
  import(source,folder='files') { if(!/^files(?:\/|$)/.test(folder)||folder!==path.posix.normalize(folder)) throw Error('Импорт доступен в разделе файлов'); const target=this.resolve(path.join(folder,path.basename(source))); if(fs.existsSync(target)) throw Error('Файл с таким именем уже существует'); fs.copyFileSync(source,target,fs.constants.COPYFILE_EXCL); return path.relative(this.root,target).replaceAll('\\','/'); }
  checkpoint(reason,extra={}) { const cp={id:id(),reason,createdAt:new Date().toISOString(),tasks:this.list('tasks'),...extra}; atomic(this.resolve(`checkpoints/${cp.id}.json`),cp); return cp; }
  snapshot({chatLimit,chatOnly=false}={}) { const page=chatLimit?this.chatPage({limit:chatLimit}):null;return {project:this.project(),tasks:this.list('tasks'),documents:chatOnly?[]:this.documents(),requests:this.list('.requests').filter(r=>r.status==='pending'),chat:page?page.entries:json(this.resolve('chats/messages.json'),[]),chatHistory:page?{total:page.total,nextBeforeId:page.nextBeforeId}:undefined,runtime:json(this.resolve('chats/runtime.json'),{}),checkpoint:chatOnly?null:this.latestCheckpoint()}; }
}
require('./workspace.cjs')(Store,{atomic,json,id,rawAtomic});
require('./context.cjs')(Store);
require('./memory.cjs')(Store);
require('./briefs.cjs')(Store,{json,rawAtomic});
require('./search.cjs')(Store);
require('./chat-history.cjs')(Store);
Store.prototype.createBackup=function(parent,reason,progress,options){return require('./backups.cjs').snapshot(this.root,parent,reason,progress,options);};
// Serialize writes across the Electron process and standalone MCP processes.
Store.prototype.messageById=function(id){return database.getMessage(this.resolve('chats/messages.json'),id,rawAtomic);};
Store.prototype.appendMessage=function(message){return database.append(this.resolve('chats/messages.json'),message,rawAtomic);};
Store.prototype.artifactIdentity=function(relative){return require('./artifact-copy.cjs').identity(this,relative);};
Store.prototype.copyArtifact=function(args){return require('./artifact-copy.cjs').copy(this,args);};
Store.prototype.transaction=function(fn){return fn();};
const locked=new Set();
for(const method of ['transaction','briefSave','briefVerify','appendMessage','memorySave','saveTask','comment','writeDocument','writeArtifact','request','approve','checkpoint','restoreVersion','trash','restoreTrash','createBackup']) {
  const original=Store.prototype[method];
  Store.prototype[method]=function(...args){
    if(locked.has(this.root))return original.apply(this,args);
    const lock=this.resolve('.history/write.lock');fs.mkdirSync(path.dirname(lock),{recursive:true});
    const started=Date.now();let fd;
    while(fd==null){try{fd=fs.openSync(lock,'wx');}catch(e){
      const exists=e.code==='EEXIST';
      // Windows can return access denied while a previously held file is being removed.
      if(!exists&&!(process.platform==='win32'&&['EPERM','EACCES'].includes(e.code)))throw e;
      if(exists)try{const pid=Number(fs.readFileSync(lock,'utf8'));if(pid){try{process.kill(pid,0);}catch(err){if(err.code==='ESRCH'){fs.unlinkSync(lock);continue;}}}}catch{}
      if(Date.now()-started>5000){
        if(!exists)throw e;
        throw Error('Проект занят сохранением. Повторите действие.');
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,20);
    }}
    try{
      fs.writeFileSync(fd,String(process.pid));
      locked.add(this.root);
      return method==='createBackup'?original.apply(this,args):database.transaction(this.root,()=>original.apply(this,args));
    }finally{locked.delete(this.root);fs.closeSync(fd);fs.unlinkSync(lock);}
  };
}
// Keep the lock-wrapped transaction above: filesystem lock first, SQLite second.
// Replacing it here would invert lock order against saveTask/writeArtifact.
Store.prototype.databaseStatus=function(options){return database.status(this.root,options);};
Store.prototype.migrateDatabase=function(){
  return database.migrate(this.root,file=>{
    if(!database.read(file,null,rawAtomic,false).managed)json(file);
  });
};
module.exports={Store,atomic,json,id,rawAtomic};

