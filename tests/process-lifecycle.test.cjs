const test=require('node:test'),assert=require('node:assert/strict');
const {tree,remaining}=require('../lib/process-lifecycle.cjs');
test('owned tree includes descendants, excludes unrelated processes and checks recycled identities',()=>{
 const rows=[{pid:1,parentPid:0,createdAt:'a'},{pid:2,parentPid:1,createdAt:'b'},{pid:3,parentPid:2,createdAt:'c'},{pid:4,parentPid:0,createdAt:'d'}],owned=tree(rows,[1]);assert.deepEqual(owned.map(p=>p.pid),[1,2,3]);assert.deepEqual(remaining([{pid:1,createdAt:'recycled'},rows[2],rows[3]],owned),[rows[2]]);assert.throws(()=>remaining(rows,[{pid:1}]),/идентичности/);
});

test('review launch cannot supersede a cancelling worker before terminal proof',()=>{
 const {Reviews}=require('../lib/reviews.cjs');assert.equal(Reviews.prototype.jobActive.call({jobs:()=>[{id:'worker',status:'cancelling'}]},'project',{workerId:'worker'}),true);
});
