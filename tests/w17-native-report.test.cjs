'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const work=require('../lib/work-test.cjs'),pack=require('../lib/native-pack-evidence.cjs');
const {cleanRecipe}=require('../lib/tools-config.cjs');
const {summarize}=require('../scripts/w17-native-report.cjs');
const source='files/work17-readonly-source/checkout';
const recipe=cleanRecipe({id:'rt101',name:'Native test',source,command:'$node',metricStage:'test',
  args:['scripts/w17-native-report.cjs','a'.repeat(64),'b'.repeat(64),'c'.repeat(64)],output:'.work/work17-report',
  timeoutSec:600,workspaceMB:640,outputMB:512,outputFiles:12000});
test('Rt only accepts the owner offline recipe in the full review scope',()=>{
 const groups=pack.requiredCases();
 const rows=[...new Set([recipe.args[0],'scripts/build-readonly-source.cjs','scripts/smoke-readonly-source.cjs',
  ...Object.values(groups).map(g=>g.path)])].map(path=>({path}));
 assert.throws(()=>work.validate(recipe,[source],rows),/source pin/);
 recipe.args[3]=require('../lib/runner-receipts.cjs').hash(rows);
 assert(work.validate(recipe,[source],rows));
 assert.throws(()=>work.validate(recipe,[source],rows.slice(1)));
 assert.throws(()=>work.validate(recipe,[source+'/tests'],rows));
 for(const patch of [{network:true},{local:true},{agentAllowed:true},{output:'dist'},{source:'files'},
  {args:[...recipe.args,'x']},{args:[recipe.args[0],'bad',recipe.args[2]]},{workspaceMB:641}]){
   assert(!work.targeted({...recipe,...patch}));
 }
});
test('Rt rejects missing, skipped or failed TAP cases before writing results',()=>{
 const file=[{path:'x',sha256:'c'.repeat(64)}],groups={one:{path:'x',cases:['one','two']}};
 const parse=s=>summarize(Buffer.from(s),file,groups);
 const good='ok 1 - one\n    ok 2 - two\n';
 assert.equal(parse(good).tests[0].cases.length,2);
 for(const bad of ['ok 1 - one\n',good+'not ok 3 - other',good+'ok 3 - other # SKIP',good+good,good+'Bail out!'])
  assert.throws(()=>parse(bad));
});
test('offline image pin mismatch stops before any file is transferred',t=>{
 const dir=fs.mkdtempSync(path.join(fs.realpathSync.native(require('node:os').tmpdir()),'pd-rt-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const img=path.join(dir,'work17-images',recipe.args[1]);
 fs.mkdirSync(img,{recursive:true});
 fs.writeFileSync(path.join(img,'ProjectDesk.exe'),'fixture');
 const stage=path.join(dir,'stage');
 assert.throws(()=>pack.stageTestImage({root:path.join(dir,'receipts')},stage,recipe,[]),/offline image pin/);
 assert(!fs.existsSync(stage));
});
test('Rt enforces the latest delivered decision, Rp requires submitted integration',()=>{
 const a=require('../lib/readonly-source-host.cjs').APPROVED;
 const d={workId:a.workId,id:'cf023937-ee99-4098-a6ac-5ea79723b1af',kind:'plan',status:'answered',
  response:{action:'approve'},specHash:a.combinedHash,answerDelivery:{status:'sent'}};
 const check=x=>work.assertDecision(a.workId,a.projectId,x,a);
 check(d);
 for(const bad of [{id:'old'},{revokedAt:'now'},{answerDelivery:{status:'unknown'}},{specHash:'old'}])
  assert.throws(()=>check({...d,...bad}),/approval/);
 const reviews={plan:()=>({workId:a.workId}),run:()=>({workId:a.workId,role:'integration',status:'running'}),
  scope:()=>[source],state:()=>({runs:[],findings:[]})};
 assert.throws(()=>pack.reviewProof(reviews,'fixture',a.workId,{baseline:'x'}),/integration review/);
});
test('Rt fails closed on changed proof companions, staged or captured image',t=>{
 const dir=fs.mkdtempSync(path.join(fs.realpathSync.native(require('node:os').tmpdir()),'pd-art-'));
 t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const cache=path.join(dir,'work17-images'),temp=path.join(cache,'pending'),folder=path.join(temp,'resources/app/lib');
 fs.mkdirSync(folder,{recursive:true});
 fs.writeFileSync(path.join(temp,'ProjectDesk.exe'),'fixture');
 const h=require('../lib/host-image-inputs.cjs');
 const names=[...Object.keys(h.pins),'DeskWriter.exe'];
 for(const n of names)fs.copyFileSync(path.join(__dirname,'../.work/work17-writer',n),path.join(folder,n));
 const rows=pack.tree(temp),hash=require('../lib/runner-receipts.cjs').hash,pin=hash(rows);
 for(const n of names){
  const key='resources/app/lib/'+n;
  assert.throws(()=>h.checkFiles(rows.filter(r=>r.path!==key),[]));
  assert.throws(()=>h.checkFiles(rows.map(r=>r.path===key?{...r,sha256:'bad'}:r),[]));
 }
 const stage=path.join(dir,'stage'),receipts={root:path.join(dir,'receipts')};
 fs.renameSync(temp,path.join(cache,pin));fs.mkdirSync(stage);
 const rt={...recipe,args:[recipe.args[0],pin,...recipe.args.slice(2)]};
 const out=path.join(stage,'dist/v'+require('../package.json').version+'/ProjectDesk-win32-x64');
 fs.mkdirSync(out,{recursive:true});fs.writeFileSync(path.join(out,'unexpected.bin'),'extra');
 assert.throws(()=>pack.stageTestImage(receipts,stage,rt,[]),/staged image pin/);
 assert.equal(hash(pack.tree(path.join(cache,pin))),pin);
 assert.throws(()=>pack.verifyTestOutput(path.dirname(out),rt,[]),/unexpected output/);
 fs.renameSync(out,path.join(dir,'image'));
 const capture=path.join(dir,'capture');fs.mkdirSync(capture);
 fs.renameSync(path.join(dir,'image'),path.join(capture,'image'));
 assert.throws(()=>pack.verifyTestOutput(capture,rt,[]),/offline image changed/);
});
test('host rejects replay of each required TAP case or proof marker even in a rehashed log',()=>{
 const names=Object.values(pack.requiredCases()).flatMap(s=>s.cases);
 assert.equal(names.length,65);
 const lines=names.map((name,i)=>'ok '+(i+1)+' - '+name);
 const verify=rows=>{
  const bytes=Buffer.from(rows.join('\r\n'));
  return pack.verifyTranscript(bytes,require('node:crypto').createHash('sha256').update(bytes).digest('hex'));
 };
 verify(lines);
 for(const name of names)assert.throws(()=>verify([...lines,'  ok 999 - '+name]),/duplicate TAP case/);
 assert.throws(()=>verify([...lines,'# W17 SDK fixture','# W17 SDK fixture']),/duplicate proof marker/);
 assert.throws(()=>verify(lines.slice(1)),/missing TAP case/);
});
test('Rt verifies actual VS instance, toolset and both executable paths before compilation',()=>{
 const {verifyTools}=require('../scripts/w17-native-report.cjs');
 const vs='C:/Program Files/Microsoft Visual Studio/2022/Community',version='14.43.34808';
 const bin=vs+'/VC/Tools/MSVC/'+version+'/bin/Hostx64/x64/';
 const args=[version,vs,'v143,host=x64,version='+version,bin+'cl.exe',bin+'link.exe'];
 verifyTools(...args);
 for(const [index,bad] of ['14.36.32532',vs+'2','v143,host=x64',bin+'other.exe',bin+'wrong.exe'].entries()){
  const copy=args.slice();copy[index]=bad;assert.throws(()=>verifyTools(...copy));
 }
});
test('Rt streams both channels on failure, cancellation, invalid TAP and overflow',async()=>{
 const {run}=require('../scripts/w17-native-report.cjs');
 async function child(script,{limit=100000,abort=false}={}){
  const events={stdout:[],stderr:[]},controller=new AbortController();
  const output=Object.fromEntries(Object.keys(events).map(k=>[k,{write(data){
   events[k].push(Buffer.from(data));if(abort)controller.abort();return true;
  }}]));
  const result=run(process.execPath,['-e',script],{...process.env,ELECTRON_RUN_AS_NODE:'1'},10000,{left:limit},controller.signal,output,true);
  return {events,result};
 }
 const fail=await child("process.stdout.write('a'.repeat(16000));process.stderr.write('b'.repeat(19000));process.exitCode=2");
 await assert.rejects(fail.result);
 assert.equal(Buffer.concat(fail.events.stdout).length,16000);
 assert.equal(Buffer.concat(fail.events.stderr).length,19000);
 const bad=await child("console.log('not ok 1 - case')");
 const tap=await bad.result;
 assert.throws(()=>summarize(tap,[],{}));assert.deepEqual(Buffer.concat(bad.events.stdout),tap);
 const over=await child("process.stdout.write('z'.repeat(1024))",{limit:128});
 await assert.rejects(over.result);assert.match(Buffer.concat(over.events.stderr).toString(),/incomplete output/);
 const cancel=await child("console.log('started');setTimeout(()=>{},5000)",{abort:true});
 await assert.rejects(cancel.result);assert.match(Buffer.concat(cancel.events.stdout).toString(),/started/);
});

test('Rt uses only system SDK discovery for MSBuild without mutating the parent',()=>{
 const {buildEnvironment}=require('../scripts/w17-native-report.cjs');
 const original=Object.freeze({MsBuildSdkReferenceDirectory:'private',MSBUILDMULTIPLATFORMSDKREFERENCEDIRECTORY:'other',TEMP:'isolated'});
 const env=buildEnvironment(original);
 assert.equal(env.MSBUILDSDKREFERENCEDIRECTORY,'C:\\Program Files (x86)\\Microsoft SDKs');
 assert.equal(env.MSBUILDMULTIPLATFORMSDKREFERENCEDIRECTORY,env.MSBUILDSDKREFERENCEDIRECTORY);
 assert(!('MsBuildSdkReferenceDirectory' in env));
 assert.equal(env.TEMP,'isolated');assert.equal(env.CMAKE_BUILD_PARALLEL_LEVEL,'1');
});
