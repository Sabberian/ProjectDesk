const test=require('node:test'),assert=require('node:assert/strict'),{report}=require('../lib/work-timeline.cjs'),{summarize}=require('../lib/release-metrics.cjs');
const at=n=>new Date(Date.UTC(2026,0,1)+n*1000).toISOString(),sha='a'.repeat(64),work={id:'w',createdAt:at(0),completedAt:at(10),status:'done'};
const build={id:'b',projectId:'p',workId:'w',status:'completed',createdAt:at(2),startedAt:at(3),finishedAt:at(6),stage:'test',installerSha256:sha};
const update={id:'u',mode:'update',state:'installed',installer:{sha256:sha},createdAt:at(10),preparedAt:at(12),completedAt:at(20),applyAttempts:[{id:'a',verificationStartedAt:at(14),verificationFinishedAt:at(15),installerStartedAt:at(16),installerFinishedAt:at(19)}]};
const worker={id:'r',workId:'w',createdAt:at(6),timing:{version:1,intervals:[{id:'r-active',source:'orchestrator-job:r',kind:'interval',stage:'review',activity:'active',start:at(6),end:at(10)}]}};
const args=()=>({projectId:'p',work,workers:[worker],builds:[build],updates:[update],decisions:[{id:'d',workId:'w',status:'answered',answeredAt:at(1)}],at:at(30)});
test('one linked development cycle unions stages and replays decisions and late delivery',()=>{
 const r=report(args());assert.equal(r.wallMs,20000);assert.equal(r.activeMs,14000);assert.equal(r.waitOnlyMs,3000);assert.equal(r.unknownMs,3000);assert.equal(r.stages.test.activeMs,3000);assert.equal(r.stages.review.activeMs,4000);assert.equal(r.counts.manualInterventions.known,1);assert.equal(r.counts.manualInterventions.total,null);assert.equal(r.coverage.linkedUpdates,1);
 const replay=summarize(JSON.parse(JSON.stringify(r.input)));for(const k of ['wallMs','activeMs','waitOnlyMs','unknownMs','inputIdentity'])assert.equal(replay[k],r[k]);assert.deepEqual(r.invalid,[]);
 const duplicate=args();duplicate.decisions.push({...duplicate.decisions[0]});assert.equal(report(duplicate).counts.manualInterventions.known,1);
});
test('different project, missing work identity and ambiguous installers cannot join a release',()=>{
 const other=args();other.builds=[{...build,projectId:'other'}];let r=report(other);assert.equal(r.coverage.linkedBuilds,0);assert.equal(r.coverage.linkedUpdates,0);assert.equal(r.wallMs,10000);
 const ambiguous=args();ambiguous.builds.push({...build,id:'other',projectId:'other'});r=report(ambiguous);assert.equal(r.coverage.ambiguousUpdates,1);assert.equal(r.coverage.linkedUpdates,0);
 assert.equal(report({...args(),projectId:undefined}),null);assert.equal(report({...args(),work:{...work,completedAt:undefined}}),null);
});
test('rollback joins its original update, never a different work merely sharing old installer bytes',()=>{
 const input=args();input.updates.push({id:'rollback',mode:'rollback',originalJobId:'u',state:'installed',createdAt:at(21),preparedAt:at(22),completedAt:at(25),installer:{sha256:'b'.repeat(64)}});let r=report(input);assert.equal(r.coverage.linkedUpdates,2);assert.equal(r.wallMs,25000);
 input.updates[1].originalJobId='unrelated';input.updates[1].installer.sha256=sha;r=report(input);assert.equal(r.coverage.linkedUpdates,1);assert.equal(r.wallMs,20000);
});
test('event cap keeps discarded coverage explicit and old decisions outside window do not count',()=>{
 const input=args();input.decisions=Array.from({length:10010},(_,i)=>({id:String(i),workId:'w',status:'answered',answeredAt:at(1)}));input.decisions.push({id:'old',workId:'w',status:'answered',answeredAt:at(-1)});const r=report(input);assert.equal(r.input.events.length,10000);assert.ok(r.coverage.omittedEvents>0);assert.equal(r.coverage.outsideEvents,1);assert.equal(r.counts.manualInterventions.total,null);
});
