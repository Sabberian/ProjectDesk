'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const b=require('../lib/backups.cjs'),{Store}=require('../lib/store.cjs');
const {optimize,rotation}=require('../lib/backup-storage.cjs');
function fixture(t){
 const base=fs.mkdtempSync(path.resolve(__dirname,'../.work/storage94-'));
 t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
 const s=new Store(path.join(base,'project'));s.create('QA');
 s.writeArtifact('files/sample.txt','distinct body');
 const folder=path.join(base,'copies'),id=s.project().id;
 const make=(full=false,incremental=false)=>s.createBackup(folder,full?'before-update':'automatic',()=>{},{full,incremental});
 return {base,s,folder,id,make};
}
const payload=c=>path.join(c.path,'payload','files','sample.txt');
const inode=p=>fs.statSync(p,{bigint:true}).ino;
test('daily reuses full bytes and full reuses daily without changing the restore contract',t=>{
 for(const full of [true,false]){
  const {s,make}=fixture(t),a=make(full),c=make(!full,true);
  assert.notEqual(a.path,c.path);assert.equal(c.full,!full);assert.ok(c.reusedBytes>0);
  assert.equal(inode(payload(a)),inode(payload(c)));assert.notEqual(inode(payload(c)),inode(s.resolve('files/sample.txt')));
  b.verify(a.path);b.verify(c.path);
 }
});
test('deduplicate across snapshots with multiple links and restore independent project',t=>{
 const {make,folder,id,base}=fixture(t),a=make(true),c=make(),d=make(false,true);
 assert.notEqual(inode(payload(a)),inode(payload(c)));
 const view=optimize(folder,id);
 assert.ok(view.savings>=13);assert.ok(view.unique<view.logical);
 const result=optimize(folder,id,view.stamp);
 assert.equal(view.savings,result.bytes);
 assert.equal(optimize(folder,id).savings,0);
 for(const x of [a,c,d]){assert.equal(inode(payload(x)),inode(payload(a)));b.verify(x.path);}
 const restored=b.restore(c.path,path.join(base,'restore'));
 assert.equal(fs.readFileSync(path.join(restored.root,'files/sample.txt'),'utf8'),'distinct body');
 assert.notEqual(inode(path.join(restored.root,'files/sample.txt')),inode(payload(a)));
});
test('reject stale previews and corrupt data before any replacement',t=>{
 const {make,folder,id}=fixture(t),a=make(true),c=make(),view=optimize(folder,id);
 make();assert.throws(()=>optimize(folder,id,view.stamp),/изменились/);
 fs.writeFileSync(payload(c),'DIFFERENTtext');const plan=optimize(folder,id);
 assert.throws(()=>optimize(folder,id,plan.stamp),/контрольная сумма/);
 assert.notEqual(inode(payload(a)),inode(payload(c)));b.verify(a.path);
});
test('do not touch files with external hard links',t=>{
 const {make,folder,id,base}=fixture(t),a=make(true),c=make();
 fs.linkSync(payload(a),path.join(base,'external'));
 optimize(folder,id,optimize(folder,id).stamp);assert.notEqual(inode(payload(a)),inode(payload(c)));
});
test('calendar retention protects weekly, monthly, manual and update points',()=>{
 const rows=Array.from({length:110},(_,i)=>({createdAt:new Date(Date.UTC(2026,11,27-i)).toISOString(),reason:'automatic'}));
 const other=['manual','before-update'].map(reason=>({...rows.at(-1),reason}));
 const remove=rotation([...rows,...other]);
 assert.ok(remove.length>90);for(const r of [...rows.slice(0,7),...other,rows[57]])assert.ok(!remove.includes(r));
});

test('NTFS link budget stays bounded with a thousand identical evidence markers',t=>{
 const {s,make}=fixture(t);
 for(let i=0;i<1030;i++)fs.writeFileSync(s.resolve('files/m'+i),i%2?'':'ok');
 const c=make();
 const sibling=make(false,true),third=make(false,true);
 for(const x of [c,sibling,third]){
  b.verify(x.path);
  for(const name of ['m1','m0'])assert.ok(fs.statSync(path.join(x.path,'payload/files',name)).nlink<=1000);
  assert.equal(fs.statSync(path.join(x.path,'payload/files/m1')).nlink,1);
 }
});

test('quarantined snapshot and links pointing outside the selected inventory stay isolated',t=>{
 const {make,folder,id}=fixture(t),a=make(true),c=make(),d=make();
 const excluded=new Set([a.name]),old=inode(payload(a));fs.writeFileSync(payload(a),'DIFFERENTtext');
 const p=optimize(folder,id,null,undefined,excluded);
 optimize(folder,id,p.stamp,undefined,excluded);
 assert.equal(inode(payload(a)),old);assert.equal(fs.readFileSync(payload(a),'utf8'),'DIFFERENTtext');
 assert.equal(inode(payload(c)),inode(payload(d)));assert.notEqual(inode(payload(c)),old);
});

test('off-device archive verifies before replacement and preserves a mismatched physical file',t=>{
 const {make,folder,id}=fixture(t),a=make(true),c=make(),d=make();
 const old=inode(payload(a));fs.writeFileSync(payload(a),'DIFFERENTtext');
 const p=optimize(folder,id),bad=[];
 const arch={stage(){},isolate(e){bad.push(e);},verify(){throw Error('archive failed');},check(){}};
 assert.throws(()=>optimize(folder,id,p.stamp,undefined,new Set(),arch),/archive failed/);
 assert.notEqual(inode(payload(c)),inode(payload(d)));assert.equal(bad.length,1);
 arch.verify=()=>{};optimize(folder,id,p.stamp,undefined,new Set(),arch);
 assert.equal(inode(payload(a)),old);assert.equal(fs.readFileSync(payload(a),'utf8'),'DIFFERENTtext');
 assert.equal(inode(payload(c)),inode(payload(d)));
});

test('automatic snapshot avoids copying corrupted historical bytes into a new restore point',t=>{
 const {make}=fixture(t),a=make(false);
 fs.writeFileSync(payload(a),'DIFFERENTtext');
 const c=make(false,true);b.verify(c.path);
 assert.equal(fs.readFileSync(payload(c),'utf8'),'distinct body');
 assert.equal(fs.readFileSync(payload(a),'utf8'),'DIFFERENTtext');
});
