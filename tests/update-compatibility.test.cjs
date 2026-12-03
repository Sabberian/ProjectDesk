const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{createHash}=require('node:crypto');
const compatibility=require('../lib/update-compatibility.cjs'),{Updater}=require('../lib/updater.cjs'),{Store,atomic}=require('../lib/store.cjs');
test('only an exact no-migration data contract permits application-only updates',()=>{
 assert.equal(compatibility.compatible(compatibility.CURRENT),true);
 for(const value of [null,{}, {...compatibility.CURRENT,project:2},{...compatibility.CURRENT,migration:'required'},{...compatibility.CURRENT,extra:true}])assert.equal(compatibility.compatible(value),false);
 assert.throws(()=>compatibility.verify({dataMode:'application',projects:[],preservedProjects:[]}),/Совместимость/);
});
test('compatible update and rollback preserve current project files without copying or restoring projects',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'desk-compatible-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));const home=path.join(root,'profile'),store=new Store(path.join(root,'project'));const project=store.create('Compatible');store.writeArtifact('files/result.txt','before');atomic(path.join(home,'settings.json'),{projects:[project]});
 const cache=version=>{const bytes=Buffer.from('fixture '+version),entry={version,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};atomic(path.join(home,'updates/installers',version,'verified.json'),entry);fs.writeFileSync(path.join(home,'updates/installers',version,'ProjectDesk-Setup-'+version+'.exe'),bytes);return entry;};
 const previous=cache('3.0.7'),next=cache('3.0.8');atomic(path.join(home,'updates/local-candidate.json'),{version:'3.0.8',fromVersion:'3.0.7',sha256:next.sha256,fromSha256:previous.sha256,dataCompatibility:compatibility.CURRENT});
 let launches=0;const updater=new Updater({home,version:'3.0.7',appExe:path.join(root,'app.exe'),projects:()=>[project],backup:()=>assert.fail('Project copying is unnecessary for this compatible update'),restore:()=>assert.fail('Rollback must keep current projects'),backupRoot:()=>path.join(root,'backups'),freeze:()=>{},release:()=>{},assertIdle:()=>{},launch:async()=>{launches++;return 12345;}});
 const id=await updater.prepare('3.0.8',true),job=updater.readJob(id);assert.equal(job.dataMode,'application');assert.equal(job.projects.length,0);assert.equal(job.preservedProjects.length,1);assert.equal(job.budget.projects.length,0);
 const metadata=fs.readFileSync(store.resolve('project.json'));const changed=JSON.parse(metadata);changed.version=2;atomic(store.resolve('project.json'),changed);await assert.rejects(updater.apply(id,[]),/Совместимость/);assert.equal(launches,0);fs.writeFileSync(store.resolve('project.json'),metadata);
 fs.writeFileSync(store.resolve('files/result.txt'),'changed after preparation');await updater.apply(id,[],{background:true});updater.save({...updater.readJob(id),state:'installed'});updater.version='3.0.8';
 store.saveTask({title:'Added after update'});const rollback=updater.readJob(await updater.prepareRollback(id));assert.equal(rollback.dataMode,'application');assert.equal(rollback.profileReplacement,null);assert.equal(rollback.projects.length,0);assert.ok(rollback.profileBackup);
 await updater.apply(rollback.id,[],{background:true});assert.equal(store.text('files/result.txt'),'changed after preparation');assert.equal(store.list('tasks')[0].title,'Added after update');
});
