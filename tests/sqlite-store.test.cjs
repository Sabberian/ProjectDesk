const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');const {Store,atomic,json}=require('../lib/store.cjs'),{DatabaseSync}=require('node:sqlite');
test('legacy files migrate without changing history, transactions roll back and interrupted projections recover',t=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'desk-sql-')),s=new Store(path.join(root,'p'));s.create('DB');t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const file=s.resolve('chats/messages.json');fs.writeFileSync(file,JSON.stringify([{id:'a',role:'user',text:'Привет'}]));const before=fs.readFileSync(file);s.migrateDatabase();assert.deepEqual(fs.readFileSync(file),before);assert.equal(s.chatPage({query:'привет'}).total,1);assert.throws(()=>s.transaction(()=>{s.appendMessage({id:'b',role:'assistant',text:'Do not persist'});assert.equal(s.chatPage().total,2);throw Error('abort');}),/abort/);assert.equal(s.chatPage().total,1);assert.deepEqual(fs.readFileSync(file),before);
 const db=new DatabaseSync(s.resolve('.history/state.sqlite'));db.prepare('UPDATE records SET payload=?,pending=1 WHERE path=?').run(JSON.stringify([{id:'saved',role:'assistant',text:'committed before crash'}]),'chats/messages.json');db.exec('DELETE FROM messages');db.prepare('INSERT INTO messages VALUES(?,?,?,?,?,?)').run('chats/messages.json','saved',0,JSON.stringify({id:'saved',role:'assistant',text:'committed before crash'}),'committed before crash','assistant');db.close();const backup=s.createBackup(path.join(root,'backups'),'manual');assert.ok(fs.readFileSync(path.join(backup.path,'payload/chats/messages.json'),'utf8').includes('committed before crash'));assert.equal(s.chatPage().entries[0].id,'saved');assert.ok(fs.readFileSync(file,'utf8').includes('committed before crash'));assert.equal(s.databaseStatus().integrity,'ok');});
test('SQLite indexes decisions and durable event processing atomically',t=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'desk-events-')),s=new Store(path.join(root,'p'));s.create('DB');t.after(()=>fs.rmSync(root,{recursive:true,force:true}));atomic(s.resolve('.orchestrator/pipeline.json'),{inbox:[{id:'once',kind:'user',text:'work'}],processed:[],decisions:[{id:'question',workId:'goal',status:'open'}]});const db=new DatabaseSync(s.resolve('.history/state.sqlite'));assert.equal(db.prepare('SELECT status FROM events WHERE id=?').get('once').status,'pending');assert.equal(db.prepare('SELECT status FROM decisions WHERE id=?').get('question').status,'open');db.close();});

test('concurrent process commits keep SQLite and JSON projections consistent',async t=>{const {spawn}=require('node:child_process'),{DatabaseSync}=require('node:sqlite'),dir=fs.mkdtempSync(path.join(os.tmpdir(),'desk-wal-')),s=new Store(dir);s.create('WAL');t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));const mod=path.resolve(__dirname,'../lib/store.cjs'),script="const {atomic,json}=require(process.argv[1]),path=require('path');for(let n=0;n<20;n++){atomic(path.join(process.argv[2],'chats/runtime.json'),{worker:process.pid,n});json(path.join(process.argv[2],'chats/runtime.json'));}";await Promise.all([1,2].map(()=>new Promise((resolve,reject)=>{const child=spawn(process.execPath,['-e',script,mod,dir],{stdio:['ignore','ignore','pipe'],windowsHide:true});let errors='';child.stderr.on('data',chunk=>errors+=chunk);child.on('error',reject);child.on('exit',code=>code===0?resolve():reject(Error(errors)));})));const db=new DatabaseSync(path.join(dir,'.history/state.sqlite'));try{const row=db.prepare('SELECT payload,pending FROM records WHERE path=?').get('chats/runtime.json');assert.equal(row.pending,0);assert.deepEqual(JSON.parse(fs.readFileSync(s.resolve('chats/runtime.json'))),JSON.parse(row.payload));}finally{db.close();}});

test('warm startup skips clean projections but imports changed worker streams and never skips unfinished turns',t=>{
 const database=require('../lib/sqlite-store.cjs'),root=fs.mkdtempSync(path.join(os.tmpdir(),'pd-warm-')),s=new Store(path.join(root,'project'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));s.create('Warm');
 const file=(id,name)=>s.resolve('.orchestrator/workers/'+id+'/chats/'+name+'.json');
 for(const id of ['one','two','three']){
  atomic(file(id,'runtime'),{status:id==='two'?'working':'idle'});
  atomic(file(id,'stream'),id==='three'?{part:'unread'}:{});
 }
 s.migrateDatabase();
 const dirty=[];
 assert.ok(database.migrate(s.root,f=>dirty.push(f))>=6);
 assert.deepEqual(dirty,[]);
 assert.deepEqual([...database.settledWorkers(s.root)],['one']);
 fs.writeFileSync(file('one','stream'),JSON.stringify({new:'new fragment'}));
 database.migrate(s.root,f=>{dirty.push(f);json(f);});
 assert.deepEqual(dirty,[file('one','stream')]);
 assert.equal(database.settledWorkers(s.root).size,0);
});
