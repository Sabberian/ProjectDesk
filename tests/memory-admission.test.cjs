const test=require('node:test'),assert=require('node:assert/strict');
const {status,validate,requirement}=require('../lib/memory-admission.cjs');
test('memory setting accepts inclusive device limits and rejects malformed values',()=>{
 for(const v of [500,4096,15884])assert.equal(validate(v,16384),v);
 for(const v of [499,15885,1000.5,'500',NaN,null])assert.throws(()=>validate(v,16384));
 assert.equal(status({totalMB:8192,freeMB:6000},15884).floorMB,7692);
});
test('memory preference cannot waive reservations or task demand',()=>{
 assert.equal(requirement(500,512,0),1536);
 assert.equal(requirement(4096,512,0),4096);
 assert.equal(requirement(4096,4096,1024),6144);
});
