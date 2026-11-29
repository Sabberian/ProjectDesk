const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { Store } = require('../lib/store.cjs');
const { Orchestrator, sessionInfo, sessionKey } = require('../lib/orchestrator.cjs');
const settle = async () => { for(let i=0;i<12;i++)await new Promise(resolve=>setImmediate(resolve)); };

function fixture(t, resources={freeMB:16000,cpu:8}) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'desk-team-')),store=new Store(path.join(root,'project'));
  store.create('Team');
  const active=new Set(),starts=[];
  const team=new Orchestrator({
    store:()=>store,resources:()=>resources,changed:()=>{},
    active:key=>active.has(key),
    start:async(key,text)=>{active.add(key);starts.push({key,text});},
    interrupt:async key=>active.delete(key)
  });
  t.after(()=>{team.close();fs.rmSync(root,{recursive:true,force:true});});
  return {root:store.root,store,team,active,starts};
}

test('independent tasks run concurrently and dependent work waits for verified done',async t=>{
  const f=fixture(t),a=f.store.saveTask({title:'A',execution:{writePaths:['files/a']}}),
    b=f.store.saveTask({title:'B',execution:{writePaths:['files/b']}}),
    c=f.store.saveTask({title:'C',dependsOn:[a.id],execution:{writePaths:['files/c']}});
  f.team.dispatch(f.root,[a.id,b.id,c.id]);await settle();
  assert.equal(f.starts.length,2);
  assert.match(f.team.snapshot(f.root).jobs.find(j=>j.taskId===c.id).reason,/Зависимости/);
  const job=f.team.snapshot(f.root).jobs.find(j=>j.taskId===a.id);
  f.store.saveTask({id:a.id,status:'done'});
  f.active.delete(sessionKey(f.root,job.id));
  f.team.completed(sessionKey(f.root,job.id),'completed');
  await settle();assert.equal(f.starts.length,3);
});

test('path overlap, global heavy resource and available memory block dispatch',async t=>{
  const f=fixture(t);
  const a=f.store.saveTask({title:'A',execution:{writePaths:['files/code'],exclusive:['asset-pipeline']}}),
    b=f.store.saveTask({title:'B',execution:{writePaths:['files/code/child']}}),
    c=f.store.saveTask({title:'C',execution:{writePaths:['files/art'],exclusive:['asset-pipeline']}}),
    d=f.store.saveTask({title:'D',execution:{writePaths:[],memoryMB:20000}});
  f.team.dispatch(f.root,[a.id,b.id,c.id,d.id]);await settle();
  const jobs=f.team.snapshot(f.root).jobs;
  assert.equal(f.starts.length,1);
  assert.match(jobs.find(j=>j.taskId===b.id).reason,/файлы/);
  assert.match(jobs.find(j=>j.taskId===c.id).reason,/asset-pipeline/);
  assert.match(jobs.find(j=>j.taskId===d.id).reason,/памяти/);
});

test('cycles and invalid resources are rejected before replacing an existing task',t=>{
  const f=fixture(t),a=f.store.saveTask({title:'A'}),b=f.store.saveTask({title:'B',dependsOn:[a.id]});
  assert.throws(()=>f.store.saveTask({id:a.id,dependsOn:[b.id]}),/Цикл/);
  assert.deepEqual(f.store.task(a.id).dependsOn,[]);
  assert.throws(()=>f.store.saveTask({title:'Bad',dependsOn:['missing']}),/не найдена/);
  assert.throws(()=>f.store.saveTask({title:'Bad',execution:{writePaths:['../outside']}}),/пути/);
  assert.throws(()=>f.store.saveTask({id:b.id,status:'active'}),/зависимости/);
});

test('busy-worker messages wait for next turn and cannot start a duplicate session',async t=>{
  const f=fixture(t),task=f.store.saveTask({title:'A'});
  f.team.dispatch(f.root,[task.id]);await settle();
  const job=f.team.snapshot(f.root).jobs[0],key=sessionKey(f.root,job.id);
  f.team.reply(f.root,job.id,'Учти пожелание');await settle();
  assert.equal(f.starts.length,1);assert.equal(f.team.job(f.root,job.id).inbox.length,1);
  f.active.delete(key);f.team.completed(key,'completed');await settle();
  assert.equal(f.starts.length,2);assert.match(f.starts[1].text,/Учти пожелание/);
});

test('restart pauses interrupted jobs and leaves queue disabled',async t=>{
  const f=fixture(t),task=f.store.saveTask({title:'A'});
  f.team.dispatch(f.root,[task.id]);await settle();f.team.close();
  const restored=new Orchestrator({store:()=>f.store,changed:()=>{},active:()=>false,start:async()=>assert.fail('unexpected restart')});
  const state=restored.snapshot(f.root);
  assert.equal(state.enabled,false);assert.equal(state.jobs[0].status,'paused');
  await restored.tick();restored.close();
});

test('pausing all workers stops dispatch before freeing resources',async t=>{
  const f=fixture(t),a=f.store.saveTask({title:'A'}),b=f.store.saveTask({title:'B'});
  f.team.dispatch(f.root,[a.id,b.id]);await settle();
  await f.team.pause(f.root);await settle();
  assert.equal(f.starts.length,1);assert.equal(f.active.size,0);
  assert.equal(f.team.snapshot(f.root).enabled,false);
  assert.ok(f.team.snapshot(f.root).jobs.every(j=>j.status==='paused'));
  assert.deepEqual(sessionInfo(sessionKey(f.root,f.team.snapshot(f.root).jobs[0].id)),{root:f.root,workerId:f.team.snapshot(f.root).jobs[0].id});
});

test('completed workers can discuss their results without reopening the task',async t=>{
  const f=fixture(t),task=f.store.saveTask({title:'A'});
  f.team.dispatch(f.root,[task.id]);await settle();
  const job=f.team.snapshot(f.root).jobs[0],key=sessionKey(f.root,job.id);
  f.store.saveTask({id:task.id,status:'done'});f.active.delete(key);f.team.completed(key,'completed');
  await settle();f.team.reply(f.root,job.id,'Объясни результат');await settle();
  assert.equal(f.starts.length,2);
  assert.equal(f.store.task(task.id).status,'done');
  assert.deepEqual(f.team.job(f.root,job.id).plan.writePaths,[]);
  assert.match(f.starts[1].text,/Обсуждение результата/);
});

test('shared executor cap honors project priority and aged waiting projects',async t=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'desk-budget-')),stores=new Map(['low','high'].map(name=>{const s=new Store(path.join(dir,name));s.create(name);return [s.root,s];})),roots=[...stores.keys()],started=[];const team=new Orchestrator({store:root=>stores.get(root),resources:()=>({freeMB:16000,cpu:8}),priority:root=>root===roots[0]?1:4,globalLimit:()=>1,active:()=>false,start:async key=>started.push(key),changed:()=>{}});t.after(()=>{team.close();fs.rmSync(dir,{recursive:true,force:true});});team.pumping=true;for(const root of roots){const task=stores.get(root).saveTask({title:'task',execution:{writePaths:['files/result']}});team.dispatch(root,[task.id]);}team.pumping=false;await team.tick();assert.equal(started.length,1);assert.equal(sessionInfo(started[0]).root,roots[1]);const high=team.state(roots[1]);high.jobs[0].status='done';high.enabled=false;team.state(roots[0]).jobs[0].createdAt=new Date(Date.now()-3600000).toISOString();const newTask=stores.get(roots[1]).saveTask({title:'another',execution:{writePaths:['files/other']}});team.pumping=true;team.dispatch(roots[1],[newTask.id]);team.pumping=false;await team.tick();assert.equal(started.length,2);assert.equal(sessionInfo(started[1]).root,roots[0]);});
