const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {Store,atomic}=require('../lib/store.cjs');
test('checkpoint overview does not parse historical task bodies on repeated refresh',t=>{
 const base=path.resolve(__dirname,'../.work'),root=fs.mkdtempSync(path.join(base,'checkpoint-summary-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const store=new Store(root);store.create('Summary');
 for(let i=0;i<20;i++){const file=store.resolve('checkpoints/cp'+i+'.json');atomic(file,{id:'cp'+i,createdAt:new Date(100000+i*1000).toISOString(),summary:'Step '+i,...(i===18?{nextStep:'Continue accepted work'}:{}),tasks:[{description:'large retained history '.repeat(10000)}]});fs.utimesSync(file,new Date(100000+i*1000),new Date(100000+i*1000));}
 assert.equal(store.latestCheckpoint().id,'cp18');const parse=JSON.parse;let maximum=0;t.mock.method(JSON,'parse',function(text,...args){maximum=Math.max(maximum,String(text).length);return parse(text,...args);});
 const summary=store.latestCheckpoint();assert.equal(summary.nextStep,'Continue accepted work');assert.equal(summary.tasks,undefined);assert.ok(maximum<2000,'overview must use SQL projections instead of full checkpoint JSON');
 t.mock.restoreAll();const changed=store.resolve('checkpoints/cp19.json');fs.writeFileSync(changed,JSON.stringify({id:'cp19',summary:'Externally changed',nextStep:'New next step'}));assert.equal(store.latestCheckpoint().summary,'Externally changed');
});

test('chat skips checkpoint and document enumeration without losing requests, tasks or message paging', t=>{
 const root=fs.mkdtempSync(path.resolve(__dirname,'../.work/chat-start-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const s=new Store(root);s.create('Start');
 s.saveTask({title:'Expected task'});
 atomic(s.resolve('.requests/one.json'),{id:'one',status:'pending'});
 atomic(s.resolve('chats/messages.json'),Array.from({length:53},(_,i)=>({id:String(i),role:'user',text:String(i)})));
 atomic(s.resolve('checkpoints/start.json'),{id:'start',summary:'saved',nextStep:'Continue'});
 const full=s.snapshot({chatLimit:40});
 for(const k of ['documents','latestCheckpoint'])t.mock.method(s,k,()=>{throw Error('unnecessary '+k)});
 const chat=s.snapshot({chatLimit:40,chatOnly:true});
 assert.deepEqual(chat,{...full,documents:[],checkpoint:null});
 assert.equal(chat.chatHistory.total,53);assert.equal(chat.requests.length,1);
 assert.equal(s.chatPage({limit:40,beforeId:chat.chatHistory.nextBeforeId}).entries.length,13);
 t.mock.restoreAll();assert.equal(s.snapshot().checkpoint.nextStep,'Continue');
});
