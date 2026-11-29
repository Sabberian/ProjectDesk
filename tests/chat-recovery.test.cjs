const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{Store,atomic,json}=require('../lib/store.cjs'),{startup,syncFinals}=require('../lib/chat-recovery.cjs');
test('damaged stream is preserved and does not leave an orphaned turn working',()=>{
 const s=new Store(fs.mkdtempSync(path.join(os.tmpdir(),'desk-recovery-')));s.create('Recovery');
 atomic(s.resolve('chats/runtime.json'),{threadId:'test',status:'working'});
 fs.writeFileSync(s.resolve('chats/stream.json'),Buffer.from([0,0]));
 const result=startup(s,()=>assert.fail('Cannot replay broken stream'));
 assert.deepEqual(fs.readFileSync(result.archived),Buffer.from([0,0]));
 assert.equal(json(s.resolve('chats/runtime.json')).status,'paused');
 assert.deepEqual(json(s.resolve('chats/stream.json')),{});
});
test('same-thread Codex finals import once without importing commands or user prompts',async()=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'desk-sync-')),s=new Store(path.join(base,'project'));s.create('Sync');
 const id='12345678-1234-4abc-8def-123456789abc',f=path.join(base,'sessions','2026','11','07','rollout-'+id+'.jsonl');
 atomic(s.resolve('chats/runtime.json'),{threadId:id,status:'paused'});
 atomic(s.resolve('chats/messages.json'),[{id:'existing',role:'assistant',text:'Before',createdAt:'2026-11-07T03:00:00Z'}]);
 const event=(type,last_agent_message,at,turn_id)=>JSON.stringify({timestamp:'2026-11-07T03:'+at+':00Z',payload:{type,last_agent_message,turn_id}});
 atomic(f,[event('task_complete','Old','00','t0'),event('agent_message','Private','01','t1'),event('task_complete','Done','03','t1'),'{incomplete'].join('\n'));
 assert.equal((await syncFinals(s,base)).added,1);assert.equal((await syncFinals(s,base)).added,0);
 assert.deepEqual(json(s.resolve('chats/messages.json')).map(m=>m.text),['Before','Done']);
 assert.equal(json(s.resolve('chats/runtime.json')).status,'paused');
});
