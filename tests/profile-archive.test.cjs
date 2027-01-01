'use strict';
const fs=require('node:fs'),path=require('node:path');
const assert=require('node:assert/strict'),test=require('node:test');
const api=require('../lib/profile-archive.cjs');
const idle=()=>false;
function verify(root,r){
 const snapshot=api.inspectTree(r.active);
 return ()=>({acceptance:{reviewIds:['review'],hash:'hash',workId:r.workId,history:{checkedReceipts:['receipt']}},
 receipt:{id:'receipt',exitCode:0},observation:{profile:r.id,taskId:r.taskId,origin:r.initial.pin,...snapshot,terminal:true,saved:true,reopened:true}});
}
test('only an owned disposable copy with a confirmed cold save can enter reversible quarantine',t=>{
 const root=fs.mkdtempSync(path.resolve('.work/archive-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 for(const name of ['instances','quarantine','ledger','cache','src/saves/world'])fs.mkdirSync(path.join(root,name),{recursive:true});
 fs.writeFileSync(path.join(root,'src/saves/world/level.dat'),'world');
 const source=path.join(root,'src'),cache=path.join(root,'cache'),expected=api.inspectTree(source).pin;
 const create=role=>api.create(root,{source,cache,role,taskId:'task',workId:'work',expected});
 for(const role of ['current','rollback','pinned'])assert.equal(api.plan(root,create(role).id,idle).reason,'protected');
 assert.throws(()=>api.plan(root,require('node:crypto').randomUUID(),idle));
 const r=create('temporary'),{id}=r;
 assert.equal(api.plan(root,id,idle).reason,'unverified');
 const proof=verify(root,r);
 const partial=proof();partial.observation.saved=false;assert.throws(()=>api.close(root,id,()=>partial,idle));
 api.close(root,id,verify(root,r),idle);
 assert.equal(api.plan(root,id,()=>true).reason,'busy');
 const preview=api.plan(root,id,idle);assert.equal(preview.action,'archive');
 assert.equal(api.transfer(root,id,'archive',preview.pin,idle),'applied');
 assert.equal(api.transfer(root,id,'archive',preview.pin,idle),'already-applied');
 assert.equal(api.transfer(root,id,'restore',preview.pin,idle),'applied');
 assert.equal(api.transfer(root,id,'restore',preview.pin,idle),'already-applied');
 assert.equal(api.plan(root,id,idle).reason,'restored');
 assert.equal(api.inspectTree(r.active).pin,expected);
});
test('sweep needs a fresh matching proof and resumes after a rename without moving the profile twice',async t=>{
 const root=fs.mkdtempSync(path.resolve('.work/archive-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 for(const name of ['instances','quarantine','ledger','cache','src/saves/world'])fs.mkdirSync(path.join(root,name),{recursive:true});
 fs.writeFileSync(path.join(root,'src/saves/world/level.dat'),'world');
 const source=path.join(root,'src'),cache=path.join(root,'cache'),expected=api.inspectTree(source).pin;
 const create=role=>api.create(root,{source,cache,role,taskId:'task',workId:'work',expected});
 const r=create('temporary'),proof=verify(root,r),request=()=>api.archiveAccepted(root,r.id,proof,idle);
 const never=()=>assert.fail('protected');
 assert.equal((await api.archiveAccepted(root,create('rollback').id,never,idle)).reason,'protected');
 assert.equal((await api.archiveAccepted(root,r.id,never,()=>true)).reason,'busy');
 await assert.rejects(api.archiveAccepted(root,r.id,()=>{const p=proof();p.observation.taskId='foreign';return p},idle));
 assert.ok(fs.existsSync(r.active));
 const evidence=proof();
 assert.equal((await request()).result,'applied');
 assert.equal((await request()).reason,'archived');
 const file=path.join(root,'ledger',r.id+'.json');
 const record=JSON.parse(fs.readFileSync(file,'utf8'));
 require('../lib/store.cjs').atomic(file,{...record,state:'archiving'});
 await assert.rejects(api.archiveAccepted(root,r.id,()=>({...evidence,receipt:{...evidence.receipt,exitCode:1}}),idle));
 assert.equal((await api.archiveAccepted(root,r.id,()=>evidence,idle)).result,'already-applied');
 api.transfer(root,r.id,'restore',expected,idle);
 assert.equal((await request()).reason,'restored');
 assert.equal(api.inspectTree(r.active).pin,expected);
});
