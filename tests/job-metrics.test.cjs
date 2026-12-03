const test=require('node:test'),assert=require('node:assert/strict'),{observe,report}=require('../lib/job-metrics.cjs');
const at=n=>new Date(Date.UTC(2026,0,1)+n).toISOString(),work={id:'w',createdAt:at(0),status:'active'};
const job=()=>({id:'j',workId:'w',createdAt:at(0),status:'queued'});
const see=(j,n,sessionId='a')=>observe(j,{at:at(n),sessionId});
const read=(jobs,n,sessionId='a')=>report(work,jobs,{at:at(n),sessionId});
test('scheduler transitions measure wait and active once without counting repeated observations as jobs',()=>{
 const j=job();see(j,1000);see(j,2000);j.status='starting';see(j,3000);j.status='running';see(j,4000);j.status='done';see(j,8000);
 const r=read([j],10000);assert.equal(r.activeMs,5000);assert.equal(r.waitOnlyMs,2000);assert.equal(r.unknownMs,3000);assert.equal(r.counts.jobs.known,1);assert.equal(r.counts.jobs.total,null);assert.equal(j.timing.intervals.length,2);
});
test('restart never fills an unobserved gap with active time or waiting',()=>{
 const j=job();j.status='running';see(j,1000);see(j,3000);const restored=JSON.parse(JSON.stringify(j));restored.status='paused';see(restored,7000,'b');
 const r=read([restored],10000,'b');assert.equal(r.activeMs,2000);assert.equal(r.waitOnlyMs,3000);assert.equal(r.unknownMs,5000);
 assert.equal(read([j],10000,'b').activeMs,2000);
});
test('overlapping reviewers are unioned and missing historical observations stay unknown',()=>{
 const a=job(),b={...job(),id:'b',reviewId:'r'};a.status=b.status='running';see(a,1000);see(b,3000);
 const r=read([a,b,{...job(),id:'old'}],8000);assert.equal(r.activeMs,7000);assert.equal(r.stages.review.activeMs,5000);assert.equal(r.counts.jobs.known,3);assert.equal(r.unknownMs,1000);
});
test('bounded history reports truncation, terminal windows stop and serialized replay is deterministic',()=>{
 const j=job();for(let i=0;i<200;i++){j.status=i%2?'running':'queued';see(j,i*1000);}assert.equal(j.timing.intervals.length,96);assert.equal(j.timing.dropped,103);
 const finished={...work,status:'done',completedAt:at(200000),updatedAt:at(250000)},options={at:at(300000),sessionId:'a'};
 const first=report(finished,[j],options),second=report(finished,JSON.parse(JSON.stringify([j])),options);assert.deepEqual(first,second);assert.equal(first.wallMs,200000);assert.equal(first.coverage.droppedIntervals,103);assert.ok(first.unknownMs>0);
});
test('backwards clock does not create negative intervals or extend stale sessions',()=>{
 const j=job();see(j,5000);j.status='running';see(j,3000);const r=read([j],8000);assert.equal(r.invalid.length,0);assert.equal(r.activeMs,0);assert.equal(r.waitOnlyMs,0);assert.equal(r.unknownMs,8000);
});
test('legacy completed work without a completion timestamp has no fabricated cycle duration',()=>{
 assert.equal(report({...work,status:'done',updatedAt:at(1000)},[job()],{at:at(10000),sessionId:'a'}),null);
});
