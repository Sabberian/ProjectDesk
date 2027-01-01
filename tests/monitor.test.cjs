'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {Monitor,contract}=require('../lib/monitor.cjs');
function fixture(t){
 const home=fs.mkdtempSync(path.resolve(__dirname,'../.work/control-'));
 t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
 let time=Date.UTC(2026,1,1,3),seq=0;
 const m=new Monitor(home,'project',()=>time);
 const active=new Map([['w',{}]]),job={taskId:'task-1',attemptId:'one'};
 const start=()=>m.event('w',job,'turn/started',{turn:{id:'t'+seq++}});
 const item=patch=>m.event('w',job,'item/completed',{item:{id:'i'+seq++,type:'mcpToolCall',tool:'file_read',status:'completed',arguments:{path:'secret-name'},...patch}});
 const spend=n=>m.event('w',job,'thread/tokenUsage/updated',{threadId:'account',tokenUsage:{total:{totalTokens:n}}});
 const fail=()=>item({error:{message:'unavailable private-secret'}});
 const check=()=>m.check(active);
 start();return {m,home,job,active,start,item,fail,spend,check,advance:min=>time+=min*60000};
}
test('duplicate errors are scoped, private, quiet without usage and charged once',t=>{
 const {m,home,fail,check,spend,advance}=fixture(t);
 fail();check();assert.equal(m.view().recent.length,0);
 fail();check();check();assert.equal(m.view().recent.length,1);assert.equal(m.summary(),null);
 const log=fs.readFileSync(m.file,'utf8');assert.doesNotMatch(log,/secret/);
 spend(999999);spend(999999);assert.equal(m.view().total,0);
 spend(1000000);assert.equal(m.summary(),null);
 spend(1100000);const h=m.summary();assert.match(h.text,/Повтор/);assert.doesNotMatch(h.text,/secret/);
 h.commit();assert.equal(m.summary(),null);
 assert.equal(m.summary(false,'foreign'),null);
 const review=m.summary(false,'task-1');assert.match(review.text,/независимо/);review.commit();
 assert.equal(m.summary(false,'task-1'),null);
 assert.ok(m.view().spent<=m.view().total*0.05);
 const restored=new Monitor(home,'project',m.now);assert.equal(restored.summary(),null);
 advance(1440);assert.equal(m.view().total,0);
});
test('a successful retry cancels a stale unsent warning',t=>{
 const {m,fail,check,item}=fixture(t);
 fail();fail();check();item({result:{content:['ok']}});check();assert.equal(m.view().recent.length,0);
});
test('long command and user wait do not trigger stalled warnings',t=>{
 const {m,active,advance,check,job}=fixture(t);
 active.get('w').waiting=true;advance(15);check();
 active.get('w').waiting=false;m.event('w',job,'item/started',{item:{type:'commandExecution'}});
 advance(45);check();assert.equal(m.view().recent.length,0);
});
test('same file, repeated checkpoint, and a silent agent are not progress',t=>{
 const {m,item,check,advance}=fixture(t);
 for(let i=0;i<5;i++)item({result:{content:['unchanged']}});
 check();assert.equal(m.data.history[0].issue,'loop');assert.equal(m.data.history[0].results,1);
 item({arguments:{path:'second'}});advance(6);check();assert.equal(m.data.history.at(-1).issue,'silent');
});
test('periodic summary only for activity, local mode never sends, deltas and cooldown',t=>{
 const {m,item,spend,check,advance}=fixture(t);spend(0);spend(100000);
 advance(31);item({});check();m.configure('local');assert.equal(m.summary(),null);
 m.configure('balanced');m.summary().commit();assert.equal(m.summary(),null);
 advance(31);item({arguments:{path:'next'}});check();assert.match(m.summary().text,/,1,0,1/);
 assert.throws(()=>m.configure('unlimited'));
});
test('wrong task is flagged, only distinct helpful incidents teach a fixed rule',t=>{
 const {m,job,start,item,check}=fixture(t);
 const {collect,guidance}=require('../lib/incident-feedback.cjs');
 for(const attempt of ['a','b']){
  job.attemptId=attempt;start();item({tool:'task_save',arguments:{id:'other'}});check();
  const h=m.data.history.at(-1);assert.equal(h.issue,'scope');m.feedback(h.id,'useful');assert.throws(()=>m.feedback(h.id,'useful'));
 }
 assert.equal(collect([],m.data.history).get('monitor-scope-worker').size,2);
 assert.match(guidance('worker',{format:1,approved:['monitor']}),/отказа/);
 assert.match(m.guidance(),/идентификатор/);
 m.feedback(m.data.history[0].id,'falseAlarms');assert.equal(m.guidance(),'');
 assert.match(contract(job),/чужие/);
});
test('repeated supervisor reports are only sent to coordinator',t=>{
 const {m,check,spend}=fixture(t);
 for(let i=0;i<3;i++){
  m.event('s',null,'turn/started',{turn:{id:String(i)}});
  m.event('s',null,'item/completed',{item:{type:'agentMessage',text:'checkpoint'}});
  m.event('s',null,'turn/completed',{});check();
 }
 spend(0);spend(100000);assert.equal(m.summary(),null);
 assert.match(m.summary(true,null,'project').text,/Повтор отчёта/);
});

test('false success records evidence categories but no report content',t=>{
 const {m,job,fail,check,spend}=fixture(t);spend(0);spend(100000);fail();
 m.event('w',job,'item/completed',{item:{type:'agentMessage',text:'Готово. secret-claim'}});
 check();const packet=m.summary();assert.match(packet.text,/Заявлен успех/);assert.match(packet.text,/чтение−/);assert.doesNotMatch(packet.text,/secret/);
 packet.commit();assert.throws(()=>packet.commit());
});
test('with identical events local mode adds no text, budgeted mode stops at five percent',t=>{
 const {m,fail,check,spend,job,start}=fixture(t);
 spend(0);spend(50000);
 for(let i=0;i<8;i++){job.attemptId='try'+i;start();fail();fail();check();
  m.configure('local');assert.equal(m.summary(),null);
  m.configure('balanced');m.summary()?.commit();
 }
 assert.ok(m.view().spent>0&&m.view().spent<=2500);assert.equal(m.summary(),null);
});

test('only independent projects promote the same issue, local rule can be rolled back',t=>{
 const {home}=fixture(t),p=require('../lib/local-learning.cjs').profile(home,home,'host');
 p.init();
 const first={issue:'repeat',task:'t',project:'one',vote:'useful',attemptKey:'a',fingerprint:'r'};
 const second={...first,attemptKey:'b'};
 p.learn([],null,[first,second]);assert.equal(p.prompt('worker'),'');
 p.learn([],null,[first,{...second,project:'two',issue:'scope'}]);assert.equal(p.prompt('worker'),'');
 p.learn([],null,[first,{...second,project:'two'}]);assert.match(p.prompt('worker'),/отказа/);
 p.rollback();assert.equal(p.prompt('worker'),'');
});
test('matched cost trials never treat missing measurements or quality regression as savings',()=>{
 const {compare}=require('../scripts/monitor-comparison.cjs');
 const baseline={model:'test',inputHash:'a'.repeat(64),ms:500,accepted:true,defects:0,tokens:10000};
 const measure=patch=>compare([{scenario:'replay',baseline,trial:{...baseline,tokens:8200,...patch}}]);
 assert.equal(measure().savedPercent,18);assert.equal(measure().targetMet,true);
 for(const c of [{accepted:false},{defects:1},{tokens:11000}])assert.equal(measure(c).targetMet,false);
 for(const c of [{model:'another'},{inputHash:'b'.repeat(64)},{tokens:null}])assert.throws(()=>measure(c));
});

const audit=require('../lib/live-audit.cjs');
test('one live check is charged on the observed budget and signalled to the responsible supervisor once',t=>{
 const {m,fail,check,spend}=fixture(t);fail();fail();check();
 assert.equal(audit.pick(m),null);spend(1);spend(1000001);
 const p=audit.pick(m);assert.equal(p.sample.issue,'repeat');
 assert.doesNotMatch(JSON.stringify(p.sample),/secret|task-1/);
 audit.begin(m,p);assert.equal(audit.pick(m),null);
 audit.finish(m,p,{action:'redistribute',tokens:11111},true);
 assert.equal(m.data.spent,11111);assert.equal(audit.defer(m),'task-1');
 const s=m.summary();assert.match(s.text,/Независимая сверка/);s.commit();assert.equal(m.summary(),null);
 m.configure('local');assert.equal(audit.defer(m),null);
});
test('fresh results, explicit wait, interruption or model overrun cannot create a stale recommendation',t=>{
 for(const kind of ['interruption','overrun','wait','result']){
  const {m,fail,check,spend,active}=fixture(t);spend(0);spend(1000000);fail();fail();check();
  active.set('w',{waiting:true});check();assert.equal(audit.pick(m),null);
  active.set('w',{});check();const p=audit.pick(m);audit.begin(m,p);
  if(kind==='interruption')audit.interrupt(m);
  else{
   if(kind==='result')p.r.results++;
   audit.finish(m,p,{action:'redistribute',tokens:kind==='overrun'?55000:101},kind!=='wait');
  }
  assert.equal(audit.defer(m),null);assert.equal(audit.pick(m),null);
 }
});
test('long tasks must actually change before another paid inspection',t=>{
 const {m,spend,item,advance}=fixture(t);spend(0);spend(2000000);item({});advance(31);
 const p=audit.pick(m);assert.equal(p.sample.issue,'periodic');audit.begin(m,p);audit.finish(m,p,{action:'none',tokens:12000},true);
 advance(60);assert.equal(audit.pick(m),null);
 item({});assert.ok(audit.pick(m));
});
