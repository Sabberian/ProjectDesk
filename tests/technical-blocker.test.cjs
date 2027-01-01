const test=require('node:test'),assert=require('node:assert/strict');
const {ensure}=require('../lib/technical-blocker.cjs');
test('technical waits are scoped, idempotent and do not override permissions',()=>{
 const tasks=[],store={list:()=>tasks,saveTask:d=>{const t={...d,id:String(tasks.length)};tasks.push(t);return t;}};
 const a={id:'a',title:'A'},b={id:'b',title:'B'};
 assert.equal(ensure(store,a,'Жду ответа'),undefined);
 assert.equal(ensure(store,a,'EPERM c7993292 на входе'),'0');
 assert.equal(ensure(store,a,'EPERM c7993292 на входе'),'0');
 assert.equal(ensure(store,b,'EPERM c7993292 повтор'),'1');
 assert.equal(ensure(store,a,'EPERM c7993292 HTTPS'),'2');
 assert.equal(tasks.length,3);
 const first=ensure(store,a,'Проверить Java','java');
 tasks.at(-1).status='done';
 assert.equal(ensure(store,a,'Проверить Java','java'),first);
 assert.notEqual(ensure(store,a,'После смены JDK','java'),first);
 assert.equal(tasks[0].execution.authority,'documentary');
});
test('P2 refuses unrelated projects, arbitrary operations and launches',async()=>{
 const channel=require('../lib/p2-channel.cjs');
 assert.equal(channel.status(__dirname),undefined);
 for(const op of ['verify','prepare','launch','shell'])await assert.rejects(channel.run(__dirname,op),/Unsupported/);
 assert.equal(channel.busy,false);
});

test('simultaneous blocker deliveries share the same durable task',async t=>{
 const path=require('node:path'),fs=require('node:fs'),{Worker}=require('node:worker_threads');
 const {Store}=require('../lib/store.cjs');
 const root=fs.mkdtempSync(path.join(fs.realpathSync.native(require('os').tmpdir()),'pd-block-'));
 const store=new Store(root);store.create('Parallel blocker delivery');
 const worker=()=>new Promise((resolve,reject)=>{
  const w=new Worker(`
    const {workerData:d,parentPort}=require('node:worker_threads');
    const s=new (require(d.store).Store)(d.root);
    parentPort.postMessage(require(d.block).ensure(s,{id:'work',title:'work'},'EPERM Java','p2.java'));
  `,{eval:true,workerData:{root,store:require.resolve('../lib/store.cjs'),block:require.resolve('../lib/technical-blocker.cjs')}});
  w.on('message',resolve);w.on('error',reject);
 });
 const ids=await Promise.all([worker(),worker(),worker()]);
 assert.equal(new Set(ids).size,1);
 assert.equal(store.list('tasks').length,1);
});

for(const terminal of ['cancelled','superseded','done'])test('exact replay and changed condition after '+terminal,()=>{
 const tasks=[],s={list:()=>tasks,saveTask:d=>{const task={...d,id:String(tasks.length)};tasks.push(task);return task;}};
 const w={id:'A',title:'P2'};
 const a=ensure(s,w,'Java A','java');
 tasks[0].status=terminal;
 assert.equal(ensure(s,w,'Java A','java'),a);
 assert.equal(tasks.length,1);
 const b=ensure(s,w,'Java B','java');
 assert.notEqual(a,b);assert.equal(tasks.length,2);
 assert.equal(tasks[0].status,terminal);assert.equal(tasks[1].status,'planned');
});

test('Windows project writes retry a temporary access denial while acquiring the lock',
 {skip:process.platform!=='win32'},t=>{
  const fs=require('node:fs'),path=require('node:path');
  const root=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'pd-lock-retry-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const {Store}=require('../lib/store.cjs');
  const store=new Store(root);
  store.create('Write lock fixture');
  const lock=store.resolve('.history/write.lock');
  const open=fs.openSync;
  let attempts=0;
  t.mock.method(fs,'openSync',function(file,flags,...rest){
    if(file===lock&&flags==='wx'&&++attempts===1)throw Object.assign(Error('Temporary denial'),{code:'EPERM'});
    return open.call(this,file,flags,...rest);
  });
  assert.equal(store.transaction(()=>42),42);
  assert.equal(attempts,2);
  assert.equal(fs.existsSync(lock),false);
});
