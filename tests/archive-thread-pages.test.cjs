const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {importThread}=require('../lib/archive-thread-pages.cjs');
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'desk-thread-pages-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return root;}
function client(overrides={}){return {call:async(method,args)=>{if(overrides[method])return overrides[method](args);if(method==='thread/read')return {thread:{id:'thread',updatedAt:10,status:{type:'idle'},turns:[]}};if(method==='thread/turns/list')return {data:[{id:'turn',status:'completed',startedAt:1,items:[],itemsView:'notLoaded'}]};if(method==='thread/items/list')return {data:[{turnId:'turn',item:{id:'answer',type:'agentMessage',text:'full answer'}}]};throw Error('Unexpected request');}};}
test('thread import streams all item pages into backward-compatible raw and message arrays',async t=>{
 const root=fixture(t),calls=[];const c=client({'thread/items/list':args=>{calls.push(args);assert.equal(args.limit,40);return args.cursor?{data:[{turnId:'turn',item:{id:'a',type:'agentMessage',text:'Ответ 😀'},startedAtMs:2000}]}:{data:[{turnId:'turn',item:{id:'tool',type:'mcpToolCall',result:{content:'unabridged tool output'}}}],nextCursor:'next'};}});
 const result=await importThread(c,{id:'thread',updatedAt:10},root);assert.equal(result.messages,1);const raw=JSON.parse(fs.readFileSync(path.join(root,'thread.json')));assert.equal(raw.thread.turns[0].itemsView,'full');assert.equal(raw.thread.turns[0].items[0].result.content,'unabridged tool output');assert.equal(raw.thread.turns[0].items[1].startedAtMs,2000);assert.equal(JSON.parse(fs.readFileSync(path.join(root,'messages.json')))[0].text,'Ответ 😀');assert.equal(calls.length,2);assert.deepEqual(fs.readdirSync(root).sort(),['messages.json','thread.json']);
});
test('network failure, repeated cursor and a changed thread preserve the previous archive',async t=>{
 const root=fixture(t),oldMessages='[{"text":"previous"}]',oldRaw='{"thread":{"id":"previous"}}';fs.writeFileSync(path.join(root,'messages.json'),oldMessages);fs.writeFileSync(path.join(root,'thread.json'),oldRaw);
 let reads=0;const scenarios=[client({'thread/items/list':()=>{throw Error('network interrupted');}}),client({'thread/items/list':()=>({data:[],nextCursor:'loop'})}),client({'thread/read':()=>({thread:{id:'thread',updatedAt:++reads,status:{type:'idle'},turns:[]}})})];
 for(const c of scenarios){await assert.rejects(importThread(c,{id:'thread'},root));assert.equal(fs.readFileSync(path.join(root,'messages.json'),'utf8'),oldMessages);assert.equal(fs.readFileSync(path.join(root,'thread.json'),'utf8'),oldRaw);assert.deepEqual(fs.readdirSync(root).sort(),['messages.json','thread.json']);}
});
test('active conversations are deferred without launching turns or replacing history',async t=>{
 const root=fixture(t),c=client({'thread/read':()=>({thread:{id:'thread',status:{type:'active'},turns:[]}})});await assert.rejects(importThread(c,{id:'thread'},root),/ещё работает/);assert.deepEqual(fs.readdirSync(root),[]);
});
