const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {createHash}=require('node:crypto'),{Updater}=require('../lib/updater.cjs'),{atomic}=require('../lib/store.cjs');
function fixture(t){
 const base=path.resolve(__dirname,'../.work');fs.mkdirSync(base,{recursive:true});const root=fs.mkdtempSync(path.join(base,'local-update-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 const home=path.join(root,'profile'),input=path.join(root,'input');fs.mkdirSync(home);fs.mkdirSync(input);atomic(path.join(home,'settings.json'),{projects:[]});
 const item=v=>{const file=`ProjectDesk-Setup-${v}.exe`,bytes=Buffer.from('fixture '+v);fs.writeFileSync(path.join(input,file),bytes);return {file,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};};
 const manifest={format:'project-desk-local-update',schema:1,version:'3.0.4',fromVersion:'3.0.3',sourceRevision:'a'.repeat(40),nativeResources:{schema:1,targetBytes:100,rollbackBytes:80},installer:item('3.0.4'),rollback:item('3.0.3')};
 const file=path.join(input,'update.json');atomic(file,manifest);
 const u=new Updater({home,version:'3.0.3',appExe:path.join(root,'ProjectDesk.exe'),projects:()=>[],assertIdle:()=>{},freeze:()=>{},release:()=>{},fetcher:()=>assert.fail('Local update must never use network'),launch:()=>assert.fail('Unit test must never run installers')});
 return {u,root,home,input,manifest,file};
}
test('local import checks aggregate peak space before copying and reuses verified cache files',async t=>{
 const {u,home,file}=fixture(t),copy=fs.promises.copyFile,run=()=>require('../lib/local-update.cjs').importPackage(file,home,'3.0.3');let copies=0;
 t.mock.method(fs.promises,'copyFile',async(...args)=>{copies++;return copy(...args);});
 const statfs=fs.statfsSync;let fullDisk=true;t.mock.method(fs,'statfsSync',(...args)=>fullDisk?{bavail:0n,bsize:4096n}:statfs(...args));
 await assert.rejects(run(),/импорта обновления/);assert.equal(copies,0);assert.equal(u.status().local,null);
 fullDisk=false;const candidate=await run();assert.equal(copies,4);assert.equal(candidate.storagePreflight.scope,'installer staging and cache only');
 const volumes=candidate.storagePreflight.volumes;assert.equal(volumes.length,1);assert.deepEqual(volumes[0].allocations,['local-update-stage','local-update-cache']);
 copies=0;await run();assert.equal(copies,0,'verified cached pair must not be copied again');
 assert.equal(fs.readdirSync(path.join(home,'updates/imports')).length,0);
});
test('space consumed after preparation blocks installer launch without modifying the app',async t=>{
 const {u,root,file}=fixture(t),app=path.join(root,'ProjectDesk.exe');fs.writeFileSync(app,'original app');await u.importLocal(file);const id=await u.prepareLocal('3.0.4');
 assert.equal(u.readJob(id).nativePreflight.coverage,'declared-payload');
 t.mock.method(fs,'statfsSync',()=>({bavail:0n,bsize:1n}));await assert.rejects(u.apply(id,[]),/распаковки и установки/);assert.equal(fs.readFileSync(app,'utf8'),'original app');assert.equal(u.readJob(id).state,'prepared');await u.cancel(id);
});
test('local pair imports offline, prepares and survives restart without replacing cache bytes',async t=>{
 const {u,manifest,file,home}=fixture(t);await u.importLocal(file);
 assert.equal(u.status().local.version,'3.0.4');const id=await u.prepareLocal('3.0.4');
 assert.equal(u.readJob(id).localCandidate.sourceRevision,manifest.sourceRevision);
 await assert.rejects(u.importLocal(file),/текущее обновление/);
 await assert.rejects(u.prepare('3.0.4'),/текущее обновление/);
 const restarted=new Updater({home,version:'3.0.3'});assert.equal(restarted.status().local.version,'3.0.4');assert.throws(()=>restarted.assertNoPending(),/текущее обновление/);
 await u.cancel(id);await u.importLocal(file);assert.equal(u.cached('3.0.4',true).sha256,manifest.installer.sha256);
});
test('wrong baseline, traversal and same-version candidates fail before caching',async t=>{
 const {u,manifest,file}=fixture(t);
 for(const change of [{fromVersion:'3.0.2'},{installer:{...manifest.installer,file:'../escape.exe'}},{version:'3.0.3',installer:manifest.rollback}]){
  atomic(file,{...manifest,...change});await assert.rejects(u.importLocal(file));assert.equal(u.status().local,null);assert.equal(u.cached('3.0.4'),null);
 }
});
test('corrupt rollback rejects entire pair and changed candidate never reaches apply',async t=>{
 const {u,input,manifest,file}=fixture(t),old=path.join(input,manifest.rollback.file),bytes=fs.readFileSync(old);
 fs.writeFileSync(old,Buffer.alloc(bytes.length));await assert.rejects(u.importLocal(file),/SHA-256/);assert.equal(u.cached('3.0.4'),null);
 fs.writeFileSync(old,bytes);await u.importLocal(file);const cached=u.cached('3.0.4');fs.writeFileSync(cached.file,Buffer.alloc(cached.size));
 await assert.rejects(u.prepareLocal('3.0.4'),/изменён/);assert.equal(u.status().jobs.length,0);
});
test('replacement bytes cannot overwrite a previously verified version',async t=>{
 const {u,input,manifest,file}=fixture(t);await u.importLocal(file);const before=u.cached('3.0.4',true);
 const bytes=Buffer.from('different binary');fs.writeFileSync(path.join(input,manifest.installer.file),bytes);
 atomic(file,{...manifest,installer:{...manifest.installer,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')}});
 await assert.rejects(u.importLocal(file),/SHA-256/);assert.equal(u.cached('3.0.4',true).sha256,before.sha256);
});

test('import preserves a matching compatibility contract and unknown contracts retain full checkpoints',async t=>{
 const {u,manifest,file}=fixture(t),{CURRENT}=require('../lib/update-compatibility.cjs');
 atomic(file,{...manifest,dataCompatibility:CURRENT});await u.importLocal(file);assert.deepEqual(u.status().local.dataCompatibility,CURRENT);const compatible=await u.prepareLocal(manifest.version);assert.equal(u.readJob(compatible).dataMode,'application');await u.cancel(compatible);const operation=u.begin('local-full',manifest.version);assert.ok(operation.operationId);const deadline=Date.now()+10000;while(u.operation.state==='working'&&Date.now()<deadline)await new Promise(r=>setTimeout(r,20));assert.equal(u.operation.state,'prepared');const full=u.operation.jobId;assert.equal(u.readJob(full).dataMode,'full');await u.cancel(full);
 atomic(file,{...manifest,dataCompatibility:{...CURRENT,project:2}});await u.importLocal(file);assert.equal(u.status().local.dataCompatibility,undefined);const unknown=await u.prepareLocal(manifest.version);assert.equal(u.readJob(unknown).dataMode,'full');await u.cancel(unknown);
});
