const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {Store,atomic}=require('../lib/store.cjs');
const database=require('../lib/sqlite-store.cjs');
const {recover,persist}=require('../lib/stream-buffer.cjs');
const {releasable}=require('../lib/resident-agents.cjs');
const {ViewCache}=require('../ui/cache-policy.js');
const {Codex}=require('../lib/codex.cjs');
function fixture(t){const base=path.join(__dirname,'../.work');fs.mkdirSync(base,{recursive:true});const root=fs.mkdtempSync(path.join(base,'memory-'));const s=new Store(path.join(root,'project'));s.create('Memory fixture');t.after(()=>{database.pool(false);fs.rmSync(root,{recursive:true,force:true});});return s;}
test('empty stream recovery performs no history lookup and no rewrite',t=>{
 const s=fixture(t);atomic(s.resolve('chats/stream.json'),{});const before=fs.statSync(s.resolve('chats/stream.json')).mtimeMs;
 s.messageById=()=>assert.fail('Must not read history for an empty stream');
 assert.equal(recover(s),0);assert.equal(fs.statSync(s.resolve('chats/stream.json')).mtimeMs,before);
});
test('stream recovery preserves finals and recovers unfinished messages exactly once',t=>{
 const s=fixture(t);s.appendMessage({id:'final',role:'assistant',text:'final answer'});
 atomic(s.resolve('chats/stream.json'),{final:'stale fragment',partial:'saved output'});
 assert.equal(recover(s),1);assert.equal(recover(s),0);
 assert.equal(s.messageById('final').text,'final answer');assert.equal(s.messageById('partial').partial,true);
 const a={fragments:{new:'delta'},fragmentsDirty:true};assert.equal(persist(a,s),true);assert.equal(persist(a,s),false);
});
test('idle chat expires after its grace period and pending operations keep all roles resident',()=>{
 const agent={client:{pending:new Map()},fragments:{},idleSince:Date.now()};
 assert.equal(releasable(agent,{worker:true}),true);assert.equal(releasable(agent),false);
 agent.idleSince-=21000;assert.equal(releasable(agent),true);assert.equal(releasable({...agent,consent:{} }),false);
 for(const field of ['busy','starting','consent','question'])assert.equal(releasable({...agent,[field]:true},{worker:true}),false);
 assert.equal(releasable({...agent,fragments:{x:'pending'}},{worker:true}),false);
 assert.equal(releasable({...agent,client:{pending:new Map([[1,{}]])}},{worker:true}),false);
 assert.equal(releasable(agent,{worker:true,preparing:true}),false);
});
test('view caches are bounded and retain recently read entries',()=>{
 const c=new ViewCache(2);c.set('a',1).set('b',2);c.get('a');c.set('c',3);
 assert.deepEqual([...c.keys()],['a','c']);for(let i=0;i<10000;i++)c.set(i,{text:'x'.repeat(100)});assert.equal(c.size,2);
});
test('closing a client immediately rejects pending RPC and closes reader',async()=>{
 const c=new Codex();c.write=()=>{};let closed=0;c.reader={close(){closed++;}};
 const pending=c.call('test',{},60000);const rejection=assert.rejects(pending,/закрыто/);c.close();await rejection;
 assert.equal(closed,1);assert.equal(c.pending.size,0);assert.equal(c.reader,null);
});
test('SQLite idle cache eviction preserves persisted records',t=>{
 const s=fixture(t);database.pool(true);s.saveTask({title:'saved'});assert.ok(database.poolStatus().open>0);
 database.trim();assert.equal(database.poolStatus().open,0);assert.equal(s.list('tasks')[0].title,'saved');
});

test('failed initialization closes its owned process and permits a fresh connection',async()=>{
 const {EventEmitter}=require('node:events'),{PassThrough}=require('node:stream');
 const c=new Codex(),children=[];
 c.launch=()=>{const child=new EventEmitter();child.stdout=new PassThrough();child.stderr=new PassThrough();child.stdin=new PassThrough();children.push(child);return child;};
 let attempts=0,closed=0;const close=c.closeTree.bind(c);
 c.closeTree=()=>{closed++;close();};
 c.call=async()=>{if(++attempts===1)throw Error('initialize failed');return {ok:true};};
 await assert.rejects(c.connect(),/initialize failed/);assert.equal(closed,1);assert.equal(c.reader,null);
 await c.connect();const reader=c.reader,ready=c.ready;
 children[0].emit('exit',1);
 assert.equal(c.reader,reader);assert.equal(c.ready,ready);
 c.close();for(const child of children){child.stdout.destroy();child.stderr.destroy();child.stdin.destroy();}
});
