const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createHash}=require('node:crypto');
const {Updater}=require('../lib/updater.cjs');
const {Store,atomic}=require('../lib/store.cjs');
const {verifyProfile,verifyCurrent}=require('../lib/update-files.cjs');
const {snapshot,restore}=require('../lib/backups.cjs');

test('status batches metrics for only twenty visible jobs and metric faults cannot hide jobs',t=>{
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'desk-status-timing-'));t.after(()=>fs.rmSync(home,{recursive:true,force:true}));let batches=[];
 const updater=new Updater({home,version:'3.0.16',projects:()=>[],metrics:jobs=>{batches.push(jobs.length);return jobs.map(()=>({fixture:true}));}});
 for(let i=0;i<30;i++){const job=updater.baseJob('update','3.0.17',{});job.state='failed';atomic(updater.file('updates/jobs/'+job.id+'.json'),job);}
 const status=updater.status();assert.equal(status.jobs.length,20);assert.deepEqual(batches,[20]);assert.equal(status.jobs[0].timing.fixture,true);
 updater.metrics=()=>{throw Error('Broken optional index');};assert.equal(updater.status().jobs.length,20);assert.equal(updater.status().jobs[0].timing,null);
});

test('saving legacy prepared jobs cannot manufacture preparation timing',t=>{
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'desk-legacy-timing-'));t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
 const updater=new Updater({home,version:'3.0.16',projects:()=>[]});const job=updater.baseJob('update','3.0.17',{});
 job.createdAt='2020-01-01T00:00:00.000Z';job.state='prepared';updater.save(job);
 assert.equal(updater.readJob(job.id).preparedAt,undefined);job.state='cancelled';updater.save(job);
 const saved=updater.readJob(job.id);assert.equal(saved.preparationFailedAt,undefined);assert.ok(saved.completedAt);
});

test('download admission rejects a full disk before requesting installer bytes',async t=>{
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'desk-download-budget-'));t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
 const name='ProjectDesk-Setup-2.9.1.exe',url='https://github.com/Sabberian/ProjectDesk/releases/download/v2.9.1/',sha='a'.repeat(64);let payloadRequests=0;
 const updater=new Updater({home,version:'2.9.0',projects:()=>[],fetcher:async address=>{
  if(address.includes('api.github.com'))return Response.json({tag_name:'v2.9.1',assets:[{name,size:128,browser_download_url:url+name},{name:'SHA256SUMS.txt',browser_download_url:url+'SHA256SUMS.txt'}]});
  if(address.endsWith('SHA256SUMS.txt'))return new Response(sha+'  '+name+'\n');payloadRequests++;throw Error('Payload must not be fetched');
 }});
 t.mock.method(fs,'statfsSync',()=>({bavail:0n,bsize:4096n}));await assert.rejects(updater.download('2.9.1'),/загрузки обновления/);assert.equal(payloadRequests,0);assert.equal(updater.cached('2.9.1'),null);
});

test('service restart exposes interrupted preparation without retrying it or touching installation',t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'desk-update-recovery-'));t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const options={home:base,version:'3.0.4',projects:()=>[],changed:()=>{}},first=new Updater(options);
 const preparing=first.baseJob('update','3.0.5',{}),installing=first.baseJob('update','3.0.6',{});installing.state='installing';first.save(preparing);first.save(installing);
 const resumed=new Updater(options);assert.equal(resumed.readJob(preparing.id).state,'failed');assert.match(resumed.readJob(preparing.id).error,/вручную/);assert.equal(resumed.readJob(installing.id).state,'installing');assert.equal(resumed.busy,false);
});

test('long preparation returns an operation immediately and cannot be submitted twice',async t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'desk-update-operation-'));t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 let finish;const updater=new Updater({home:base,version:'3.0.4',projects:()=>[],changed:()=>{}});
 updater.prepare=()=>new Promise(resolve=>{finish=resolve;});
 const first=updater.begin('online','3.0.5');assert.equal(first.state,'working');assert.ok(first.operationId);
 assert.throws(()=>updater.begin('online','3.0.5'),/уже выполняется/);
 await new Promise(resolve=>setImmediate(resolve));finish('job-fixture');await new Promise(resolve=>setImmediate(resolve));
 assert.equal(updater.status().operation.state,'prepared');assert.equal(updater.operation.jobId,'job-fixture');
 assert.equal(JSON.parse(fs.readFileSync(path.join(base,'updates/operations',first.operationId+'.json'))).jobId,'job-fixture');
});
test('updater verifies downloads, rejects changed data and prepares rollback into independent copies',async t=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'desk-updates-')),home=path.join(base,'profile');
 fs.mkdirSync(home);
 t.after(()=>fs.rmSync(base,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 const s=new Store(path.join(base,'project')),project=s.create('Update fixture');
 s.saveTask({title:'Before updating'});
 atomic(path.join(home,'settings.json'),{projects:[project]});
 let corrupt=false,frozen=false;
 const fetcher=async address=>{
  const url=new URL(address),version=url.pathname.match(/v(\d+\.\d+\.\d+)/)?.[1]||'2.9.1';
  const name='ProjectDesk-Setup-'+version+'.exe',payload=Buffer.from('fixture '+version);
  const sha=createHash('sha256').update(payload).digest('hex');
  const endpoint='https://github.com/Sabberian/ProjectDesk/releases/download/v'+version+'/';
  if(url.hostname==='api.github.com')return Response.json({tag_name:'v'+version,assets:[{name,size:payload.length,digest:'sha256:'+sha,browser_download_url:endpoint+name},{name:'SHA256SUMS.txt',browser_download_url:endpoint+'SHA256SUMS.txt'}]});
  if(url.pathname.endsWith('SHA256SUMS.txt'))return new Response(sha+'  '+name+'\n');
  return new Response(corrupt?Buffer.alloc(payload.length):payload);
 };
 const updater=new Updater({home,version:'2.9.0',appExe:path.join(base,'ProjectDesk.exe'),projects:()=>[project],
  backup:root=>snapshot(root,path.join(base,'backups'),'before-update',()=>{},{full:true}),backupRoot:()=>path.join(base,'backups'),
  restore:(backup,parent)=>restore(backup,parent,()=>{},{shortName:true}),
  assertIdle:()=>{},freeze:()=>{frozen=true;},release:()=>{frozen=false;},fetcher,launch:()=>assert.fail('The real installer must not run in a unit test')});
 assert.equal((await updater.check()).available,true);
 corrupt=true;
 await assert.rejects(updater.download('2.9.1'),/SHA-256/);
 corrupt=false;
 const id=await updater.prepare('2.9.1'),job=updater.readJob(id);
 assert.equal(job.state,'prepared');assert.ok(job.profileBackup.path.startsWith(path.join(base,'backups','.updates','profiles')+path.sep));assert.equal(frozen,true);assert.equal(verifyProfile(job.profileBackup).files.length,1);
 assert.equal(updater.cached('2.9.0',true).version,'2.9.0');
 const progress=[];assert.equal(verifyCurrent(job,value=>progress.push(value)).verified,true);assert.ok(progress.some(p=>p.phase==='verifying'&&p.done===p.total&&p.total>0));
 let launchedPlan;
 updater.launch=async(_script,plan)=>{launchedPlan=JSON.parse(fs.readFileSync(plan));return 12345;};
 for(const openAt of [1,2]){
  let checks=0;
  updater.hasDesktop=()=>++checks>=openAt;
  await assert.rejects(updater.apply(id,[42],{background:true}),/Окно Project Desk/);
  assert.equal(launchedPlan,undefined);
  assert.equal(updater.readJob(id).state,'prepared');
 }
 updater.hasDesktop=()=>false;
 await updater.apply(id,[42],{background:true});
 assert.equal(launchedPlan.restartMode,'service');assert.deepEqual(launchedPlan.waitPids,[42]);
 assert.equal(JSON.parse(fs.readFileSync(path.join(home,'updates/jobs',id+'.json.go'))).pid,12345);
 updater.save({...updater.readJob(id),state:'prepared'});
 updater.hasDesktop=()=>true;
 await updater.apply(id,[42,43]);assert.equal(launchedPlan.restartMode,'desktop');
 updater.save({...updater.readJob(id),state:'prepared'});
 updater.error='stale failure';
 s.saveTask({title:'After preparing'});
 await assert.rejects(updater.apply(id,[]),/изменился/);
 assert.equal(frozen,false);assert.equal(updater.error,null);
 updater.save({...updater.readJob(id),state:'installed'});
 const rollback=updater.readJob(await updater.prepareRollback(id));
 const restored=new Store(rollback.projects[0].restoredRoot);
 assert.deepEqual(restored.list('tasks').map(t=>t.title),['Before updating']);
 assert.equal(s.list('tasks').length,2);
 assert.ok(restored.root!==s.root);
 await updater.cancel(rollback.id);
 assert.equal(frozen,false);
});
