const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const q=require('../lib/work17-volume.cjs');
const source='files/work17-readonly-source/checkout';
test('Work17 isolates the exact checkout and rejects aliases and local writes',()=>{
 assert.equal(q.applies({source}),true);
 assert.equal(q.applies({source:'files/another'}),false);
 for(const recipe of [{source:source.toUpperCase()},{source:source+'/'},{source,local:true}])assert.throws(()=>q.applies(recipe));
 assert.equal(q.budget({workspaceMB:512,outputMB:512}),1536*1024**2);
 for(const workspaceMB of [1024,-1,NaN])assert.throws(()=>q.budget({workspaceMB}));
 assert.throws(()=>q.requireStageQuota(null,{source}));
});
test('Work17 keeps a single unresolved copy and stops at ten jobs',t=>{
 const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'desk-vault-')));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 for(let i=0;i<10;i++){
  assert.equal(q.slots(root),i);
  const dir=path.join(root,String(i));fs.mkdirSync(dir);
  const end=path.join(dir,'end.json');
  assert.throws(()=>q.slots(root));
  fs.writeFileSync(end,'{"cleaned":false}');
  assert.throws(()=>q.slots(root));
  fs.writeFileSync(end,'{"cleaned":true}');
 }
 assert.throws(()=>q.slots(root),/job quota/);
});
