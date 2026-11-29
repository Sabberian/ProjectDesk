const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createHash}=require('node:crypto');
const {Updater}=require('../lib/updater.cjs');
const {Store,atomic}=require('../lib/store.cjs');
const {verifyProfile}=require('../lib/update-files.cjs');
const {snapshot,restore}=require('../lib/backups.cjs');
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
  backup:root=>snapshot(root,path.join(base,'backups'),'before-update',()=>{},{full:true}),
  restore:(backup,parent)=>restore(backup,parent,()=>{},{shortName:true}),
  assertIdle:()=>{},freeze:()=>{frozen=true;},release:()=>{frozen=false;},fetcher,launch:()=>assert.fail('The real installer must not run in a unit test')});
 assert.equal((await updater.check()).available,true);
 corrupt=true;
 await assert.rejects(updater.download('2.9.1'),/SHA-256/);
 corrupt=false;
 const id=await updater.prepare('2.9.1'),job=updater.readJob(id);
 assert.equal(job.state,'prepared');assert.equal(frozen,true);assert.equal(verifyProfile(job.profileBackup).files.length,1);
 assert.equal(updater.cached('2.9.0',true).version,'2.9.0');
 s.saveTask({title:'After preparing'});
 await assert.rejects(updater.apply(id,[]),/изменился/);
 assert.equal(frozen,false);
 updater.save({...updater.readJob(id),state:'installed'});
 const rollback=updater.readJob(await updater.prepareRollback(id));
 const restored=new Store(rollback.projects[0].restoredRoot);
 assert.deepEqual(restored.list('tasks').map(t=>t.title),['Before updating']);
 assert.equal(s.list('tasks').length,2);
 assert.ok(restored.root!==s.root);
 await updater.cancel(rollback.id);
 assert.equal(frozen,false);
});
