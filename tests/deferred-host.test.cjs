const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawnSync}=require('node:child_process');
const {Store}=require('../lib/store.cjs');
const {host}=require('../lib/deferred-host.cjs');
function setup(t){
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'pd-deferred-'));
 t.after(()=>fs.rmSync(base,{recursive:true,force:true,maxRetries:3}));
 const s=new Store(path.join(base,'project'));s.create('Deferred');s.migrateDatabase();
 const task=s.saveTask({title:'review'}),identity={actor:'supervisor',principal:'supervisor',grant:s.project().id};
 return {s,home:path.join(base,'home'),task,args:[identity,task.id,'report','receipt',task.revision]};
}
test('real backup gate and fresh process after crash between project commit and journal acknowledgement',async t=>{
 const {s,home,task,args}=setup(t);
 const {BackupService}=require('../lib/backup-service.cjs');
 const settings={},b=new BackupService({settings:()=>settings,save:()=>{},defaultRoot:path.join(home,'backups')});
 const backup=b.create(s,'manual');
 const queue=host(home,s,{allowed:()=>true,blocked:()=>{try{b.assertWritable(s.root);return false;}catch{return true;}}});
 assert.equal((await queue.submit(...args)).queued,true);
 assert.equal(s.task(task.id).comments.length,0);
 assert.equal(queue.rows().length,1);
 await backup;
 assert.equal(b.jobs.size,0);
 const code="const {host}=require('./lib/deferred-host.cjs'),{Store}=require('./lib/store.cjs');host(process.argv[1],new Store(process.argv[2]),{allowed:()=>true,blocked:()=>false,afterCommit:()=>process.exit(72)}).recover().catch(()=>process.exit(1))";
 const crash=spawnSync(process.execPath,['-e',code,home,s.root],{windowsHide:true,timeout:15000});
 assert.equal(crash.status,72,String(crash.stderr));
 assert.equal(queue.rows()[0].status,'uncertain');
 const restart=spawnSync(process.execPath,['-e',code.replace('process.exit(72)','process.exit(73)'),home,s.root],{windowsHide:true,timeout:15000});
 assert.equal(restart.status,0,String(restart.stderr));
 assert.equal(queue.rows().length,0);
 assert.equal(s.task(task.id).comments.length,1);
 assert.equal((await queue.submit(...args)).status,'delivered');
 assert.equal(s.task(task.id).comments.length,1);
});
test('recovery after revocation or unrelated edit preserves original and never overwrites',async t=>{
 const {s,home,task,args}=setup(t);
 let blocked=true,allowed=true;
 const queue=host(home,s,{allowed:()=>allowed,blocked:()=>blocked});
 await queue.submit(...args);blocked=false;allowed=false;
 assert.equal((await queue.recover())[0].status,'denied');
 assert.equal(s.task(task.id).comments.length,0);
 s.comment(task.id,'owner');allowed=true;
 assert.equal((await queue.recover())[0].status,'conflict');
 assert.equal(queue.rows()[0].intent.text,'report');
 assert.deepEqual(s.task(task.id).comments.map(c=>c.text),['owner']);
});
test('concurrent deliveries share durable acknowledgement and reject key collisions',async t=>{
 const {s,home,task,args}=setup(t);
 const q=()=>host(home,s,{allowed:()=>true,blocked:()=>false});
 await Promise.all([q().submit(...args),q().submit(...args)]);
 assert.equal(s.task(task.id).comments.length,1);
 args[2]='different';
 await assert.rejects(q().submit(...args),/key-conflict/);
});
test('two independent recovery processes deliver the queued owner comment once under the original author',async t=>{
 const {home,s,task,args}=setup(t);
 args[0]={actor:'owner',principal:'owner',grant:s.project().id};
 const q=host(home,s,{allowed:()=>true,blocked:()=>true});
 assert.equal((await q.submit(...args)).queued,true);
 const code="const {host}=require('./lib/deferred-host.cjs'),{Store}=require('./lib/store.cjs');const s=new Store(process.argv[2]);process.send('ready');process.once('message',async()=>{await host(process.argv[1],s,{allowed:i=>i.actor==='owner'&&i.grant===s.project().id,blocked:()=>false}).recover();process.disconnect()})";
 const children=[1,2].map(()=>require('node:child_process').spawn(process.execPath,['-e',code,home,s.root],{windowsHide:true,stdio:['ignore','ignore','inherit','ipc'],timeout:15000}));
 const wait=children.map(c=>new Promise((resolve,reject)=>{c.on('error',reject);c.on('exit',resolve)}));
 await Promise.all(children.map((c,i)=>Promise.race([require('events').once(c,'message'),wait[i].then(()=>{throw Error('early exit')})])));
 children.forEach(c=>c.send('start'));
 assert.deepEqual(await Promise.all(wait),[0,0]);
 assert.equal(q.rows().length,0);
 assert.deepEqual(s.task(task.id).comments.map(c=>[c.author,c.text]),[['user','report']]);
});
