const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { Store } = require('../lib/store.cjs');
const { Orchestrator, sessionInfo, sessionKey } = require('../lib/orchestrator.cjs');
const settle = async () => { for(let i=0;i<12;i++)await new Promise(resolve=>setImmediate(resolve)); };

test('addressed reply resumes only its worker while the rest of the queue stays disabled',async t=>{
 const f=fixture(t),a=f.store.saveTask({title:'Addressed'}),b=f.store.saveTask({title:'Unrelated'});
 f.team.dispatch(f.root,[a.id,b.id]);await settle();await f.team.pause(f.root);
 const [first,other]=f.team.state(f.root).jobs;other.status='queued';f.team.save(f.root);
 const before=f.starts.length;f.team.reply(f.root,first.id,'Continue this task only');await settle();
 assert.equal(f.starts.length,before+1);assert.equal(sessionInfo(f.starts.at(-1).key).workerId,first.id);
 assert.equal(f.team.state(f.root).enabled,false);assert.equal(other.status,'queued');
});

test('audited one GiB reserve is enforced at the exact scheduling boundary',async t=>{
 const resources={freeMB:1535,cpu:8},f=fixture(t,resources),a=f.store.saveTask({title:'Boundary',execution:{memoryMB:512}});
 f.team.dispatch(f.root,[a.id]);await settle();assert.equal(f.starts.length,0);
 resources.freeMB=1536;await f.team.tick();assert.equal(f.starts.length,1);
});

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
  await settle();const reply=()=>f.team.reply(f.root,job.id,'Объясни результат','finished-discussion');
  assert.equal(reply().discussionOnly,true);await settle();
  assert.deepEqual(reply(),{queued:true,reused:true,discussionOnly:true});
  assert.equal(f.starts.length,2);
  assert.equal(f.store.task(task.id).status,'done');
  assert.deepEqual(f.team.job(f.root,job.id).plan.writePaths,[]);
  assert.match(f.starts[1].text,/Обсуждение результата.*writePaths.*новое назначение/);
});

test('shared executor cap honors project priority and aged waiting projects',async t=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'desk-budget-')),stores=new Map(['low','high'].map(name=>{const s=new Store(path.join(dir,name));s.create(name);return [s.root,s];})),roots=[...stores.keys()],started=[];const team=new Orchestrator({store:root=>stores.get(root),resources:()=>({freeMB:16000,cpu:8}),priority:root=>root===roots[0]?1:4,globalLimit:()=>1,active:()=>false,start:async key=>started.push(key),changed:()=>{}});t.after(()=>{team.close();fs.rmSync(dir,{recursive:true,force:true});});team.pumping=true;for(const root of roots){const task=stores.get(root).saveTask({title:'task',execution:{writePaths:['files/result']}});team.dispatch(root,[task.id]);}team.pumping=false;await team.tick();assert.equal(started.length,1);assert.equal(sessionInfo(started[0]).root,roots[1]);const high=team.state(roots[1]);high.jobs[0].status='done';team.state(roots[0]).jobs[0].createdAt=new Date(Date.now()-3600000).toISOString();const newTask=stores.get(roots[1]).saveTask({title:'another',execution:{writePaths:['files/other']}});team.pumping=true;team.dispatch(roots[1],[newTask.id]);assert.equal(high.enabled,true);team.pumping=false;await team.tick();assert.equal(started.length,2);assert.equal(sessionInfo(started[1]).root,roots[0]);});


test('terminal cancellation persists intent before stopping, is addressed and idempotent',async t=>{
 const f=fixture(t),a=f.store.saveTask({title:'Cancel',execution:{writePaths:['files/a']}}),b=f.store.saveTask({title:'Keep',execution:{writePaths:['files/b']}});
 f.team.dispatch(f.root,[a.id,b.id]);await settle();const [job,other]=f.team.state(f.root).jobs,key=sessionKey(f.root,job.id);let stops=0;
 const request={requestId:require('node:crypto').randomUUID(),reason:'Obsolete revision'};
 f.team.cancellation={capture:async()=>({processes:[{pid:123,createdAt:'identity'}]}),stop:async selected=>{
   assert.equal(selected,key);const saved=JSON.parse(fs.readFileSync(f.store.resolve('.orchestrator/state.json'))).jobs[0];assert.equal(saved.status,'cancelling');assert.ok(saved.cancellation.stopIssuedAt);stops++;f.active.delete(key);
 },verify:async()=>({terminal:true})};
 const result=await f.team.cancel(f.root,job.id,request);assert.equal(result.status,'confirmed');assert.equal(job.status,'cancelled');assert.equal(other.status,'running');assert.equal(f.team.state(f.root).enabled,true);assert.equal(f.store.task(a.id).status,'active');
 await f.team.cancel(f.root,job.id,request);assert.equal(stops,1);assert.throws(()=>f.team.reply(f.root,job.id,'retry'),/отмен/);assert.throws(()=>f.team.cancel(f.root,job.id,{...request,reason:'different'}),/исходный/);
});

test('unknown cancellation survives restart without replay and retains locks until reconciliation',async t=>{
 const f=fixture(t),task=f.store.saveTask({title:'Cancel'});f.team.dispatch(f.root,[task.id]);await settle();const job=f.team.state(f.root).jobs[0];let stops=0;
 f.team.cancellation={capture:async()=>({processes:[]}),stop:async()=>{stops++;throw Error('response lost');},verify:async()=>({terminal:false})};
 const request={requestId:require('node:crypto').randomUUID(),reason:'Obsolete'};await f.team.cancel(f.root,job.id,request);assert.equal(job.status,'cancelling');assert.equal(f.team.running().length,1);await f.team.pause(f.root);assert.equal(job.status,'cancelling');
 const restored=new Orchestrator({store:()=>f.store,changed:()=>{},active:()=>false,cancellation:{capture:async()=>assert.fail('must retain ownership'),stop:async()=>assert.fail('must not replay'),verify:async()=>({terminal:true})}});
 t.after(()=>restored.close());assert.equal(restored.state(f.root).enabled,false);await restored.cancel(f.root,job.id,request);assert.equal(restored.job(f.root,job.id).status,'cancelled');assert.equal(stops,1);assert.equal(restored.running().length,0);
});

test('concurrent cancellation captures once, blocks messages and never turns failed proof into terminal',async t=>{
 const f=fixture(t),task=f.store.saveTask({title:'Cancel'});f.team.dispatch(f.root,[task.id]);await settle();const job=f.team.state(f.root).jobs[0];let release,captures=0;
 f.team.cancellation={capture:()=>{captures++;return new Promise(r=>release=r);},stop:async()=>{},verify:async()=>({terminal:false})};
 const request={requestId:require('node:crypto').randomUUID(),reason:'Obsolete'},first=f.team.cancel(f.root,job.id,request),second=f.team.cancel(f.root,job.id,request);
 assert.equal(first,second);assert.throws(()=>f.team.reply(f.root,job.id,'resume'),/отмен/);assert.throws(()=>f.team.dispatch(f.root,[task.id]),/Отмена/);release({processes:[]});await first;assert.equal(captures,1);assert.equal(job.status,'cancelling');
});


test('stable message IDs survive restart and reject changed text without duplicating an inbox item',async t=>{
 const f=fixture(t),task=f.store.saveTask({title:'Addressed once'});f.team.dispatch(f.root,[task.id]);await settle();const job=f.team.state(f.root).jobs[0];
 f.team.reply(f.root,job.id,'One instruction','stable-message');assert.equal(job.inbox.length,1);assert.equal(f.team.reply(f.root,job.id,'One instruction','stable-message').reused,true);assert.equal(job.inbox.length,1);assert.throws(()=>f.team.reply(f.root,job.id,'Changed instruction','stable-message'),/другим текстом/);
 const restored=new Orchestrator({store:()=>f.store,changed:()=>{},active:()=>false});t.after(()=>restored.close());assert.equal(restored.reply(f.root,job.id,'One instruction','stable-message').reused,true);assert.equal(restored.job(f.root,job.id).inbox.length,1);assert.equal(restored.state(f.root).enabled,false);
});

test('dispatch receipt excludes history and reuses a pending assignment',t=>{
 const f=fixture(t,{freeMB:100,cpu:1}),task=f.store.saveTask({title:'Dispatch'});
 const state=f.team.state(f.root);
 for(let i=0;i<100;i++)state.jobs.push({id:require('node:crypto').randomUUID(),status:'done',taskId:require('node:crypto').randomUUID(),assignment:'private'.repeat(4000)});
 const first=f.team.dispatch(f.root,[task.id,task.id],{},true),again=f.team.dispatch(f.root,[task.id],{},true);
 assert.equal(first.jobs.length,1);assert.equal(first.jobs[0].taskId,task.id);
 assert.equal(first.jobs[0].reused,false);assert.equal(again.jobs[0].reused,true);
 assert.equal(first.jobs[0].workerId,again.jobs[0].workerId);
 assert.ok(Buffer.byteLength(JSON.stringify(again))<512);assert.equal(state.jobs.length,101);
});
test('manual hold survives completion, review launch and repeated dispatch until explicit resume', async t => {
  const { Reviews } = require('../lib/reviews.cjs');
  const { randomUUID } = require('node:crypto');
  const f = fixture(t), { team, root, store, starts } = f;
  const record=path.join(root,'child-starts.txt'),start=team.start;
  team.start=async(key,text)=>{
    const result=require('node:child_process').spawnSync(process.execPath,['-e',
      "require('node:fs').appendFileSync(process.argv[1],process.argv[2]+'\\n')",record,key],
      {windowsHide:true,timeout:10000});
    assert.equal(result.status,0);
    return start(key,text);
  };
  const first = store.saveTask({ title: 'Current' });
  team.dispatch(root, [first.id]);
  await settle();
  assert.equal(starts.length, 1);
  const hold = team.configure(root, { enabled: false }).startHold;
  assert.ok(f.active.delete(starts[0].key));
  team.completed(starts[0].key, 'completed');
  await settle();

  // Exercise Reviews.launch and its real dispatch metadata with a fixed review plan.
  const workId = randomUUID(), state = { runs: [], findings: [] };
  const reviews = new Reviews({
    store: () => store, jobs: r => team.state(r).jobs,
    dispatch: (...args) => team.dispatch(...args),
    reconcile() {}, save() {}, state: () => state, snapshot: () => state,
    work: () => ({ title: 'Review fixture', kind: 'document' }),
    plan: () => ({ paths: ['files/input.md'], roles: [{ role: 'code', selected: true }],
      criteria: 'Check input', expertise: 'code' }),
    fingerprint: () => 'fixed'
  });
  fs.writeFileSync(store.resolve('files/input.md'), 'input');
  team.supervise = async () => {
    team.supervise = null;
    reviews.launch(root, workId);
  };
  await team.tick();
  const review = state.runs[0];
  const ordinary = store.saveTask({ title: 'Next', execution: { writePaths: ['files/next'] } });
  team.dispatch(root, [ordinary.id, review.taskId]);
  team.configure(root, { maxAgents: 1 });
  await settle();
  const snapshot = team.snapshot(root);
  assert.equal(snapshot.enabled, false);
  assert.ok(hold);
  assert.equal(snapshot.startHold, hold);
  assert.equal(snapshot.jobs.filter(j => j.status === 'queued').length, 2);
  assert.equal(team.job(root, review.workerId).reviewId, review.id);
  assert.deepEqual(fs.readFileSync(record,'utf8').trim().split('\n'),[starts[0].key]);
  assert.equal(starts.length, 1);
  team.configure(root, { enabled: true });
  await settle();
  assert.equal(starts.length, 2);
  const key = starts[1].key;
  assert.deepEqual(fs.readFileSync(record,'utf8').trim().split('\n'),[starts[0].key,key]);
  f.active.delete(key);
  team.completed(key, 'completed');
  await settle();
  team.configure(root, { enabled: true });
  await settle();
  assert.equal(starts.length, 3);
  assert.equal(new Set(starts.map(s => s.key)).size, 3);
  assert.ok(starts.some(s => s.key === sessionKey(root, review.workerId)));
});

test('project hold survives restart, memory recovery and addressed delivery without affecting peers', async t => {
  const resources = { freeMB: 1007, cpu: 8 };
  const f = fixture(t, resources), peer = fixture(t), { root, store } = f;
  const hold = f.team.configure(root, { enabled: false }).startHold;
  const task = store.saveTask({ title: 'Held' });
  const [job] = f.team.dispatch(root, [task.id]).jobs;
  f.team.close();
  const starts = [];
  const team = new Orchestrator({
    store: r => r === root ? store : peer.store, resources: () => resources,
    active: () => false, changed() {}, start: async key => starts.push(key)
  });
  t.after(() => team.close());
  assert.equal(team.snapshot(root).startHold, hold);
  team.reply(root, job.id, 'Follow up', 'event');
  assert.equal(team.reply(root, job.id, 'Follow up', 'event').reused, true);
  resources.freeMB = 16000;
  team.dispatch(root, [task.id]);
  team.dispatch(peer.root, [peer.store.saveTask({ title: 'Peer' }).id]);
  await settle();
  assert.deepEqual(starts.map(k => sessionInfo(k).root), [peer.root]);
  assert.equal(team.snapshot(root).jobs[0].reason, hold);
  team.configure(root, { enabled: true });
  await settle();
  await team.tick();
  assert.deepEqual(starts.map(k => sessionInfo(k).root), [peer.root, root]);
});

test('legacy queue loads disabled without turning routine saves into a stop', async t => {
  const { team, store, root, starts } = fixture(t);
  require('../lib/store.cjs').atomic(store.resolve('.orchestrator/state.json'),
    { version: 1, enabled: true, jobs: [], maxAgents: 3 });
  team.blocked = () => 'Выполняется обслуживание проекта';
  assert.equal(team.snapshot(root).enabled, false);
  team.save(root);
  team.forget(root);
  assert.equal(team.snapshot(root).startHold, null);
  team.blocked = () => null;
  team.dispatch(root, [store.saveTask({ title: 'Ready' }).id]);
  await settle();
  assert.equal(starts.length, 1);
});

// Exercise the engine callbacks without booting Electron or opening a profile.
function quotaFixture(team, root, maintenance, limitEnabled = true, low = true) {
  const source = fs.readFileSync(path.join(__dirname, '../engine.cjs'), 'utf8');
  const enforce = source.match(/^async function enforceLimits\(\).*$/m)[0];
  const blocked = source.match(/^\s*blocked:(root=>updateWindow.*),$/m)[1];
  const events = [];
  const busy = new Set(maintenance ? [root] : []);
  const context = {
    orchestration: team, settings: { limitEnabled, projects: [] },
    lowQuota: () => low, updateWindow:{current:null}, updateFrozen: false, backups: { jobs: new Map() },
    maintenance: { busy }, codebases: null,
    pipeline: { suspend: project => events.push(['suspend', project]) },
    agents: new Map([[root, { busy: true }], ['idle', { busy: false }]]),
    stop: (project, reason) => events.push(['stop', project, reason])
  };
  const callbacks = require('node:vm').runInNewContext(
    enforce + '\n({ enforceLimits, blocked: ' + blocked + ' })', context);
  team.blocked = callbacks.blocked;
  return { window:context.updateWindow, enforce: callbacks.enforceLimits, events, recover() { low = false; busy.clear(); } };
}

function checkHold(team, store, root, expected) {
  const saved = JSON.parse(fs.readFileSync(store.resolve('.orchestrator/state.json'), 'utf8'));
  assert.equal(saved.enabled, false);
  assert.equal(saved.startHold, expected);
  const state = team.snapshot(root);
  assert.equal(state.enabled, false);
  assert.equal(state.startHold, expected);
  assert.equal(state.jobs[0].reason, expected);
}

for (const maintenance of [false, true]) {
  for (const initiallyEnabled of [false, true]) {
    test(`quota hold (maintenance=${maintenance}, enabled=${initiallyEnabled})`, async t => {
      const { team, store, root, starts } = fixture(t);
      const task = store.saveTask({ title: 'Quota' });
      const quota = quotaFixture(team, root, maintenance);
      const expected = 'Достигнут ограничитель квоты';
      assert.equal(team.blocked(root), maintenance ? 'Выполняется обслуживание проекта' : expected);
      team.dispatch(root, [task.id]);
      if (!initiallyEnabled) team.forget(root);
      assert.equal(team.state(root).enabled, initiallyEnabled);
      assert.equal(team.state(root).startHold, null);
      await quota.enforce();
      assert.deepEqual(quota.events, [['suspend', root], ['stop', root, 'quota']]);
      checkHold(team, store, root, expected);
      await quota.enforce();
      team.forget(root);
      checkHold(team, store, root, expected);
      quota.recover();
      team.forget(root);
      team.dispatch(root, [task.id]);
      await settle();
      checkHold(team, store, root, expected);
      assert.equal(starts.length, 0);
      team.configure(root, { enabled: true });
      await settle();
      await team.tick();
      assert.equal(starts.length, 1);
      assert.equal(team.snapshot(root).startHold, null);
    });
  }
}

test('disabled limiter and healthy quota leave the queue running', async t => {
  const { team, root } = fixture(t);
  team.configure(root, { enabled: true });
  for (const [enabled, low] of [[false, true], [true, false]]) {
    const quota = quotaFixture(team, root, false, enabled, low);
    await quota.enforce();
    assert.deepEqual(quota.events, []);
    assert.equal(team.snapshot(root).enabled, true);
    assert.equal(team.snapshot(root).startHold, null);
  }
});

test('quota during maintenance preserves a manual hold after reload', async t => {
  const { team, store, root, starts } = fixture(t);
  team.configure(root, { enabled: false });
  team.dispatch(root, [store.saveTask({ title: 'Manual' }).id]);
  const quota = quotaFixture(team, root, true);
  await quota.enforce();
  quota.recover();
  team.forget(root);
  checkHold(team, store, root, 'Запуск исполнителей приостановлен вручную.');
  assert.equal(starts.length, 0);
});

test('direct disable preserves an existing manual hold and worker pause cannot clear it', async t => {
  const { team, root, starts, store } = fixture(t);
  const hold = team.configure(root, { enabled: false }).startHold;
  team.state(root).enabled = false;
  team.save(root);
  await team.pause(root);
  team.dispatch(root, [store.saveTask({ title: 'Still held' }).id]);
  await settle();
  assert.ok(hold);
  assert.equal(team.snapshot(root).startHold, hold);
  assert.equal(starts.length, 0);
});

test('a hold during starting notification prevents process creation', async t => {
  const { team, root, store, starts } = fixture(t);
  team.changed = () => {
    if (team.state(root).jobs.some(j => j.status === 'starting')) {
      team.changed = () => {};
      team.configure(root, { enabled: false });
    }
  };
  const state = team.state(root);
  const task = store.saveTask({ title: 'Late hold' });
  const previousSchedule = state.lastScheduledAt;
  team.dispatch(root, [task.id]);
  await settle();
  assert.equal(starts.length, 0);
  const [held] = team.snapshot(root).jobs;
  assert.equal(held.status, 'queued');
  assert.equal(store.task(task.id).status, task.status);
  assert.equal(store.task(task.id).revision, task.revision);
  assert.equal(held.attempt, undefined);
  assert.equal(held.attemptId, undefined);
  assert.equal(state.lastScheduledAt, previousSchedule);
  team.configure(root, { enabled: true });
  await settle();
  assert.equal(starts.length, 1);
  assert.equal(store.task(task.id).status, 'active');
  assert.equal(state.jobs[0].attempt, 1);
  assert.ok(state.jobs[0].attemptId);
  assert.ok(state.lastScheduledAt);
});

test('one supervisor turn includes queued completions before polling for additional events',async t=>{
 const f=fixture(t),s=f.team.state(f.root),seen=[];
 s.pendingReports=[{reportId:'same'}];
 f.team.review=async(_r,reports)=>seen.push(reports[0].reportId);
 f.team.supervise=async()=>seen.push('poll');
 await f.team.tick();
 assert.deepEqual(seen,['same']);assert.equal(s.pendingReports.length,0);
 await f.team.tick();assert.deepEqual(seen,['same','poll']);
});
test('only an unsent structured verdict replaces its own redundant completion notice',t=>{
 const f=fixture(t),s=f.team.state(f.root);
 f.team.reviewPending=(_r,id)=>id==='pending';
 for(const [id,status,followUp] of [['pending','completed',false],['sent','completed',false],['pending','failed',false],['pending','completed',true]]){
   const task=f.store.saveTask({title:'fixture',status:'done'}),job={id:task.id,taskId:task.id,reviewId:id,status:'running',inbox:[],followUp};
   s.jobs.push(job);
   f.team.completed(sessionKey(f.root,job.id),status);
 }
 assert.equal(s.pendingReports.length,3);
 assert.deepEqual(s.pendingReports.map(r=>r.status),['done','paused','done']);
});

test('weekly hold leaves an admitted turn running and gates only the selected project',async t=>{
 const {clean,assess}=require('../lib/project-quota.cjs');
 const rule=clean({percent:35,mode:'checkpoint',until:900000},0);
 const value=n=>({rateLimits:{primary:{usedPercent:99,windowDurationMins:300},secondary:{usedPercent:100-n,windowDurationMins:10080}}});
 const f=fixture(t),g=fixture(t);
 let current=36;
 f.team.weeklyBlock=g.team.weeklyBlock=root=>root===f.root?assess(rule,value(current),100,110).reason:null;
 const run=(x,title)=>x.team.dispatch(x.root,[x.store.saveTask({title}).id]);
 run(f,'first');await settle();assert.equal(f.starts.length,1);
 current=35;assert.equal(f.team.weeklyBlock(f.root),null);
 current=34;
 run(f,'next');run(g,'independent');await settle();
 assert.equal(f.active.size,1);assert.equal(f.starts.length,1);assert.equal(g.starts.length,1);
 const stop=assess(rule,value(34),100,110);
 assert.equal(stop.hold,true);assert.equal(assess({...rule,stop},value(80),120,130).remaining,34);
 assert.equal(assess(rule,null,100,110).remaining,null);
 assert.equal(assess(rule,value(40),100,200000).remaining,null);
 assert.equal(assess(rule,value(40),900000,900001).hold,true);
 assert.throws(()=>clean({percent:101,mode:'checkpoint',until:123},0));
});

test('preflight failure leaves the entire dispatch batch untouched',t=>{
 const f=fixture(t),a=f.store.saveTask({title:'One'}),b=f.store.saveTask({title:'Two'});
 f.team.preflight=(root,tasks)=>{assert.equal(tasks.length,2);throw Error('readPaths');};
 assert.throws(()=>f.team.dispatch(f.root,[a.id,b.id]),/readPaths/);
 assert.equal(f.team.state(f.root).jobs.length,0);
});

test('reserved update window holds dispatch without rewriting the active queue',t=>{
 const {team,store,root,starts}=fixture(t),q=quotaFixture(team,root,false,false,false);
 q.window.current={id:'wait'};
 team.configure(root,{enabled:true});team.dispatch(root,[store.saveTask({title:'maintenance'}).id]);
 assert.equal(starts.length,0);assert.equal(team.snapshot(root).enabled,true);
 assert.match(team.snapshot(root).jobs[0].reason,/окна обновления/);
 q.window.current=null;assert.equal(team.reason(root,team.state(root).jobs[0]),null);
});

test('two independent preparations proceed beside one exclusive run while shared API and second launch wait',async t=>{
 const f=fixture(t),add=(title,extra={})=>f.store.saveTask({title,execution:{writePaths:['files/'+title],...extra}});
 const a=add('test',{exclusive:['asset-pipeline']}),b=add('next',{exclusive:['build']}),c=add('module'),d=add('other'),shared=add('api',{readPaths:['files/module']});
 f.team.configure(f.root,{maxAgents:1,preparationSlots:2,enabled:true});
 f.team.dispatch(f.root,[a.id,b.id,c.id,d.id,shared.id]);await settle();
 const jobs=()=>f.team.snapshot(f.root).jobs,job=t=>jobs().find(j=>j.taskId===t.id);
 assert.equal(f.starts.length,3);assert.match(job(b).reason,/слот/);assert.match(job(shared).reason,/подготовки/);
 f.team.configure(f.root,{preparationSlots:3});await settle();assert.match(job(shared).reason,/файлы/);
 const id=job(a).id;f.store.saveTask({id:a.id,status:'done'});f.active.delete(sessionKey(f.root,id));f.team.completed(sessionKey(f.root,id),'completed');
 await settle();assert.equal(f.starts.length,4);assert.equal(job(b).status,'running');
 assert.throws(()=>f.team.configure(f.root,{preparationSlots:4}));
});
test('parallel batch preview obeys memory, dependencies, and read paths even with empty job metadata',async t=>{
 const limits={freeMB:3000,cpu:8},f=fixture(t,limits);
 f.team.configure(f.root,{enabled:true,preparationSlots:3});f.team.pumping=true;
 const a=f.store.saveTask({title:'source',execution:{writePaths:['files/api']}}),b=f.store.saveTask({title:'read',execution:{readPaths:['files/api'],writePaths:['files/test']}}),c=f.store.saveTask({title:'blocked',dependsOn:[a.id]});
 f.team.dispatch(f.root,[a.id,b.id,c.id],{readPaths:[]});
 assert.deepEqual(f.team.nextBatch(f.root),[{taskId:a.id,lane:'preparation'}]);limits.freeMB=1000;assert.deepEqual(f.team.nextBatch(f.root),[]);
});

test('a stale prepared job hands off once, preserving task identity and inbox',async t=>{
 const f=fixture(t),a=f.store.saveTask({title:'P4'});let n=0;
 f.team.start=async()=>{n++;throw Object.assign(Error('refresh'),{code:'PD_REFRESH_STAGED_INPUT'})};
 f.team.dispatch(f.root,[a.id]);await settle();await f.team.tick();await settle();await f.team.tick();
 const jobs=f.team.state(f.root).jobs;assert.equal(n,2);assert.equal(jobs.length,2);
 assert.equal(jobs[0].replacedBy,jobs[1].id);assert.equal(jobs[1].replaces,jobs[0].id);
 assert.equal(jobs[1].taskId,a.id);assert.equal(jobs[1].status,'failed');
});

test('automatic supervisor chooses independent jobs under current resources without changing a manual pause',async t=>{
 const limits={freeMB:2048,cpu:8},f=fixture(t,limits),team=f.team,r=f.root;
 team.configure(r,{maxAgents:1,enabled:true});team.pumping=true;
 const make=(title,path,extra={})=>f.store.saveTask({title,execution:{memoryMB:512,writePaths:[path]},...extra});
 const a=make('Main','files/a',{priority:'urgent'}),b=make('Second','files/b'),c=make('Overlap','files/a/sub'),d=make('Blocked','files/d',{dependsOn:[a.id]});
 team.dispatch(r,[a.id,b.id,c.id,d.id]);team.configure(r,{autoAgents:true});
 assert.deepEqual(team.nextBatch(r).map(i=>i.taskId),[a.id,b.id]);
 limits.freeMB=1536;assert.equal(team.nextBatch(r).length,1);
 limits.freeMB=1024;assert.equal(team.nextBatch(r).length,0);
 limits.freeMB=2048;team.pumping=false;await team.tick();await settle();
 assert.equal(f.starts.length,2);
 limits.freeMB=1000;await team.tick();assert.equal(team.running().length,2);
 team.configure(r,{enabled:false});team.configure(r,{autoAgents:true});
 assert.equal(team.state(r).enabled,false);assert.deepEqual(team.nextBatch(r),[]);
 team.configure(r,{maxAgents:1});assert.equal(team.state(r).autoAgents,false);
});

test('supervisor marks only selected complex jobs, auto serializes heavy work and leaves room for small tasks',async t=>{
 const f=fixture(t),r=f.root,p=f.team;p.pumping=true;
 const create=(name,exclusive)=>f.store.saveTask({title:name,execution:{exclusive,writePaths:['files/'+name]}});
 const a=create('Build',['build']),b=create('Play',['game']),c=create('Docs',[]);
 assert.throws(()=>p.dispatch(r,[a.id],{},true,[b.id]));
 p.dispatch(r,[a.id,b.id,c.id],{},true,[a.id]);
 const before=p.snapshot(r);assert.equal(before.autoAgents,true);assert.equal(before.jobs[0].complexity,'complex');assert.equal(before.jobs[2].complexity,undefined);
 assert.deepEqual(before.nextBatch.map(i=>i.taskId),[a.id,c.id]);
 p.globalLimit=()=>1;assert.equal(p.nextBatch(r).length,1);
 p.pumping=false;await p.tick();await settle();assert.equal(f.starts.length,1);
});

test('audit redistributes one available slot to independent work, keeps blocked work and explicit pause intact',async t=>{
 const f=fixture(t),a=f.store.saveTask({title:'Needs attention',execution:{writePaths:['files/a']}}),
 b=f.store.saveTask({title:'Independent',execution:{writePaths:['files/b']}}),
 c=f.store.saveTask({title:'Dependent',dependsOn:[a.id],execution:{writePaths:['files/c']}});
 f.team.globalLimit=()=>1;f.team.auditDeferral=()=>a.id;
 f.team.dispatch(f.root,[a.id,b.id,c.id]);await settle();
 assert.equal(f.starts.length,1);const jobs=f.team.state(f.root).jobs;
 assert.equal(jobs.find(j=>j.taskId===b.id).status,'running');
 assert.equal(jobs.find(j=>j.taskId===a.id).status,'queued');assert.equal(jobs.find(j=>j.taskId===c.id).status,'queued');
 await f.team.pause(f.root);await f.team.tick();assert.equal(f.starts.length,1);
});

test('a queued clarification preserves the first reviewer assignment and its scope',async t=>{
 const resources={freeMB:1535,cpu:8},f=fixture(t,resources);
 const task=f.store.saveTask({title:'review',execution:{memoryMB:512}});
 f.team.dispatch(f.root,[task.id],{reviewId:'review-id',assignment:'Pinned evidence and task IDs'});await settle();
 assert.equal(f.starts.length,0);
 const job=f.team.state(f.root).jobs[0];
 f.team.reply(f.root,job.id,'Clarify the task ID');await settle();
 resources.freeMB=4096;await f.team.tick();await settle();
 assert.equal(f.starts.length,1);
 assert.equal(f.starts[0].text,'Pinned evidence and task IDs\n\nClarify the task ID');
 assert.deepEqual(job.inbox,[]);
});
