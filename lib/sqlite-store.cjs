// SQLite is authoritative; JSON files are synchronized portable projections and migration inputs.
const fs=require('node:fs'),path=require('node:path'),{DatabaseSync}=require('node:sqlite');
const contexts=new Map(),connections=new Map();let pooled=false;
function pool(enabled){pooled=enabled;if(!enabled){for(const db of connections.values())db.close();connections.clear();}}
function release(db){if(![...connections.values()].includes(db))db.close();}
function closeRoot(root){const db=connections.get(root);if(db){connections.delete(root);db.close();}}
function poolStatus(){return {open:connections.size,transactions:contexts.size,limit:4};}
function trim(){let closed=0;for(const root of [...connections.keys()])if(!contexts.has(root)){closeRoot(root);closed++;}return closed;}
const pattern=/^(?:tasks\/[^/]+\.json|\.requests\/[^/]+\.json|checkpoints\/[^/]+\.json|chats\/[^/]+\.json|\.orchestrator\/(?:state|pipeline|reviews|workspaces|recovery)\.json|\.orchestrator\/workers\/[^/]+\/chats\/[^/]+\.json)$/;
function location(file){file=path.resolve(file);let root=path.dirname(file);while(root!==path.dirname(root)){if(fs.existsSync(path.join(root,'project.json'))){const key=path.relative(root,file).replaceAll('\\','/');return pattern.test(key)?{root,key,file}:null;}root=path.dirname(root);}return null;}
function stamp(file){try{const s=fs.statSync(file);return [s.size,s.mtimeMs,s.ctimeMs,s.ino].join(':');}catch(e){if(e.code==='ENOENT')return null;throw e;}}
function open(root){
 if(pooled&&connections.has(root))return connections.get(root);
 const dir=path.join(root,'.history');fs.mkdirSync(dir,{recursive:true});
 for(const p of [dir,path.join(dir,'state.sqlite')])if(fs.existsSync(p)&&fs.lstatSync(p).isSymbolicLink())throw Error('SQLite storage cannot use a symlink');
 const db=new DatabaseSync(path.join(dir,'state.sqlite'));
 try{db.function('content_hash',{deterministic:true},value=>require('node:crypto').createHash('sha256').update(String(value)).digest('hex'));db.function('fold',{deterministic:true},value=>String(value).toLocaleLowerCase('ru'));db.exec('PRAGMA busy_timeout=12000;');const started=Date.now();
 for(;;)try{if(db.prepare('PRAGMA journal_mode').get().journal_mode!=='wal')db.exec('PRAGMA journal_mode=WAL;');db.exec('PRAGMA synchronous=FULL;');const version=db.prepare('PRAGMA user_version').get().user_version;if(version>1)throw Error('База данных создана более новой версией Project Desk');if(version<1)db.exec(`CREATE TABLE IF NOT EXISTS records(path TEXT PRIMARY KEY, payload TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1, mirror_stamp TEXT, pending INTEGER NOT NULL DEFAULT 0);CREATE TABLE IF NOT EXISTS messages(scope TEXT NOT NULL,id TEXT NOT NULL,ordinal INTEGER NOT NULL,payload TEXT NOT NULL,body TEXT NOT NULL,role TEXT NOT NULL,PRIMARY KEY(scope,id));CREATE INDEX IF NOT EXISTS message_order ON messages(scope,ordinal);CREATE TABLE IF NOT EXISTS events(scope TEXT NOT NULL,id TEXT NOT NULL,kind TEXT,payload TEXT NOT NULL,status TEXT NOT NULL,PRIMARY KEY(scope,id));CREATE TABLE IF NOT EXISTS decisions(scope TEXT NOT NULL,id TEXT NOT NULL,work_id TEXT,status TEXT,payload TEXT NOT NULL,PRIMARY KEY(scope,id));PRAGMA user_version=1;`);break;}catch(error){if(![5,6].includes(error.errcode)||Date.now()-started>5000)throw error;Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,20);}
 }catch(error){db.close();throw error;}
 db.exec('PRAGMA cache_size=-2048; PRAGMA mmap_size=0;');
 if(pooled){if(connections.size>=4){const old=[...connections.keys()].find(key=>!contexts.has(key));if(old)closeRoot(old);}connections.set(root,db);}return db;
}
function using(root,fn){if(contexts.has(root))return fn(contexts.get(root).db);const db=open(root);try{return fn(db);}finally{release(db);}}
function transaction(root,fn){root=path.resolve(root);if(contexts.has(root))return fn();const db=open(root),context={db,exports:new Map()};contexts.set(root,context);let value,begun=false;try{db.exec('BEGIN IMMEDIATE');begun=true;value=fn();if(value&&typeof value.then==='function')throw Error('SQLite transaction must not span asynchronous operations');db.exec('COMMIT');}catch(e){if(begun)db.exec('ROLLBACK');throw e;}finally{contexts.delete(root);release(db);}for(const [file,{value,writer}]of context.exports)exportFile(file,value,writer);return value;}
function indices(db,key,value){if(/(?:^|\/)chats\/messages\.json$/.test(key)){
 if(!Array.isArray(value)||value.some(m=>!m||typeof m.id!=='string'||typeof m.text!=='string'||typeof m.role!=='string'))throw Error('Повреждён формат истории чата');
 db.prepare('DELETE FROM messages WHERE scope=?').run(key);const stmt=db.prepare('INSERT INTO messages(scope,id,ordinal,payload,body,role) VALUES(?,?,?,?,?,?)');value.forEach((m,n)=>stmt.run(key,m.id,n,JSON.stringify(m),m.text,m.role));
 }if(key==='.orchestrator/pipeline.json'){
 db.prepare('DELETE FROM events WHERE scope=?').run(key);const stmt=db.prepare('INSERT INTO events(scope,id,kind,payload,status) VALUES(?,?,?,?,?)');for(const e of value.inbox||[])stmt.run(key,e.id,e.kind||'',JSON.stringify(e),'pending');for(const id of value.processed||[])stmt.run(key,id,'','{}','processed');db.prepare('DELETE FROM decisions WHERE scope=?').run(key);const decision=db.prepare('INSERT INTO decisions(scope,id,work_id,status,payload) VALUES(?,?,?,?,?)');for(const d of value.decisions||[])decision.run(key,d.id,d.workId||null,d.status,JSON.stringify(d));
 }}
function put(db,key,value,mirror,pending){const payload=JSON.stringify(value);indices(db,key,value);db.prepare('INSERT INTO records(path,payload,mirror_stamp,pending) VALUES(?,?,?,?) ON CONFLICT(path) DO UPDATE SET payload=excluded.payload,revision=records.revision+1,mirror_stamp=excluded.mirror_stamp,pending=excluded.pending').run(key,payload,mirror,pending);}
function exportFile(file,value,writer){const loc=location(file);return using(loc.root,db=>{const nested=contexts.has(loc.root);db.exec(nested?'SAVEPOINT projection':'BEGIN IMMEDIATE');try{const row=db.prepare('SELECT payload FROM records WHERE path=?').get(loc.key);if(!row)throw Error('Нет записи для восстановления проекции');writer(file,row.payload);db.prepare('UPDATE records SET mirror_stamp=?,pending=0 WHERE path=?').run(stamp(file),loc.key);db.exec(nested?'RELEASE projection':'COMMIT');return JSON.parse(row.payload);}catch(error){db.exec(nested?'ROLLBACK TO projection; RELEASE projection':'ROLLBACK');throw error;}});}
function write(file,value,writer){const loc=location(file);if(!loc)return false;const data=Buffer.isBuffer(value)?JSON.parse(value.toString('utf8')):typeof value==='string'?JSON.parse(value):value;
 const context=contexts.get(loc.root);if(context){put(context.db,loc.key,data,stamp(file),1);context.exports.set(file,{value:data,writer});}else transaction(loc.root,()=>{const ctx=contexts.get(loc.root);put(ctx.db,loc.key,data,stamp(file),1);ctx.exports.set(file,{value:data,writer});});return true;}
function read(file,fallback,writer,returnValue=true){const loc=location(file);if(!loc)return {managed:false};return using(loc.root,db=>{let row=db.prepare('SELECT path,mirror_stamp,pending'+(returnValue?',payload':'')+' FROM records WHERE path=?').get(loc.key);if(row?.pending&&!row.payload)row.payload=db.prepare('SELECT payload FROM records WHERE path=?').get(loc.key).payload;const current=stamp(file);if((row?.pending||!row||row.mirror_stamp!==current)&&!contexts.has(loc.root))return transaction(loc.root,()=>read(file,fallback,writer,returnValue));if(row?.pending){const value=JSON.parse(row.payload);if(contexts.get(loc.root)?.exports.has(file))return {managed:true,value};return {managed:true,value:exportFile(file,value,writer)};}
 if(!row||row.mirror_stamp!==current){if(!current){if(row){db.prepare('DELETE FROM records WHERE path=?').run(loc.key);db.prepare('DELETE FROM messages WHERE scope=?').run(loc.key);}return {managed:true,value:fallback};}const value=JSON.parse(fs.readFileSync(file,'utf8'));db.exec(contexts.has(loc.root)?'SAVEPOINT imported':'BEGIN IMMEDIATE');try{put(db,loc.key,value,current,0);db.exec(contexts.has(loc.root)?'RELEASE imported':'COMMIT');}catch(e){db.exec(contexts.has(loc.root)?'ROLLBACK TO imported; RELEASE imported':'ROLLBACK');throw e;}row={payload:JSON.stringify(value)};}
 return {managed:true,value:returnValue?JSON.parse(row.payload):undefined};
 });}
function append(file,message,writer){read(file,[],writer,false);const loc=location(file);return transaction(loc.root,()=>{const ctx=contexts.get(loc.root),db=ctx.db;if(!db.prepare('SELECT path FROM records WHERE path=?').get(loc.key))put(db,loc.key,[],stamp(file),1);const old=db.prepare('SELECT ordinal,payload FROM messages WHERE scope=? AND id=?').get(loc.key,message.id);const value={createdAt:new Date().toISOString(),...(old?JSON.parse(old.payload):{}),...message};if(typeof value.id!=='string'||typeof value.text!=='string'||typeof value.role!=='string')throw Error('Некорректное сообщение');const serialized=JSON.stringify(value);if(old){db.prepare('UPDATE records SET payload=json_set(payload,?,json(?)),revision=revision+1,pending=1 WHERE path=?').run('$['+old.ordinal+']',serialized,loc.key);db.prepare('UPDATE messages SET payload=?,body=?,role=? WHERE scope=? AND id=?').run(serialized,value.text,value.role,loc.key,value.id);}else{const ordinal=Number(db.prepare('SELECT coalesce(max(ordinal),-1)+1 n FROM messages WHERE scope=?').get(loc.key).n);db.prepare('UPDATE records SET payload=json_insert(payload,?,json(?)),revision=revision+1,pending=1 WHERE path=?').run('$[#]',serialized,loc.key);db.prepare('INSERT INTO messages(scope,id,ordinal,payload,body,role) VALUES(?,?,?,?,?,?)').run(loc.key,value.id,ordinal,serialized,value.text,value.role);}ctx.exports.set(file,{value:db.prepare('SELECT payload FROM records WHERE path=?').get(loc.key).payload,writer});return value;});}

function chatPage(file,{beforeId=null,limit=40,query=''}={},writer){read(file,[],writer,false);const loc=location(file);return using(loc.root,db=>{let end=Number.MAX_SAFE_INTEGER;if(beforeId!==null){const at=db.prepare('SELECT ordinal FROM messages WHERE scope=? AND id=?').get(loc.key,beforeId);if(!at)throw Error('Сообщение, от которого открыта страница, отсутствует. Вернитесь к последним сообщениям.');end=at.ordinal;}const q=query.trim().toLocaleLowerCase('ru'),count=Number(db.prepare('SELECT count(*) n FROM messages WHERE scope=?').get(loc.key).n),matching=q?Number(db.prepare('SELECT count(*) n FROM messages WHERE scope=? AND instr(fold(body),?)>0').get(loc.key,q).n):count,rows=q?db.prepare('SELECT payload FROM messages WHERE scope=? AND ordinal<? AND instr(fold(body),?)>0 ORDER BY ordinal DESC LIMIT ?').all(loc.key,end,q,limit+1).reverse():db.prepare('SELECT payload FROM messages WHERE scope=? AND ordinal<? ORDER BY ordinal DESC LIMIT ?').all(loc.key,end,limit+1).reverse();const more=rows.length>limit,page=rows.slice(-limit).map(r=>JSON.parse(r.payload));return {entries:page.map(m=>{const match=q?m.text.toLocaleLowerCase('ru').indexOf(q):0,offset=Math.max(0,match-1000);return {id:m.id,role:m.role,createdAt:m.createdAt,partial:!!m.partial,text:m.text.slice(offset,offset+8000),offset,totalChars:m.text.length,truncated:offset>0||m.text.length>offset+8000};}),total:matching,totalMessages:count,nextBeforeId:more?page[0].id:null,beforeId,query};});}
function chatRead(file,id,offset,maxChars,writer){read(file,[],writer,false);const loc=location(file);return using(loc.root,db=>{const row=db.prepare('SELECT payload FROM messages WHERE scope=? AND id=?').get(loc.key,id);if(!row)throw Error('Сообщение не найдено');const m=JSON.parse(row.payload);return {id:m.id,role:m.role,createdAt:m.createdAt,text:m.text.slice(offset,offset+maxChars),offset,totalChars:m.text.length,nextOffset:offset+maxChars<m.text.length?offset+maxChars:null};});}
function getMessage(file,id,writer){read(file,[],writer,false);const loc=location(file);return using(loc.root,db=>{const r=db.prepare('SELECT payload FROM messages WHERE scope=? AND id=?').get(loc.key,id);return r?JSON.parse(r.payload):null;});}

function migrate(root,reader){
 // Compare file metadata in one pass. Only dirty projections need the full
 // path lookup, reimport or pending transaction recovery.
 const known=using(root,db=>new Map(db.prepare('SELECT path,mirror_stamp,pending FROM records').all().map(row=>[row.path,row])));
 let count=0;
 function walk(relative){
   const dir=path.join(root,relative);
   if(!fs.existsSync(dir))return;
   if(fs.lstatSync(dir).isSymbolicLink())throw Error('Не поддерживаются ссылки при миграции');
   for(const e of fs.readdirSync(dir,{withFileTypes:true})){
     if(e.isSymbolicLink())throw Error('Не поддерживаются ссылки при миграции');
     const next=relative+'/'+e.name;
     if(e.isDirectory()&&(next==='.orchestrator/workers'||next.startsWith('.orchestrator/workers/')))walk(next);
     else if(e.isFile()&&pattern.test(next)){
       const row=known.get(next),file=path.join(root,next);
       if(!row||row.pending||row.mirror_stamp!==stamp(file))reader(file);
       count++;
     }
   }
 }
 for(const dir of ['tasks','.requests','checkpoints','chats','.orchestrator'])walk(dir);
 return count;
}
function settledWorkers(root){
 // Only skip workers with two known, clean records. Missing, damaged or
 // unfinished streams still use normal startup recovery.
 const rows=using(root,db=>db.prepare("SELECT path,payload FROM records WHERE pending=0 AND (path GLOB '.orchestrator/workers/*/chats/runtime.json' OR path GLOB '.orchestrator/workers/*/chats/stream.json')").all());
 const empty=new Set(),idle=new Set();
 for(const row of rows){
   const id=row.path.split('/')[2];
   if(row.path.endsWith('/stream.json')){
     if(row.payload==='{}')empty.add(id);
   }else{
     try{if(['idle','paused'].includes(JSON.parse(row.payload)?.status))idle.add(id);}catch{}
   }
 }
 return new Set([...empty].filter(id=>idle.has(id)));
}
function list(root,dir,reader,writer){const folder=path.join(root,dir);if(fs.existsSync(folder))for(const name of fs.readdirSync(folder))if(name.endsWith('.json'))reader(path.join(folder,name));const prefix=dir+'/';const rows=using(root,db=>db.prepare('SELECT path,payload,pending FROM records WHERE substr(path,1,?)=?').all(prefix.length,prefix));return rows.filter(r=>!r.path.slice(prefix.length).includes('/')).map(r=>{if(r.pending)read(path.join(root,r.path),null,writer);return JSON.parse(r.payload);});}

function taskSummaries(root,resolve,writer,{context=false}={}){
 const folder=resolve('tasks'),names=new Set(fs.existsSync(folder)?fs.readdirSync(folder).filter(n=>n.endsWith('.json')).map(n=>'tasks/'+n):[]);
 for(const row of using(root,db=>db.prepare("SELECT path FROM records WHERE path GLOB 'tasks/*.json'").all()))if(!row.path.slice(6).includes('/'))names.add(row.path);
 for(const relative of names)read(resolve(relative),null,writer,false);
 return using(root,db=>db.prepare("SELECT json_object('id',json_extract(payload,'$.id'),'title',substr(json_extract(payload,'$.title'),1,240),'status',json_extract(payload,'$.status'),'workId',json_extract(payload,'$.workId'),'dependsOn',json_extract(payload,'$.dependsOn'),'updatedAt',json_extract(payload,'$.updatedAt')"+(context?",'priority',json_extract(payload,'$.priority'),'type',json_extract(payload,'$.type'),'revision',json_extract(payload,'$.revision'),'execution',json_extract(payload,'$.execution'),'scopeHash',content_hash(json_array(json_extract(payload,'$.title'),json_extract(payload,'$.description'))),'commentCount',coalesce(json_array_length(payload,'$.comments'),0)":'')+") summary FROM records WHERE path GLOB 'tasks/*.json' AND instr(substr(path,7),'/')=0").all().map(row=>JSON.parse(row.summary)));
}
function checkpointSummary(root,resolve,writer){
 const folder=resolve('checkpoints');if(!fs.existsSync(folder))return null;
 const names=fs.readdirSync(folder).filter(n=>n.endsWith('.json')).map(name=>{
   const stat=fs.lstatSync(path.join(folder,name));
   if(!stat.isFile()||stat.isSymbolicLink())throw Error('Недопустимый файл контрольной точки');
   return {name,time:stat.mtimeMs};
 }).sort((a,b)=>b.time-a.time).slice(0,20).map(f=>'checkpoints/'+f.name);
 for(const relative of names)read(resolve(relative),null,writer,false);
 const rows=using(root,db=>{const statement=db.prepare("SELECT json_object('id',json_extract(payload,'$.id'),'createdAt',json_extract(payload,'$.createdAt'),'reason',json_extract(payload,'$.reason'),'summary',coalesce(json_extract(payload,'$.summary'),''),'nextStep',coalesce(json_extract(payload,'$.nextStep'),'')) summary FROM records WHERE path=?");return names.map(name=>statement.get(name)).filter(Boolean).map(row=>JSON.parse(row.summary));});return rows.find(c=>c.nextStep)||rows[0]||null;
}
function flush(root,writer){if(contexts.get(root)?.exports.size)throw Error('Сначала завершите транзакцию перед резервной копией');return transaction(root,()=>{const rows=contexts.get(root).db.prepare('SELECT path FROM records WHERE pending=1').all();for(const row of rows)exportFile(path.join(root,row.path),null,writer);return rows.length;});}
const integrityChecks=new Map();
function status(root,{verify=true}={}){return using(root,db=>{
 if(verify){integrityChecks.delete(root);integrityChecks.set(root,{integrity:db.prepare('PRAGMA quick_check').get().quick_check,checkedAt:new Date().toISOString()});while(integrityChecks.size>32)integrityChecks.delete(integrityChecks.keys().next().value);}
 return {backend:'sqlite',version:1,...(integrityChecks.get(root)||{integrity:null,checkedAt:null}),records:Number(db.prepare('SELECT count(*) n FROM records').get().n),messages:Number(db.prepare('SELECT count(*) n FROM messages').get().n)};
});}
function completedForReflection(root){
 return using(root,db=>db.prepare("SELECT json_extract(payload,'$.id') id FROM records WHERE path GLOB 'tasks/*.json' AND json_extract(payload,'$.status')='done' AND json_extract(payload,'$.firstCompletedAt') GLOB '????-??-??T*' ORDER BY json_extract(payload,'$.firstCompletedAt'),path").all());
}
module.exports={completedForReflection,settledWorkers,checkpointSummary,taskSummaries,flush,pool,poolStatus,trim,closeRoot,location,read,write,append,getMessage,transaction,chatPage,chatRead,migrate,status,list};

// Portfolio polling needs task names only. Reuse unchanged entries without loading comments.
const titleCache=new WeakMap();
module.exports.taskTitles=root=>using(root,db=>{
 const prior=titleCache.get(db)||new Map(),next=new Map();
 const rows=db.prepare("SELECT path,revision FROM records WHERE path GLOB 'tasks/*.json' AND instr(substr(path,7),'/')=0").all();
 const fetch=db.prepare("SELECT json_extract(payload,'$.id') taskId,json_extract(payload,'$.title') title FROM records WHERE path=?");
 for(const row of rows){
   const old=prior.get(row.path);
   next.set(row.path,old?.revision===row.revision?old:{revision:row.revision,item:fetch.get(row.path)});
 }
 titleCache.set(db,next);
 return Array.from(next.values(),v=>v.item).filter(t=>t?.taskId&&t.title);
});
