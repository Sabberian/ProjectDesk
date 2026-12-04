const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{createHash}=require('node:crypto');
const {digest}=require('../lib/backups.cjs');

test('checkpoint hashing reuses a bounded buffer and returns it after read errors',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'desk-hash-buffer-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const large=path.join(root,'large'),small=path.join(root,'small');
 const bytes=Buffer.alloc(2*1024*1024+17,73),short=Buffer.from('short');
 fs.writeFileSync(large,bytes);fs.writeFileSync(small,short);
 const expectedLarge=createHash('sha256').update(bytes).digest('hex'),expectedSmall=createHash('sha256').update(short).digest('hex');
 const originalRead=fs.readSync,originalClose=fs.closeSync,buffers=new Set();let failNext=false,closed=0;
 t.mock.method(fs,'readSync',(...args)=>{buffers.add(args[1]);if(failNext){failNext=false;throw Error('read-failure');}return originalRead(...args);});
 t.mock.method(fs,'closeSync',(...args)=>{closed++;return originalClose(...args);});
 assert.equal(digest(large),expectedLarge);
 for(let i=0;i<20;i++)assert.equal(digest(small),expectedSmall);
 failNext=true;assert.throws(()=>digest(small),/read-failure/);
 assert.equal(digest(large),expectedLarge);
 assert.equal(buffers.size,1);assert.equal([...buffers][0].length,1024*1024);assert.equal(closed,23);
});

test('nested digest calls never overwrite an in-use hash buffer',t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'desk-hash-nested-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const outer=path.join(root,'outer'),inner=path.join(root,'inner');fs.writeFileSync(outer,'outer');fs.writeFileSync(inner,'inner');
 const read=fs.readSync;let nested=false;
 t.mock.method(fs,'readSync',(...args)=>{const count=read(...args);if(!nested&&count){nested=true;assert.equal(digest(inner),createHash('sha256').update('inner').digest('hex'));}return count;});
 assert.equal(digest(outer),createHash('sha256').update('outer').digest('hex'));
});
