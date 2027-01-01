const test=require('node:test'),assert=require('node:assert/strict'),{summarize}=require('../lib/process-memory.cjs');
test('memory attribution counts only owned descendants once and excludes measurement helper',()=>{
 const row=(pid,parentPid)=>({pid,parentPid,name:'fixture',workingSet:1048576,privateBytes:2*1048576});const result=summarize([row(1,0),row(2,1),row(3,2),row(4,0),row(5,1)],[1,2],[5]);assert.deepEqual(result.processes.map(p=>p.pid),[1,2,3]);assert.equal(result.workingSetMB,3);assert.equal(result.privateMB,6);assert.equal(summarize([row(2,99)],[99]).processes.length,0);
});

for(const count of [0,1,3])test('memory covers desktop and '+count+' verified clients, rejects foreign and recycled links',()=>{
 const row=(pid,parentPid,createdAt=pid)=>({pid,parentPid,createdAt,isDesk:pid===2,workingSet:1048576,privateBytes:2097152});
 const clients=Array.from({length:count},(_,i)=>10+i);
 const rows=[row(1,0),row(2,1),row(3,2),row(4,0),row(5,1,0.5),row(6,4),...clients.flatMap(id=>[row(id,1),row(id+20,id)])];
 const result=summarize(rows,[1],[],{ui:[2,4],agents:clients});
 assert.equal(result.workingSetMB,3+count*2);
 assert.equal(result.breakdown.ui.workingSetMB,2);
 assert.equal(result.breakdown.agents.workingSetMB,count);
 assert.equal(result.breakdown.tools.workingSetMB,count);
 assert.equal(result.breakdown.service.workingSetMB,1);
});

test('detached validated relay includes only its own client and tools once',()=>{
 const row=(pid,parentPid,name,isRelay=false)=>({pid,parentPid,name,isRelay,workingSet:1048576,privateBytes:1048576});
 const result=summarize([row(1,0,'Desk'),row(2,99,'package-relay.exe',true),row(3,2,'codex.exe'),row(4,3,'tool'),row(5,99,'codex.exe'),row(6,5,'node.exe')],[1],[],{agents:[2]});
 assert.equal(result.workingSetMB,4);assert.equal(result.breakdown.agents.workingSetMB,2);
 assert.equal(result.breakdown.tools.workingSetMB,1);
});

test('session ownership follows observed start time and ends when PID is reused',()=>{
 const now=Date.now(),child={pid:32,deskSession:{id:'session',launchStarted:now-10,launchEnded:now+10}};
 const sample=(pid,parentPid,dt)=>({pid,parentPid,name:'tool',createdAt:new Date(now+dt).toISOString(),workingSet:100,privateBytes:100});
 const run=dt=>summarize([sample(32,0,dt),sample(33,32,1)],[],[],{agents:[child]}).processes;
 assert.deepEqual(run(0).map(p=>p.sessionId),['session','session']);assert.equal(run(2000).length,0);
});

test('detached hosts have stable independent tree identifiers, including children but excluding other Codex',()=>{
 const row=(pid,parentPid,isRelay=false)=>({pid,parentPid,name:'codex.exe',isRelay,createdAt:new Date(1000+pid).toISOString(),workingSet:100,privateBytes:100});
 const result=summarize([row(1,0,true),row(2,1),row(3,0,true),row(4,3),row(5,0)],[]).processes;
 const id=pid=>result.find(x=>x.pid===pid)?.sessionId;
 assert.match(id(1),/^relay-/);assert.equal(id(1),id(2));assert.equal(id(3),id(4));assert.notEqual(id(1),id(3));assert.equal(id(5),undefined);
});
