const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const resources=require('../lib/native-update-resources.cjs');
test('expanded native payload and TEMP share a volume budget and are remeasured before use',t=>{
 const sizes={schema:1,targetBytes:100,rollbackBytes:60},job={mode:'update',appExe:path.join(__dirname,'app.exe'),nativeResources:sizes};
 assert.deepEqual(resources.allocations(job,__dirname).map(x=>x.bytes),[100,100]);assert.deepEqual(resources.allocations({...job,mode:'rollback'},__dirname).map(x=>x.bytes),[60,60]);
 let free=BigInt(64*1024**2+199);t.mock.method(fs,'statfsSync',()=>({bavail:free,bsize:1n}));t.mock.method(fs,'statSync',()=>({dev:1}));assert.throws(()=>resources.check(job),/Недостаточно места/);
 free=BigInt(64*1024**2+200);const check=resources.check(job);assert.equal(check.coverage,'declared-payload');assert.equal(check.volumes[0].required,64*1024**2+200);
 free=0n;assert.throws(()=>resources.check(job),/Недостаточно места/);
 assert.equal(resources.check({appExe:job.appExe}).coverage,'legacy-unknown');
 for(const value of [null,{...sizes,targetBytes:-1},{...sizes,targetBytes:9*1024**3},{...sizes,extra:true}])assert.throws(()=>resources.validate(value),/размер/);
});
