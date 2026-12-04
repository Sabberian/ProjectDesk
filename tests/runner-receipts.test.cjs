const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {RunnerReceipts,manifest}=require('../lib/runner-receipts.cjs');
test('recipe declarations never prove transitive dependency completeness',t=>{
 const root=fs.mkdtempSync(path.resolve(__dirname,'../.work/receipt-closure-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const receipts=new RunnerReceipts(root),input={projectId:'p',recipe:{id:'test'},source:[],environment:'env',log:'PASS',jobId:'job',exitCode:0};
 assert.equal(receipts.issue(input).inputClosure.complete,false);assert.equal(receipts.issue({...input,recipe:{id:'test',evidenceClosedInputs:true,network:true}}).inputClosure.complete,false);
 const closed={...input,recipe:{id:'test',evidenceClosedInputs:true}},r=receipts.issue(closed);assert.equal(r.inputClosure.complete,false);assert.equal(receipts.verify(r.id,closed).id,r.id);
 assert.throws(()=>receipts.verify(r.id,{...closed,recipe:{id:'test',evidenceClosedInputs:false}}),/устарел/);
});
test('Windows executable identity follows PATHEXT instead of a Unix shim',{skip:process.platform!=='win32'},t=>{
 const base=path.resolve(__dirname,'../.work'),root=fs.mkdtempSync(path.join(base,'executable-'));const originalPath=process.env.PATH,originalExtensions=process.env.PATHEXT;t.after(()=>{process.env.PATH=originalPath;if(originalExtensions===undefined)delete process.env.PATHEXT;else process.env.PATHEXT=originalExtensions;fs.rmSync(root,{recursive:true,force:true});});fs.writeFileSync(path.join(root,'fixture'),'Unix script');fs.writeFileSync(path.join(root,'fixture.cmd'),'Windows script');process.env.PATH=root;process.env.PATHEXT='.EXE;.CMD';assert.equal(require('../lib/runner-receipts.cjs').executable('fixture').file.toLowerCase(),path.join(root,'fixture.cmd').toLowerCase());
});
test('historical signed completeness keeps observed execution bindings but cannot authorize complete reuse',t=>{
 const root=fs.mkdtempSync(path.resolve(__dirname,'../.work/receipt-history-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const receipts=new RunnerReceipts(root),E=require('../lib/release-evidence.cjs'),input={projectId:'p',recipe:{id:'test',evidenceClosedInputs:true},source:[{path:'app.js',size:1,sha256:E.hash('source')}],environment:E.hash('env'),log:'PASS',jobId:'job',exitCode:0};
 const r=receipts.issue(input);r.inputClosure.complete=true;
 const file=path.join(root,r.id+'.json');fs.writeFileSync(file,JSON.stringify({receipt:r,signature:receipts.signature(r)}));
 const observed=receipts.verify(r.id,input);assert.equal(observed.id,r.id);
 const evidence=E.fromRunner(observed,{workId:'work',criteria:'test',paths:['files/app.js']},[{path:'files/out.bin',size:1,sha256:E.hash('out')}]);
 assert.equal(evidence.dependencyClosure.complete,false);assert.equal(E.requirements(evidence),'incomplete dependency closure');
 const old=structuredClone(evidence);old.dependencyClosure.complete=true;old.hash=E.manifestHash(old);
 assert.equal(E.assess(old,evidence).state,'unknown');assert.equal(E.assess(old,evidence).reusable,false);
 assert.throws(()=>receipts.verify(r.id,{...input,environment:E.hash('changed')}),/устарел/);
 r.inputClosure.source=[];fs.writeFileSync(file,JSON.stringify({receipt:r,signature:receipts.signature(r)}));assert.throws(()=>receipts.verify(r.id,input),/устарел/);
});
test('runner evidence is reusable only for unchanged source, recipe, environment and signed result',t=>{
 const base=path.resolve(__dirname,'../.work');fs.mkdirSync(base,{recursive:true});const root=fs.mkdtempSync(path.join(base,'receipts-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const source=path.join(root,'source');fs.mkdirSync(source);fs.writeFileSync(path.join(source,'lock.json'),'v1');
 const receipts=new RunnerReceipts(path.join(root,'private')),input={projectId:'p',recipe:{id:'test',command:'node',args:['test']},source:manifest(source),environment:'env-1',log:'PASS'};
 const receipt=receipts.issue({...input,jobId:'job',exitCode:0});assert.equal(receipts.verify(receipt.id,input).id,receipt.id);
 for(const change of [{projectId:'other'},{environment:'env-2'},{recipe:{...input.recipe,args:['other']}},{log:'made up'},{log:undefined},{log:null}])assert.throws(()=>receipts.verify(receipt.id,{...input,...change}),/устарел/);
 const missingLog={...input};delete missingLog.log;assert.throws(()=>receipts.verify(receipt.id,missingLog),/устарел/);assert.throws(()=>receipts.issue({...missingLog,jobId:'missing-log',exitCode:0}),/журнал/);
 fs.writeFileSync(path.join(source,'lock.json'),'v2');assert.throws(()=>receipts.verify(receipt.id,{...input,source:manifest(source)}),/устарел/);
 const file=path.join(root,'private',receipt.id+'.json'),saved=JSON.parse(fs.readFileSync(file));saved.receipt.sourceHash='0'.repeat(64);fs.writeFileSync(file,JSON.stringify(saved));assert.throws(()=>receipts.verify(receipt.id,input),/изменена/);
});

test('legacy evidence without output binding cannot be reused as a current receipt',t=>{
 const root=fs.mkdtempSync(path.resolve(__dirname,'../.work/receipt-legacy-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const receipts=new RunnerReceipts(root),input={projectId:'p',recipe:{id:'test'},source:[],environment:'env',log:'PASS'};
 const receipt=receipts.issue({...input,jobId:'job',exitCode:0});receipt.version=1;delete receipt.artifacts;
 fs.writeFileSync(path.join(root,receipt.id+'.json'),JSON.stringify({receipt,signature:receipts.signature(receipt)}));
 assert.throws(()=>receipts.verify(receipt.id,input),/устарел/);
});
