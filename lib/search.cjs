const fs=require('node:fs'),path=require('node:path'),{createHash,randomUUID}=require('node:crypto');
const textExtensions=/\.(md|txt|json|js|mjs|cjs|ts|tsx|jsx|css|html|lua|luau|py|cs|c|cpp|h|shader|xml|yml|yaml|csv|log)$/i;
const roots=['tasks','notes','instructions','knowledge','skills','files'];
const digest=text=>createHash('sha256').update(text).digest('hex');
const key=stat=>[stat.mtimeMs,stat.ctimeMs,stat.size,stat.ino].join(':');
const enrich=e=>({...e,lower:e.text.toLocaleLowerCase('ru'),titleLower:e.title.toLocaleLowerCase('ru')});
module.exports=Store=>{
  const indexes=new Map();
  Store.prototype.search=function(query,limit=60,{rebuild=false,onProgress=()=>{}}={}){
    const started=Date.now(),q=String(query||'').trim().toLocaleLowerCase('ru');
    if(q.length>300)throw Error('Поисковая строка слишком длинная');
    if(!Number.isInteger(limit)||limit<1||limit>200)throw Error('Лимит результатов — от 1 до 200');
    if(!q&&!rebuild)return {results:[],total:0,scanned:0,truncated:false};
    const projectId=this.project().id;let index=rebuild?null:indexes.get(this.root),rebuilt=!!rebuild,warning=null;
    if(index?.projectId!==projectId)index=null;
    if(!index){
      index={projectId,entries:new Map()};
      if(!rebuild)try{
        const file=this.resolve('.cache/search-v1.json');if(fs.statSync(file).size>64*1024*1024)throw Error('Слишком большой индекс');
        const envelope=JSON.parse(fs.readFileSync(file,'utf8'));if(typeof envelope.payload!=='string'||digest(envelope.payload)!==envelope.checksum)throw Error('Контрольная сумма индекса не совпала');
        const data=JSON.parse(envelope.payload);if(data.version!==1||data.projectId!==projectId||!Array.isArray(data.entries)||data.entries.length>100000)throw Error('Устаревший формат индекса');
        for(const pair of data.entries){
          if(!Array.isArray(pair)||pair.length!==2)throw Error('Повреждён индекс');const [relative,e]=pair;
          if(typeof relative!=='string'||!roots.some(r=>relative.startsWith(r+'/'))||relative.includes('\\')||relative!==path.posix.normalize(relative)||typeof e?.key!=='string'||typeof e.title!=='string'||typeof e.text!=='string'||e.text.length>2*1024*1024||e.taskId!==undefined&&typeof e.taskId!=='string')throw Error('Повреждён индекс');
          // Cached paths never drive file access; the real directory walk below
          // resolves each existing source through Store's boundary checks.
          index.entries.set(relative,enrich(e));
        }
      }catch(e){index.entries.clear();rebuilt=true;if(e.code!=='ENOENT')warning='Индекс прочитан заново из файлов: сохранённая версия недоступна или повреждена.';}
      indexes.set(this.root,index);if(indexes.size>4)indexes.delete(indexes.keys().next().value);
    }
    const cache=index.entries,seen=new Set(),results=[],issues=[];let scanned=0,truncated=false,bytes=0,read=0,reused=0,skipped=0,changed=rebuilt||index.persisted===false,lastProgress=0;
    const issue=(relative,e)=>{skipped++;if(issues.length<20)issues.push({path:relative,error:e.message});};
    const visit=(relative,kind,name)=>{
      if(scanned>=100000){truncated=true;return;}scanned++;seen.add(relative);
      try{
        const p=this.resolve(relative),stat=fs.statSync(p),stamp=key(stat);let entry=cache.get(relative);
        if(!entry||entry.key!==stamp){
          let text='',title=name,taskId;
          if(kind==='task'){
            if(stat.size>2*1024*1024)throw Error('Задача больше 2 MiB; найдите её через доску задач');
            const task=JSON.parse(fs.readFileSync(p,'utf8'));if(typeof task.title!=='string'||!Array.isArray(task.comments)||typeof task.id!=='string')throw Error('Повреждена запись задачи');
            title=task.title;taskId=task.id;text=[task.description,...task.comments.map(c=>c.text)].join('\n');read++;
          }else if(textExtensions.test(name)&&stat.size<=1024*1024){text=fs.readFileSync(p,'utf8');read++;}
          if(key(fs.statSync(p))!==stamp)throw Error('Файл изменился во время чтения. Повторите поиск.');
          entry=enrich({key:stamp,title,text,taskId});cache.set(relative,entry);changed=true;
        }else reused++;
        bytes+=(entry.text.length+entry.title.length+relative.length)*4+128;
        if(bytes>24*1024*1024){if(cache.delete(relative))changed=true;}
        const titleIndex=entry.titleLower.indexOf(q),position=entry.lower.indexOf(q),pathMatch=relative.toLocaleLowerCase('ru').includes(q);
        if(q&&(titleIndex>=0||position>=0||pathMatch))results.push({kind,title:entry.title,path:relative,taskId:entry.taskId,snippet:position<0?relative:entry.text.slice(Math.max(0,position-65),position+150).replace(/\s+/g,' '),rank:titleIndex>=0?0:position>=0?1:2});
      }catch(e){if(cache.delete(relative))changed=true;issue(relative,e);}
      if(Date.now()-lastProgress>100){lastProgress=Date.now();onProgress({scanned,read,reused});}
    };
    const walk=(dir,depth=0)=>{
      if(depth>40){truncated=true;return;}
      let files;try{files=this.files(dir);}catch(e){issue(dir,e);return;}
      for(const f of files){if(scanned>=100000){truncated=true;break;}if(f.name.startsWith('.')||(dir==='tasks'&&!f.directory&&!f.name.endsWith('.json')))continue;
        if(f.directory)walk(f.path,depth+1);else visit(f.path,dir==='tasks'?'task':dir.startsWith('files')?'file':'document',f.name);
      }
    };
    for(const dir of roots)walk(dir);
    for(const p of cache.keys())if(!seen.has(p)){cache.delete(p);changed=true;}
    let persisted=index.persisted!==false;
    if(changed)try{
      const payload=JSON.stringify({version:1,projectId,entries:[...cache].map(([p,{key,title,text,taskId}])=>[p,{key,title,text,taskId}])}),file=this.resolve('.cache/search-v1.json');
      if(Buffer.byteLength(payload)>48*1024*1024)throw Error('Превышен размер индекса');
      fs.mkdirSync(path.dirname(file),{recursive:true});const temporary=file+'.'+randomUUID()+'.tmp';
      try{fs.writeFileSync(temporary,JSON.stringify({checksum:digest(payload),payload}));fs.renameSync(temporary,file);persisted=true;}finally{if(fs.existsSync(temporary))fs.unlinkSync(temporary);}
    }catch{persisted=false;warning='Результаты готовы, но индекс не удалось сохранить. При следующем запуске файлы будут прочитаны заново.';}
    index.persisted=persisted;
    results.sort((a,b)=>a.rank-b.rank||a.title.localeCompare(b.title));onProgress({scanned,read,reused});
    return {results:results.slice(0,limit),total:results.length,scanned,truncated:truncated||results.length>limit||skipped>0,issues,skipped,index:{rebuilt,persisted,read,reused,elapsedMs:Date.now()-started,warning}};
  };
};
