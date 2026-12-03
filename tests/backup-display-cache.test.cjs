const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {Store,atomic}=require('../lib/store.cjs'),backups=require('../lib/backups.cjs');

test('backup display retains only summaries and notices edits while actions read fresh manifests',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'desk-backup-display-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100}));
 const store=new Store(path.join(root,'project')),project=store.create('Summary fixture'),parent=path.join(root,'copies');
 const copy=store.createBackup(parent),file=path.join(copy.path,'snapshot.json');
 const read=fs.readFileSync;let reads=0;
 t.mock.method(fs,'readFileSync',(...args)=>{if(typeof args[0]==='string'&&args[0].endsWith('snapshot.json'))reads++;return read(...args);});
 const first=backups.listForDisplay(parent,project.id);assert.equal(first.length,1);assert.equal(reads,1);assert.equal(typeof first[0].files,'number');
 first[0].projectName='caller mutation';assert.equal(backups.listForDisplay(parent,project.id)[0].projectName,'Summary fixture');assert.equal(reads,1);
 const manifest=JSON.parse(read(file,'utf8'));manifest.project.name='Updated summary';atomic(file,manifest);
 assert.equal(backups.listForDisplay(parent,project.id)[0].projectName,'Updated summary');assert.equal(reads,2);
 backups.list(parent,project.id);assert.equal(reads,3);
 manifest.totalBytes++;atomic(file,manifest);assert.deepEqual(backups.listForDisplay(parent,project.id),[]);
 assert.throws(()=>backups.verify(copy.path),/Размер копии/);
});
