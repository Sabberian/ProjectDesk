const test=require('node:test'),assert=require('node:assert/strict'),{summarize}=require('../lib/process-memory.cjs');
test('memory attribution counts only owned descendants once and excludes measurement helper',()=>{
 const row=(pid,parentPid)=>({pid,parentPid,name:'fixture',workingSet:1048576,privateBytes:2*1048576});const result=summarize([row(1,0),row(2,1),row(3,2),row(4,0),row(5,1)],[1,2],[5]);assert.deepEqual(result.processes.map(p=>p.pid),[1,2,3]);assert.equal(result.workingSetMB,3);assert.equal(result.privateMB,6);assert.equal(summarize([row(2,99)],[99]).processes.length,0);
});
