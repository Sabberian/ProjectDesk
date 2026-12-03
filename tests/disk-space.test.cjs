const test=require('node:test'),assert=require('node:assert/strict');
const {assertSpace}=require('../lib/disk-space.cjs');
test('copy space uses available blocks, includes reserve and rejects before copying',()=>{
 const statfs=()=>({bavail:10n,bfree:1000n,bsize:1024n});
 assert.throws(()=>assertSpace(__dirname,10*1024,{statfs,reserve:1}),/Недостаточно места/);
 assert.deepEqual(assertSpace(__dirname,9*1024,{statfs,reserve:1024}),{available:10240,required:10240});
 assert.throws(()=>assertSpace(__dirname,-1,{statfs}),/Invalid/);
});
test('simultaneous checkpoints share one physical volume budget and one reserve',()=>{
 const {assertAllocations}=require('../lib/disk-space.cjs'),stat=()=>({dev:1}),statfs=()=>({bavail:10n,bsize:1024n});
 assert.throws(()=>assertAllocations([{path:__dirname,bytes:6000,label:'a'},{path:__dirname,bytes:6000,label:'b'}],{stat,statfs,reserve:0}),/всех контрольных/);
 const result=assertAllocations([{path:__dirname,bytes:4000,label:'a'},{path:__dirname,bytes:4000,label:'profile'}],{stat,statfs,reserve:1000});assert.equal(result.length,1);assert.equal(result[0].required,9000);assert.deepEqual(result[0].allocations,['a','profile']);
});
