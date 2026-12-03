const test=require('node:test'),assert=require('node:assert/strict');
const M=require('../lib/operation-metrics.cjs'),{summarize}=require('../lib/release-metrics.cjs');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {ReleaseMetricsStore}=require('../lib/release-metrics-store.cjs'),{Store,atomic}=require('../lib/store.cjs'),{digest}=require('../lib/backups.cjs');
const at=n=>new Date(Date.UTC(2026,0,1)+n*1000).toISOString();
const build=()=>({id:'b',status:'completed',createdAt:at(0),startedAt:at(2),finishedAt:at(10),stage:'build'});
const update=()=>({id:'u',state:'installed',createdAt:at(12),preparedAt:at(15),completedAt:at(30),applyAttempts:[{id:'a',verificationStartedAt:at(20),verificationFinishedAt:at(22),installerStartedAt:at(24),installerFinishedAt:at(28)}]});
test('build and update intervals replay exactly and leave unobserved gaps unknown',()=>{
 const r=M.snapshot({build:build(),update:update(),association:'installer-sha256'});
 assert.equal(r.wallMs,30000);assert.equal(r.activeMs,19000);assert.equal(r.waitOnlyMs,7000);assert.equal(r.unknownMs,4000);assert.equal(r.invalid.length,0);
 const replay=summarize(JSON.parse(JSON.stringify(r.input)));for(const key of ['wallMs','activeMs','waitOnlyMs','unknownMs','inputIdentity'])assert.equal(replay[key],r[key]);
 assert.equal(r.stages.build.activeMs,8000);assert.equal(r.stages.install.activeMs,4000);
});
test('unfinished and legacy operations never invent completed active intervals',()=>{
 assert.equal(M.snapshot({build:{...build(),finishedAt:undefined},at:at(50)}),null);
 assert.equal(M.snapshot({update:{...update(),completedAt:undefined}}),null);
 const b=M.snapshot({build:{...build(),status:'interrupted',finishedAt:undefined},at:at(20)});assert.equal(b.activeMs,2000);assert.equal(b.unknownMs,18000);
 const u=update();u.state='prepared';delete u.completedAt;u.applyAttempts=[{id:'a',verificationStartedAt:at(20)}];
 const r=M.snapshot({update:u,at:at(30)});assert.equal(r.activeMs,3000);assert.equal(r.waitOnlyMs,5000);assert.equal(r.unknownMs,10000);
});
test('verification retry and bounded attempts do not infer missing waits',()=>{
 const u=update();u.state='prepared';delete u.completedAt;u.applyAttempts=[{id:'a',verificationStartedAt:at(17),verificationFinishedAt:at(18)},{id:'b',verificationStartedAt:at(20),verificationFinishedAt:at(22)}];
 const r=M.snapshot({update:u,at:at(25)});assert.equal(r.activeMs,6000);assert.equal(r.waitOnlyMs,7000);assert.equal(r.unknownMs,0);
 u.metricsTruncated=true;const truncated=M.snapshot({update:u,at:at(25)});assert.equal(truncated.waitOnlyMs,5000);assert.equal(truncated.unknownMs,2000);
});
test('only physically matching installer artifacts produce an unambiguous build association',t=>{
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'desk-cycle-'));t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
 const s=new Store(path.join(home,'project'));s.create('Fixture');const metrics=new ReleaseMetricsStore(home),folder='files/builds/b';fs.mkdirSync(s.resolve(folder),{recursive:true});
 const name='ProjectDesk-Setup-3.0.17.exe';fs.writeFileSync(s.resolve(folder+'/'+name),'fixture installer');const sha=digest(s.resolve(folder+'/'+name));atomic(s.resolve(folder+'/candidate.json'),{installer:name,installerSha256:sha});
 metrics.record(s,{...build(),artifacts:folder},null);const u={...update(),installer:{sha256:sha}};assert.equal(metrics.cycle(u).association,'installer-sha256');
 metrics.record(s,{...build(),id:'duplicate',artifacts:folder},null);assert.equal(metrics.cycle(u).association,'ambiguous');assert.equal(metrics.cycle(u).coverage.build,false);
 assert.equal(metrics.cycle(update()).association,'none');
 fs.writeFileSync(s.resolve(folder+'/'+name),'changed');metrics.record(s,{...build(),id:'changed',artifacts:folder},null);assert.equal(metrics.records().find(r=>r.id==='changed').installerSha256,undefined);
});
test('index stays bounded and invalid oversized indexes are rejected',t=>{
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'desk-cycle-bounds-'));t.after(()=>fs.rmSync(home,{recursive:true,force:true}));const metrics=new ReleaseMetricsStore(home);
 for(let i=0;i<205;i++)metrics.record(null,{...build(),id:String(i)},null);
 assert.equal(metrics.records().length,200);assert.equal(metrics.records()[0].id,'5');
 fs.writeFileSync(metrics.file,' '.repeat(1024*1024+1));assert.throws(()=>metrics.records(),/limit/);
});
test('native timing write failure is nonfatal but ownership change still stops the helper',{skip:process.platform!=='win32'},t=>{
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'desk-helper-timing-'));t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
 const source=fs.readFileSync(path.join(__dirname,'../assets/update-helper.ps1'),'utf8'),fn=source.slice(source.indexOf('function RecordTime('),source.indexOf('function ServiceVersion'));
 const plan=path.join(home,'job.json'),script=path.join(home,'check.ps1');atomic(plan,{state:'installing',launchNonce:'fixture',applyAttempts:[{id:'a'}]});
 fs.mkdirSync(plan+'.metrics.tmp');
 fs.writeFileSync(script,"param([string]$planPath)\n$ErrorActionPreference='Stop'\n$job=[pscustomobject]@{launchNonce='fixture'}\n"+fn+"\nRecordTime 'installerFinishedAt'\n$current=Get-Content -LiteralPath $planPath -Raw | ConvertFrom-Json\nif ($current.applyAttempts[0].installerFinishedAt) { throw 'Failed write changed plan' }\n$job.launchNonce='changed'\n$blocked=$false\ntry { RecordTime 'installerStartedAt' } catch { $blocked=$true }\nif (!$blocked) { throw 'Ownership check was bypassed' }\nWrite-Output 'TIMING_FAULT_OK'\n");
 const output=require('node:child_process').execFileSync('powershell.exe',['-NoProfile','-ExecutionPolicy','Bypass','-File',script,plan],{encoding:'utf8',windowsHide:true});assert.match(output,/TIMING_FAULT_OK/);
});
