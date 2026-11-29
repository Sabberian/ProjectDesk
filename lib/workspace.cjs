const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const digest=buffer=>createHash('sha256').update(buffer).digest('hex');
const textExtensions=/\.(md|txt|json|js|mjs|cjs|ts|tsx|jsx|css|html?|lua|luau|py|cs|c|cpp|h|shader|xml|yml|yaml|csv|log)$/i;
module.exports=(Store,{atomic,json,id})=>{
  Object.assign(Store.prototype,{
    fingerprint(relative){const p=this.resolve(relative);if(!fs.existsSync(p))return null;if(!fs.statSync(p).isFile())throw Error('Операция доступна только для отдельных файлов');return digest(fs.readFileSync(p));},
    documentInfo(relative){const p=this.resolve(relative);if(fs.statSync(p).size>2*1024*1024)throw Error('Файл слишком большой для текстового просмотра');const bytes=fs.readFileSync(p);return {path:relative,text:bytes.toString('utf8'),hash:digest(bytes)};},
    archive(relative,bytes,kind){
      const entry={id:id(),path:relative,kind,createdAt:new Date().toISOString(),size:bytes.length,hash:digest(bytes)};
      atomic(this.resolve(`.history/blobs/${entry.id}`),bytes);atomic(this.resolve(`.history/entries/${entry.id}.json`),entry);return entry;
    },
    writeArtifact(relative,content,encoding='utf8',expectedHash){
      if(!relative.startsWith('files/')||relative!==path.posix.normalize(relative)||relative.includes('\\'))throw Error('Рабочие файлы должны находиться в files/ без переходов через ..');
      const p=this.resolve(relative),exists=fs.existsSync(p);
      if(exists&&fs.statSync(p).size>25*1024*1024)throw Error('Редактирование существующего файла больше 25 MiB пока не поддерживается');
      if(exists && !expectedHash)throw Error('Файл уже существует. Сначала прочитайте artifact_read и передайте expectedHash для изменения.');
      if(expectedHash && this.fingerprint(relative)!==expectedHash)throw Error('Файл изменился после чтения. Прочитайте его заново.');
      const buffer=Buffer.from(content,encoding==='base64'?'base64':'utf8');
      if(buffer.length>25*1024*1024)throw Error('Максимальный размер — 25 MiB');
      if(exists)this.archive(relative,fs.readFileSync(p),'artifact');
      atomic(p,buffer);return {path:relative,absolutePath:p,hash:digest(buffer),updated:exists};
    },
    history(relative){
      const entries=this.list('.history/entries');
      // Read v0.1 histories without rewriting or discarding them.
      const base=this.resolve('.history');if(fs.existsSync(base))for(const filename of fs.readdirSync(base)){
        if(!filename.endsWith('.json')||filename==='ownership.json')continue;
        try{const old=json(this.resolve('.history/'+filename));const p=old?.path || (old?.id&&old?.title?`tasks/${old.id}.json`:null);if(!p)continue;
          entries.push({id:'legacy:'+filename,path:p,kind:old.path?'document':'task',createdAt:fs.statSync(this.resolve('.history/'+filename)).mtime.toISOString(),legacy:true});
        }catch{}
      }
      return entries.filter(e=>!relative||e.path===relative).sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
    },
    version(entryId){
      let entry,buffer;
      if(entryId.startsWith('legacy:')){const name=entryId.slice(7);if(!/^[\w.-]+\.json$/.test(name))throw Error('Некорректный ID');const old=json(this.resolve('.history/'+name));if(!old)throw Error('Версия не найдена');entry={id:entryId,path:old.path||`tasks/${old.id}.json`,kind:old.path?'document':'task'};buffer=Buffer.from(old.path?old.text:JSON.stringify(old,null,2));}
      else{if(!/^[\w-]+$/.test(entryId))throw Error('Некорректный ID');entry=json(this.resolve(`.history/entries/${entryId}.json`));if(!entry)throw Error('Версия не найдена');buffer=fs.readFileSync(this.resolve(`.history/blobs/${entryId}`));if(digest(buffer)!==entry.hash)throw Error('Сохранённая версия повреждена');}
      this.resolve(entry.path);return {entry,buffer};
    },
    historyPreview(entryId){const {entry,buffer}=this.version(entryId);return {...entry,text:entry.kind==='artifact'&&!textExtensions.test(entry.path)?null:buffer.subarray(0,200000).toString('utf8'),truncated:buffer.length>200000};},
    restoreVersion(entryId){
      const {entry,buffer}=this.version(entryId);
      if(entry.kind==='task'){const old=JSON.parse(buffer.toString('utf8')),current=this.task(old.id);return this.saveTask({...old,revision:current.revision},'user');}
      if(entry.kind==='document')return this.writeDocument(entry.path,buffer.toString('utf8'),'user');
      if(entry.kind==='artifact')return this.writeArtifact(entry.path,buffer.toString('base64'),'base64',this.fingerprint(entry.path));
      throw Error('Неизвестный вид версии');
    },
    trash(relative){
      if(!/^(files|notes|knowledge|skills)\//.test(relative)||relative!==path.posix.normalize(relative))throw Error('Этот файл нельзя удалить');
      const p=this.resolve(relative),hash=this.fingerprint(relative);if(!hash)throw Error('Файл не найден');
      const entry={id:id(),path:relative,hash,createdAt:new Date().toISOString(),status:'trashed'};
      fs.mkdirSync(this.resolve('.history/trash'),{recursive:true});
      // Persist intent before moving; an interrupted move can be retried safely.
      atomic(this.resolve(`.history/trash/${entry.id}.json`),entry);fs.renameSync(p,this.resolve(`.history/trash/${entry.id}.bin`));return entry;
    },
    trashList(){return this.list('.history/trash').filter(e=>e.status==='trashed'&&fs.existsSync(this.resolve(`.history/trash/${e.id}.bin`))).sort((a,b)=>b.createdAt.localeCompare(a.createdAt));},
    restoreTrash(entryId){
      if(!/^[\w-]+$/.test(entryId))throw Error('Некорректный ID');const entry=json(this.resolve(`.history/trash/${entryId}.json`));if(!entry||entry.status!=='trashed')throw Error('Файл уже восстановлен');
      if(!/^(files|notes|knowledge|skills)\//.test(entry.path)||entry.path!==path.posix.normalize(entry.path))throw Error('Некорректный путь восстановления');
      const target=this.resolve(entry.path);if(fs.existsSync(target))throw Error('На этом месте уже есть файл. Переименуйте его перед восстановлением.');
      const source=this.resolve(`.history/trash/${entryId}.bin`);if(digest(fs.readFileSync(source))!==entry.hash)throw Error('Файл в корзине повреждён');
      fs.mkdirSync(path.dirname(target),{recursive:true});fs.renameSync(source,target);entry.status='restored';entry.restoredAt=new Date().toISOString();atomic(this.resolve(`.history/trash/${entryId}.json`),entry);return entry;
    },
    latestCheckpoint(){
      const folder=this.resolve('checkpoints');if(!fs.existsSync(folder))return null;
      const latest=fs.readdirSync(folder).filter(n=>n.endsWith('.json')).map(name=>({name,time:fs.statSync(this.resolve('checkpoints/'+name)).mtimeMs})).sort((a,b)=>b.time-a.time).slice(0,20).map(f=>json(this.resolve('checkpoints/'+f.name))).filter(Boolean);
      const cp=latest.find(c=>c.nextStep)||latest[0];if(!cp)return null;return {id:cp.id,createdAt:cp.createdAt,reason:cp.reason,summary:cp.summary||'',nextStep:cp.nextStep||''};
    }
  });
};
