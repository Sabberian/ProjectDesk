const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const {Store}=require('../lib/store.cjs'),{Builds}=require('../lib/builds.cjs'),{Codex}=require('../lib/codex.cjs'),{RunnerReceipts}=require('../lib/runner-receipts.cjs');
test('build execution persists a runner receipt for copied inputs and invalidates it after edits',async t=>{
 const base=path.resolve(__dirname,'../.work');fs.mkdirSync(base,{recursive:true});const root=fs.mkdtempSync(path.join(base,'build-receipt-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const s=new Store(path.join(root,'project'));s.create('Build receipt fixture');s.writeArtifact('files/code/test.cjs',"require('node:fs').mkdirSync('out');require('node:fs').writeFileSync('out/result.txt','OK');console.log('PASS');");
 // Unit transport only: execute a tiny fixture in its disposable stage. Native
 // sandbox confinement is tested separately; this test does not claim it.
 t.mock.method(Codex.prototype,'connect',async()=>({}));t.mock.method(Codex.prototype,'call',async function(method,p){assert.equal(method,'command/exec');assert.equal(this.cwd,p.cwd);const r=spawnSync(p.command[0],p.command.slice(1),{cwd:p.cwd,env:{...process.env,...p.env},encoding:'utf8',windowsHide:true});if(r.error)throw r.error;return {exitCode:r.status,stdout:r.stdout,stderr:r.stderr};});
 const builds=new Builds({binary:()=>process.execPath,nodePath:process.execPath,receipts:new RunnerReceipts(path.join(root,'private'))});t.mock.method(builds,'probe',async()=>true);
 const recipe={id:'test',name:'Test',command:'$node',args:['test.cjs'],source:'files/code',output:'out',timeoutSec:30,network:false};
 const result=await builds.start(s,recipe).done;assert.equal(result.status,'completed',result.error);assert.ok(result.receiptId);assert.equal(builds.verifyReceipt(s,recipe,result.receiptId).jobId,result.id);
 assert.equal(s.text(result.artifacts+'/result.txt'),'OK');
 fs.writeFileSync(s.resolve(result.artifacts+'/result.txt'),'modified after execution');assert.throws(()=>builds.verifyReceipt(s,recipe,result.receiptId),/устарел/);
 fs.writeFileSync(s.resolve(result.artifacts+'/result.txt'),'OK');assert.equal(builds.verifyReceipt(s,recipe,result.receiptId).id,result.receiptId);
 const jobFile=s.resolve('.builds/jobs/'+result.id+'.json'),originalJob=fs.readFileSync(jobFile,'utf8'),changedJob=JSON.parse(originalJob);changedJob.log='fabricated log';fs.writeFileSync(jobFile,JSON.stringify(changedJob));assert.throws(()=>builds.verifyReceipt(s,recipe,result.receiptId),/устарел/);fs.writeFileSync(jobFile,originalJob);
 fs.writeFileSync(s.resolve(result.artifacts+'/extra.txt'),'unexpected output');assert.throws(()=>builds.verifyReceipt(s,recipe,result.receiptId),/устарел/);fs.unlinkSync(s.resolve(result.artifacts+'/extra.txt'));
 s.writeArtifact('files/code/lock.json','changed dependency');assert.throws(()=>builds.verifyReceipt(s,recipe,result.receiptId),/устарел/);
});
test('invalid inputs fail before any sandbox or command is launched',async t=>{
 const base=path.resolve(__dirname,'../.work'),root=fs.mkdtempSync(path.join(base,'build-preflight-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const s=new Store(path.join(root,'p'));s.create('Preflight');let probes=0;
 const builds=new Builds({binary:()=>process.execPath,nodePath:process.execPath});t.mock.method(builds,'probe',async()=>{probes++;throw Error('must not launch');});
 const recipe={id:'test',name:'Test',command:'$node',source:'files/missing'};const missing=await builds.start(s,recipe).done;assert.equal(missing.status,'failed');assert.match(missing.error,/исходников/);assert.equal(probes,0);
 s.writeArtifact('files/code/input.txt','test');const noCommand=await builds.start(s,{...recipe,source:'files/code',command:path.join(root,'not-installed.exe')}).done;assert.equal(noCommand.status,'failed');assert.match(noCommand.error,/исполняемый/);assert.equal(probes,0);
});
test('artifact failures cannot issue a successful runner receipt',async t=>{
 const base=path.resolve(__dirname,'../.work'),root=fs.mkdtempSync(path.join(base,'build-artifact-failure-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const s=new Store(path.join(root,'p'));s.create('Artifact failure');s.writeArtifact('files/code/test.txt','input');
 t.mock.method(Codex.prototype,'connect',async()=>({}));t.mock.method(Codex.prototype,'call',async(method,p)=>{assert.equal(path.isAbsolute(p.command[0]),true);fs.mkdirSync(path.join(p.cwd,'out'));fs.writeFileSync(path.join(p.cwd,'out/result.txt'),'result');return {exitCode:0};});
 const receipts=new RunnerReceipts(path.join(root,'private')),builds=new Builds({binary:()=>process.execPath,nodePath:process.execPath,receipts});t.mock.method(builds,'probe',async()=>true);const resolve=s.resolve.bind(s);t.mock.method(s,'resolve',relative=>{if(relative?.startsWith('files/builds/'))throw Error('artifact destination failed');return resolve(relative);});
 const result=await builds.start(s,{id:'test',name:'Test',command:'$node',source:'files/code',output:'out'}).done;assert.equal(result.status,'failed');assert.match(result.error,/artifact destination/);assert.equal(result.receiptId,undefined);assert.deepEqual(fs.readdirSync(receipts.root),['key']);
});
test('full workspace and publication budgets reject before probe and recheck before command',async t=>{
 const root=fs.mkdtempSync(path.resolve(__dirname,'../.work/build-budget-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const s=new Store(path.join(root,'p'));s.create('Budget');s.writeArtifact('files/src/input.txt','x');
 const builds=new Builds({binary:()=>process.execPath,nodePath:process.execPath}),recipe={id:'budget',name:'Budget',command:'$node',source:'files/src',workspaceMB:4096};let probes=0,checks=0;
 t.mock.method(builds,'probe',async()=>{probes++;});
 t.mock.method(require('../lib/disk-space.cjs'),'assertAllocations',rows=>{checks++;assert.equal(rows.length,2);assert.ok(rows[0].bytes>=4096*1024**2);throw Error('insufficient workspace budget');});
 let result=await builds.start(s,recipe).done;assert.equal(result.status,'failed');assert.match(result.error,/workspace budget/);assert.equal(probes,0);
 t.mock.restoreAll();checks=0;t.mock.method(builds,'probe',async()=>{probes++;});t.mock.method(Codex.prototype,'connect',async()=>{throw Error('command connection must not happen');});
 t.mock.method(require('../lib/disk-space.cjs'),'assertAllocations',()=>{if(++checks===2)throw Error('space changed');return [];});
 result=await builds.start(s,recipe).done;assert.equal(probes,1);assert.equal(checks,2);assert.match(result.error,/space changed/);assert.equal(result.startedAt,undefined);
});
