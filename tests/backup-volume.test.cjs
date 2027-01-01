'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {guard,serious}=require('../lib/backup-volume.cjs');
const {BackupService}=require('../lib/backup-service.cjs');
test('volume guard checks only local destination and fails closed on unknown state',()=>{
 guard('d:/copies',drive=>{assert.equal(drive,'D:');return 'clean'},'win32');
 for(const probe of [()=> 'dirty',()=>'',()=>{throw Error('timeout')}])
  assert.throws(()=>guard('d:/copies',probe,'win32'),{code:'EVOLUME'});
 assert.equal(serious({code:'EIO'}),true);
 assert.equal(serious({code:'EBUSY'}),false);
});
test('dirty volume stops all projects before any directory is created',async t=>{
 if(process.platform!=='win32')return t.skip('Windows only');
 const fs=require('node:fs'),path=require('node:path');
 const folder=path.join(require('node:os').tmpdir(),require('node:crypto').randomUUID());
 const settings={backupEnabled:true,backupRoot:folder};
 let saved=false;
 const service=new BackupService({settings:()=>settings,save:()=>{saved=true}});
 // Child volume probe cannot start with a missing SystemRoot.
 const old=process.env.SystemRoot;
 let first;
 try{process.env.SystemRoot=folder;first=service.daily({root:folder+'-one'});}
 finally{process.env.SystemRoot=old}
 await first;
 assert.equal(saved,true);
 assert.equal(settings.backupEnabled,false);
 assert.match(settings.backupHalt,/состояние тома/);
 assert.equal(await service.daily({root:folder+'-two'}),null);
 assert.equal(service.failures.size,1);
 assert.equal(fs.existsSync(folder),false);
});
test('a change of backup folder never reads the old profile checkpoint', t=>{
 const fs=require('node:fs'),path=require('node:path');
 const {snapshotProfile}=require('../lib/update-files.cjs');
 const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'pd-volume-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 fs.writeFileSync(path.join(dir,'settings.json'),'{}');
 const first=snapshotProfile(dir,path.join(dir,'first','a'));
 const second=snapshotProfile(dir,path.join(dir,'second','b'),{previous:first});
 assert.equal(second.reusedFiles,0);
 assert.equal(second.reuseWarning,undefined);
 const third=snapshotProfile(dir,path.join(dir,'second','c'),{previous:second});
 assert.equal(third.reusedFiles,1);
});
