const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {removeStage}=require('../lib/stage-cleanup.cjs');
test('stage cleanup refuses replacement and permits idempotent retry',async()=>{
 const dir=fs.mkdtempSync(path.join(fs.realpathSync.native(require('os').tmpdir()),'pd-clean-'));
 const id=fs.lstatSync(dir,{bigint:true});
 await assert.rejects(removeStage(dir,{...id,ino:id.ino+1n}));
 assert.ok(fs.existsSync(dir));await removeStage(dir,id);await removeStage(dir,id);
 assert.ok(!fs.existsSync(dir));
});

test('signed copy receipt cannot substitute for command execution',async()=>{
 const dir=fs.mkdtempSync(path.join(fs.realpathSync.native(require('os').tmpdir()),'pd-proof-'));
 const id=fs.lstatSync(dir,{bigint:true});
 try{
  const r=new (require('../lib/runner-receipts.cjs').RunnerReceipts)(dir);
  const hash='a'.repeat(64),proof=r.issueCopy('project',{status:'created',hash,sourceHash:hash,size:5,path:'files/a'});
  assert.equal(r.read(proof.id).sha256,hash);assert.throws(()=>r.verify(proof.id,{}));
  assert.throws(()=>r.issueCopy('project',{status:'failed'}));
 }finally{await removeStage(dir,id);}
});
