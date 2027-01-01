const {test}=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Store,atomic,json}=require('../lib/store.cjs');const b=require('../lib/backups.cjs');
function fixture(t){const base=fs.mkdtempSync(path.join(os.tmpdir(),'desk-backup-'));t.after(()=>fs.rmSync(base,{recursive:true,force:true}));const s=new Store(path.join(base,'project'));s.create('Game');return {base,s,copies:path.join(base,'copies')};}
test('update checkpoints share unchanged backup bytes but restored projects are independent',t=>{
 const {base,s,copies}=fixture(t);s.writeArtifact('files/large.bin','unchanged');s.writeArtifact('files/edit.txt','old');
 const first=s.createBackup(copies,'before-update',()=>{},{full:true});
 s.writeArtifact('files/edit.txt','new','utf8',s.fingerprint('files/edit.txt'));
 const second=s.createBackup(copies,'before-update',()=>{},{full:true,incremental:true});assert.ok(second.reusedFiles>0);assert.ok(second.reusedBytes>0);
 const a=path.join(first.path,'payload/files/large.bin'),bfile=path.join(second.path,'payload/files/large.bin');assert.ok(fs.statSync(a).nlink>=2);assert.equal(fs.statSync(s.resolve('files/large.bin')).nlink,1);
 assert.equal(fs.readFileSync(path.join(first.path,'payload/files/edit.txt'),'utf8'),'old');assert.equal(fs.readFileSync(path.join(second.path,'payload/files/edit.txt'),'utf8'),'new');
 b.verify(second.path);const restored=b.restore(second.path,path.join(base,'restored'));fs.writeFileSync(path.join(restored.root,'files/large.bin'),'changed restored');assert.equal(fs.readFileSync(a,'utf8'),'unchanged');assert.equal(fs.readFileSync(bfile,'utf8'),'unchanged');
});
test('unchanged projects reuse a fully verified non-automatic checkpoint without another file tree',t=>{
 const {s,copies}=fixture(t);s.writeArtifact('files/file.bin','unchanged');const first=s.createBackup(copies,'before-update',()=>{},{full:true});const second=s.createBackup(copies,'before-update',()=>{},{full:true,incremental:true});assert.equal(second.path,first.path);assert.equal(second.reusedSnapshot,true);assert.equal(b.list(copies).length,1);assert.ok(fs.readdirSync(copies).every(n=>!n.startsWith('.incomplete')));b.verify(second.path);
});
test('automatic checkpoints are not reused as the sole update rollback reference',t=>{
 const {s,copies}=fixture(t);const first=s.createBackup(copies,'automatic',()=>{},{full:true});const second=s.createBackup(copies,'before-update',()=>{},{full:true,incremental:true});assert.notEqual(second.path,first.path);assert.equal(b.list(copies).length,2);
});
test('deleting a file creates a new checkpoint instead of resurrecting it through whole-copy reuse',t=>{
 const {s,copies}=fixture(t);s.writeArtifact('files/deleted.txt','old');const first=s.createBackup(copies,'before-update',()=>{},{full:true});fs.unlinkSync(s.resolve('files/deleted.txt'));const second=s.createBackup(copies,'before-update',()=>{},{full:true,incremental:true});assert.notEqual(second.path,first.path);assert.equal(fs.existsSync(path.join(second.path,'payload/files/deleted.txt')),false);b.verify(second.path);
});
test('corrupt reused payload never publishes a new checkpoint',t=>{
 const {s,copies}=fixture(t);s.writeArtifact('files/file.bin','original');const first=s.createBackup(copies,'before-update',()=>{},{full:true});
 fs.writeFileSync(path.join(first.path,'payload/files/file.bin'),'tampered');
 assert.throws(()=>s.createBackup(copies,'before-update',()=>{},{full:true,incremental:true}),/повреждён/);assert.equal(b.list(copies).length,1);assert.ok(fs.readdirSync(copies).every(n=>!n.startsWith('.incomplete')));
});
test('snapshot verifies and restores all data as an independent project',t=>{const {base,s,copies}=fixture(t);const task=s.saveTask({title:'Character'});s.comment(task.id,'100 variants');s.writeDocument('notes/a.md','original');s.writeArtifact('files/data.bin',Buffer.from([0,255,128]).toString('base64'),'base64');s.writeArtifact('files/save.tmp','legitimate tmp file');fs.mkdirSync(s.resolve('files/empty'));atomic(s.resolve('chats/messages.json'),[{id:'m',role:'user',text:'Hello'}]);atomic(s.resolve('chats/runtime.json'),{threadId:'old-session',status:'working'});
  const snapshot=s.createBackup(copies,'manual');assert.equal(b.verify(snapshot.path).files,snapshot.files);assert.equal(b.list(copies,s.project().id).length,1);const restored=b.restore(snapshot.path,path.join(base,'restored')),r=new Store(restored.root);assert.notEqual(restored.id,s.project().id);assert.equal(r.task(task.id).comments[0].text,'100 variants');assert.equal(r.text('notes/a.md'),'original');assert.deepEqual(fs.readFileSync(r.resolve('files/data.bin')),Buffer.from([0,255,128]));assert.equal(r.text('files/save.tmp'),'legitimate tmp file');assert.equal(fs.existsSync(r.resolve('files/empty')),true);assert.equal(r.snapshot().runtime.threadId,undefined);assert.equal(r.snapshot().chat[0].text,'Hello');assert.equal(s.project().name,'Game');
});
test('corruption blocks restore without touching original or publishing a destination',t=>{const {base,s,copies}=fixture(t);s.writeDocument('notes/a.md','before');const snapshot=s.createBackup(copies);fs.writeFileSync(path.join(snapshot.path,'payload/notes/a.md'),'broken');assert.throws(()=>b.verify(snapshot.path),/повреждён/);assert.throws(()=>b.restore(snapshot.path,path.join(base,'restored')));assert.equal(s.text('notes/a.md'),'before');assert.equal(fs.existsSync(path.join(base,'restored')),false);});
test('manifest cannot traverse paths or collide by Windows case',t=>{const {s,copies}=fixture(t),snap=s.createBackup(copies),manifest=path.join(snap.path,'snapshot.json'),m=json(manifest);m.files.push({...m.files[0],path:'../outside'});atomic(manifest,m);assert.throws(()=>b.verify(snap.path),/путь/);m.files.pop();m.files.push({...m.files[0],path:m.files[0].path.toUpperCase()});atomic(manifest,m);assert.throws(()=>b.verify(snap.path),/манифест/);});
test('copy destinations cannot be nested inside the source',t=>{const {s}=fixture(t);assert.throws(()=>s.createBackup(s.resolve('files/backups')),/вне проекта/);});
test('search index is omitted from backups and rebuilt for the restored project',t=>{const {base,s,copies}=fixture(t);s.writeDocument('notes/search.md','index-evidence');assert.equal(s.search('index-evidence').total,1);assert.ok(fs.existsSync(s.resolve('.cache/search-v1.json')));const snapshot=s.createBackup(copies),manifest=json(path.join(snapshot.path,'snapshot.json'));assert.ok(manifest.files.every(f=>!f.path.startsWith('.cache/')));const restored=b.restore(snapshot.path,path.join(base,'restored')),r=new Store(restored.root);assert.equal(fs.existsSync(r.resolve('.cache/search-v1.json')),false);assert.equal(r.search('index-evidence').total,1);});
test('Windows path casing cannot bypass the nested backup restriction',t=>{if(process.platform!=='win32'){t.skip();return;}const {s}=fixture(t);assert.throws(()=>s.createBackup(s.root.toUpperCase()+'/files/copies'),/вне проекта/);});
test('a source edit during copying aborts instead of publishing a mixed snapshot',t=>{const {s,copies}=fixture(t);s.writeDocument('notes/a.md','old');let edited=false;assert.throws(()=>s.createBackup(copies,'manual',p=>{if(p.phase==='copy'&&!edited){edited=true;fs.writeFileSync(s.resolve('notes/a.md'),'changed externally');}}),/изменился/);assert.equal(b.list(copies).length,0);assert.equal(fs.readdirSync(copies).length,0);});
test('unexpected files are detected',t=>{const {s,copies}=fixture(t),snapshot=s.createBackup(copies);fs.writeFileSync(path.join(snapshot.path,'payload/unlisted.txt'),'extra');assert.throws(()=>b.verify(snapshot.path),/Состав/);});
test('damaged summary metadata cannot break listing other valid backups',t=>{const {s,copies}=fixture(t),good=s.createBackup(copies),bad=s.createBackup(copies);const m=json(path.join(bad.path,'snapshot.json'));delete m.createdAt;atomic(path.join(bad.path,'snapshot.json'),m);assert.throws(()=>b.verify(bad.path),/сведения/);assert.deepEqual(b.list(copies).map(c=>c.path),[good.path]);});
test('worker backup records success, blocks simultaneous app writes and runs daily only once',async t=>{const {base,s,copies}=fixture(t);const {BackupService}=require('../lib/backup-service.cjs');const settings={backupRoot:copies};let saves=0;const service=new BackupService({settings:()=>settings,save:()=>{saves++;},defaultRoot:path.join(base,'default')});t.after(()=>service.close());const promise=service.create(s);assert.throws(()=>service.assertWritable(s.root),/копия/);const snapshot=await promise;assert.equal(b.verify(snapshot.path).files,snapshot.files);assert.doesNotThrow(()=>service.assertWritable(s.root));assert.equal(saves,1);assert.equal(await service.daily(s),null);settings.backupEnabled=false;assert.equal(await service.daily(s),null);});

test('restoring a portable backup detaches original worktrees and pauses their queue',t=>{const {base,s,copies}=fixture(t),workerPath=s.resolve('.history/workspaces/original/w');fs.mkdirSync(workerPath,{recursive:true});fs.writeFileSync(path.join(workerPath,'keep.txt'),'original proposal');atomic(s.resolve('.orchestrator/workspaces.json'),{version:1,goals:[{workId:'work',path:workerPath,repo:workerPath}],proposals:[]});atomic(s.resolve('.orchestrator/state.json'),{version:1,enabled:true,maxAgents:3,jobs:[{id:'worker',status:'running',workspacePath:workerPath,workspaceBase:'base',workspaceWritePaths:['files/code']}]});const snapshot=s.createBackup(copies),restored=b.restore(snapshot.path,path.join(base,'restored')),r=new Store(restored.root),spaces=json(r.resolve('.orchestrator/workspaces.json')),queue=json(r.resolve('.orchestrator/state.json'));assert.deepEqual(spaces.goals,[]);assert.equal(queue.enabled,false);assert.equal(queue.jobs[0].status,'paused');assert.equal(queue.jobs[0].workspacePath,undefined);assert.equal(fs.readFileSync(path.join(workerPath,'keep.txt'),'utf8'),'original proposal');});

test('wait for current backup is bounded, propagates failure and rechecks replacement',async t=>{
 const {base,s,copies}=fixture(t),{BackupService}=require('../lib/backup-service.cjs');
 const settings={},svc=new BackupService({settings:()=>settings,defaultRoot:copies,save(){}});
 const run=svc.create(s);await svc.waitForCopy(s.root);await run;
 assert.equal(svc.jobs.size,0);
 const view={action:'create'};
 svc.jobs.set(s.root,{view,promise:new Promise(()=>{})});
 await assert.rejects(svc.waitForCopy(s.root,5),/не внесены/);
 svc.jobs.set(s.root,{view,promise:Promise.reject(Error('disk error'))});
 await assert.rejects(svc.waitForCopy(s.root),/disk error/);
 svc.jobs.set(s.root,{view,promise:Promise.resolve()});
 const wait=svc.waitForCopy(s.root);svc.jobs.set(s.root,{view,promise:new Promise(()=>{})});
 await assert.rejects(wait,/резервная копия/);
});

test('extended format does not imply workspace inclusion',t=>{
 const {base,s,copies}=fixture(t),limit={bytes:4*1024**3,files:{length:100000},directories:{length:100000}};
 assert.equal(b.snapshotVersion(limit,false),1);
 for(const delta of [{bytes:limit.bytes+1},{files:{length:100001}},{directories:{length:100001}}])assert.equal(b.snapshotVersion({...limit,...delta},false),2);
 fs.mkdirSync(s.resolve('.history/workspaces'),{recursive:true});fs.writeFileSync(s.resolve('.history/workspaces/private'),'not included');
 const first=s.createBackup(copies,'automatic'),second=s.createBackup(copies,'automatic',()=>{},{incremental:true});
 assert.notEqual(first.path,second.path);assert.ok(second.reusedFiles>0);
 const file=path.join(second.path,'snapshot.json');atomic(file,{...json(file),version:2});
 assert.equal(b.verify(second.path).manifest.full,false);
 const restored=b.restore(second.path,path.join(base,'restored'));assert.equal(fs.existsSync(path.join(restored.root,'.history/workspaces/private')),false);
});
test('failed daily operation backs off but manual recovery clears delay',async t=>{
 const {s,copies}=fixture(t),settings={},svc=new (require('../lib/backup-service.cjs').BackupService)({settings:()=>settings,save:()=>{},defaultRoot:copies});
 let tries=0;const real=svc.create.bind(svc);svc.create=()=>{tries++;throw Error('offline')};
 await svc.daily(s);await svc.daily(s);assert.equal(tries,1);assert.equal(svc.state(s).error,'offline');
 await real(s);assert.equal(svc.retryAfter.size,0);assert.equal(svc.state(s).error,null);
});

test('daily reserve includes other due projects and excludes current and fresh copies',()=>{
 const {dailyReserve}=require('../lib/backup-service.cjs'),now=Date.now(),old={bytes:500,completedAt:new Date(now-90000000).toISOString()};
 assert.equal(dailyReserve({projects:['a','b','c'].map(root=>({root})),backupLast:{a:old,b:old,c:{...old,completedAt:new Date(now).toISOString()}}},'a',now),4*1024**3+500);
});
