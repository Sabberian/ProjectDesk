'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const R=require('../lib/reflection.cjs'),{Monitor}=require('../lib/monitor.cjs'),db=require('../lib/sqlite-store.cjs'),{Store}=require('../lib/store.cjs');
function fixture(t){
 const home=fs.mkdtempSync(path.resolve(__dirname,'../.work/batch-'));
 t.after(()=>{db.closeRoot(path.join(home,'project'));fs.rmSync(home,{recursive:true,force:true});});
 const m=new Monitor(home,'first');m.day();m.data.total=1600000;
 return {m,home,rows:Array.from({length:20},(_,i)=>({id:'job-'+i}))};
}
test('real task records ignore historical closures, comments and reopens',t=>{
 const {home,m}=fixture(t),s=new Store(path.join(home,'project'));s.create('QA');
 const rows=()=>db.completedForReflection(s.root);
 const tasks=Array.from({length:11},(_,i)=>s.saveTask({title:'case-'+i,status:'done'}));
 assert.equal(rows().length,11);
 const task=tasks[0];s.comment(task.id,'no double count');assert.equal(rows().length,11);
 R.observe(m,rows());const p=R.packet(m,rows(),[]),id=R.begin(m,p);
 R.finish(m,p,id,{rule:'none',evidence:[],tokens:100});
 s.saveTask({id:task.id,status:'planned'});R.observe(m,rows());
 s.saveTask({id:task.id,status:'done'});R.observe(m,rows());assert.equal(R.view(m).queued,1);
});
test('9/10/11/20 thresholds, no historical replays and separate projects',t=>{
 const {home,m,rows}=fixture(t);
 R.observe(m,rows.slice(0,9));assert.equal(R.packet(m,rows,[]),null);
 R.observe(m,rows.slice(0,10));assert.equal(R.admit(m,true),'waiting');
 R.observe(m,rows.slice(0,11));const p=R.packet(m,rows,[]),id=R.begin(m,p);
 assert.equal(R.packet(m,rows,[]),null);assert.equal(p.samples.length,10);
 R.finish(m,p,id,{rule:'none',evidence:[],tokens:900});
 const next=new Monitor(home,'first');R.observe(next,rows.slice(0,11));assert.equal(R.view(next).queued,1);
 assert.equal(R.view(new Monitor(home,'second')).queued,0);
 R.observe(next,rows);assert.equal(R.view(next).queued,10);
 assert.ok(R.packet(next,rows,[]).ids.every(x=>!p.ids.includes(x)));
 assert.equal(next.data.spent,900);
});
test('without fresh credit, when stopped or local, do not call a model',t=>{
 const {m,rows}=fixture(t);R.observe(m,rows);
 assert.equal(R.admit(m,false),'paused');m.data.total=0;assert.equal(R.admit(m,true),'budget');
 m.configure('local');assert.equal(R.admit(m,true),'local');assert.throws(()=>R.begin(m,R.packet(m,rows,[])));
});
test('uncertain call is claimed once, never auto-replayed after restart',t=>{
 const {home,m,rows}=fixture(t);R.observe(m,rows);
 const packet=R.packet(m,rows,[]),id=R.begin(m,packet);
 const r=new Monitor(home,'first');R.hold(r);assert.equal(R.admit(r,true),'hold');
 assert.throws(()=>R.finish(r,packet,id,{rule:'none',evidence:[],tokens:3}));
 assert.throws(()=>R.skip(r,'wrong'));R.skip(r,id);assert.equal(R.view(r).queued,10);
});
test('only two supported samples can activate a fixed rule, no raw commands or user content',t=>{
 const {m,rows}=fixture(t);R.observe(m,rows);m.data.history=rows.slice(0,2).map(t=>({task:t.id,issue:'loop',trace:['чтение'],raw:'secret'}));
 const pack=R.packet(m,rows,[{taskId:'job-0',reason:'secret'}]);assert.doesNotMatch(JSON.stringify(pack.samples),/secret|job-0/);
 const id=R.begin(m,pack);
 R.finish(m,pack,id,{rule:'loop',evidence:[1,2],tokens:300});
 assert.match(m.guidance(),/повторяй чтение/);assert.equal(m.data.batch.signals.length,2);
 R.undo(m,id);assert.equal(m.guidance(),'');assert.equal(m.data.batch.signals.length,0);
});
test('reject fabricated findings, repeated evidence and untrusted recommendations',t=>{
 const {m,rows}=fixture(t);R.observe(m,rows);const p=R.packet(m,rows,[]),id=R.begin(m,p);
 assert.throws(()=>R.finish(m,p,id,{rule:'change_access',evidence:[1,2],tokens:1}));
 assert.equal(R.finish(m,p,id,{rule:'loop',evidence:[1,1],tokens:1}).applied,false);
 assert.equal(R.packetValid(p,rows.slice(1)),false);
});

test('analyst transport uses ephemeral restricted session and requires a complete response',async t=>{
 const {home}=fixture(t),{PassThrough}=require('node:stream'),{EventEmitter}=require('node:events');
 let malformed=false;
 const launch=(binary,args,opts)=>{
  assert.ok(args.includes('--ephemeral')&&args.includes('read-only')&&args.includes('--no-subagents'));
  assert.equal(opts.env.OPENAI_API_KEY,undefined);assert.equal(opts.env.CODEX_API_KEY,undefined);
  const c=new EventEmitter();c.stdout=new PassThrough();c.stdin=new PassThrough();
  c.stdin.once('finish',()=>{
   c.stdout.write(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'{"rule":"none","evidence":[]}'}})+'\n');
   if(!malformed)c.stdout.write(JSON.stringify({type:'turn.completed',usage:{input_tokens:22,output_tokens:8}}));
   c.emit('close',0);
  });return c;
 };
 const run=()=>R.run({binary:'fake',home,cwd:path.join(home,'empty'),model:'test',samples:[],launch});
 assert.deepEqual(await run(),{rule:'none',evidence:[],tokens:30});malformed=true;await assert.rejects(run());
});

test('one explicit allowance binds to ten completions and respects pauses',t=>{
 const {m,rows}=fixture(t);m.data.total=0;R.observe(m,rows);
 const key=R.view(m).permit;assert.ok(key);
 R.authorize(m,key);assert.equal(R.admit(m,false),'paused');
 const pack=R.packet(m,rows,[]),id=R.begin(m,pack);
 R.finish(m,pack,id,{rule:'none',evidence:[],tokens:42});
 assert.equal(R.admit(m,true),'budget');assert.throws(()=>R.authorize(m,key));
});

test('only explicit retry of the same held batch restores its original position',t=>{
 const {m,rows}=fixture(t);R.observe(m,rows);const packet=R.packet(m,rows,[]),id=R.begin(m,packet);
 assert.throws(()=>R.requeue(m,id));R.hold(m);assert.throws(()=>R.requeue(m,'other'));
 R.requeue(m,id);assert.deepEqual(R.packet(m,rows,[]).ids,packet.ids);assert.throws(()=>R.requeue(m,id));
 assert.equal(m.data.spent,16384);
});
