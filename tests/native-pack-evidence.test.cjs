'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),{createHash,randomUUID}=require('node:crypto');
const {derive,envelope,tree,policy}=require('../lib/native-pack-evidence.cjs');
const {RunnerReceipts}=require('../lib/runner-receipts.cjs');
const sha=b=>createHash('sha256').update(b).digest('hex');
function temp(t){
  const base=path.resolve(__dirname,'../.work');fs.mkdirSync(base,{recursive:true});
  const dir=fs.mkdtempSync(path.join(base,'pack-unit-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));return dir;
}
test('only the validation tuple changes and M0 stays pending',()=>{
  const b=Buffer.alloc(80);b.write('MZ');b.writeUInt32LE(64,60);b.write('PE',64);b.writeUInt16LE(0x8664,68);
  const m={schema:1,protocol:1,version:'pdr-1.0.0',sha256:sha(b),windowsValidation:{status:'pending',receiptSha256:null}};
  const pending=Buffer.from(JSON.stringify(m,null,2)),id=sha('raw envelope');
  const passed=derive(b,pending,id);
  assert.deepEqual(JSON.parse(passed),{...m,windowsValidation:{status:'passed',receiptSha256:id}});
  assert.equal(pending.toString(),JSON.stringify(m,null,2));
  assert.throws(()=>derive(b,passed,id),/pending/);
  assert.throws(()=>derive(b,Buffer.from(JSON.stringify({...m,verified:true})),id),/schema/);
  assert.throws(()=>derive(b,pending,'yes'),/pending/);
  b[79]++;assert.throws(()=>derive(b,pending,id),/pending/);
});
test('receipt digest covers exact stored bytes and a forged signature fails',t=>{
  const dir=temp(t),store=new RunnerReceipts(dir);
  const r=store.issue({projectId:randomUUID(),jobId:randomUUID(),recipe:{id:'fixture'},source:[],environment:'test',exitCode:0,log:''});
  const file=path.join(dir,r.id+'.json'),bytes=fs.readFileSync(file);
  assert.equal(envelope(store,r.id,r),sha(bytes));
  fs.appendFileSync(file,' ');assert.notEqual(envelope(store,r.id,r),sha(bytes));
  fs.writeFileSync(file,JSON.stringify({receipt:r,signature:'0'.repeat(64)}));
  assert.throws(()=>envelope(store,r.id,r),/envelope/);
  assert.throws(()=>store.read(r.id));
});
test('runtime comparison strips only source build fields and preserves the entry check',()=>{
 const {verifyRuntimePackage}=require('../lib/native-pack-evidence.cjs');
 const pkg={name:'fixture',version:'1.0.0',main:'main.cjs',dependencies:{a:'1',b:'2'},type:'commonjs'};
 const bytes=value=>Buffer.from(JSON.stringify(value));
 const source=bytes({...pkg,private:true,scripts:{},devDependencies:{}});
 assert.deepEqual(verifyRuntimePackage(source,bytes({...pkg,dependencies:{b:'2',a:'1'}})),pkg);
 for(const change of [{private:true},{scripts:{}},{devDependencies:{}},{type:'module'},{dependencies:{a:'1'}}])
   assert.throws(()=>verifyRuntimePackage(source,bytes({...pkg,...change})),/package metadata/);
 const other=bytes({...pkg,main:'other.cjs'});
 assert.throws(()=>verifyRuntimePackage(other,other),/application entry/);
});
test('both candidate profiles reject missing and replaced MCP registration on first inspection',t=>{
 const {imageManifest}=require('../scripts/smoke-readonly-source.cjs');
 const files=['mcp.cjs','lib/role-tools.cjs','engine.cjs','lib/readonly-source-host.cjs',
  'main.cjs','desktop.cjs','ipc-methods.cjs','preload.cjs','lib/tools-config.cjs',
  'lib/builds.cjs','lib/native-pack-evidence.cjs','lib/build-evidence-store.cjs',
  'lib/runner-receipts.cjs','lib/readonly-source-reader.cjs','lib/readonly-source-paths.cjs',
  'lib/readonly-sources.cjs','lib/store.cjs','lib/sqlite-store.cjs','lib/codex.cjs',
  'lib/backups.cjs','lib/disk-space.cjs','lib/reviews.cjs','assets/runtime-sandbox-access.ps1'];
 for(const profile of ['host-only','pending-candidate'])for(const name of files)for(const missing of [true,false]){
   const dir=temp(t),app=path.join(dir,'resources/app');
   fs.mkdirSync(path.join(app,'lib'),{recursive:true});
   fs.writeFileSync(path.join(dir,'ProjectDesk.exe'),'fixture');
   for(const file of files){
     const bytes=fs.readFileSync(path.join(__dirname,'..',file));
     if(file===name){
       if(missing)continue;
       bytes[0]^=1;
     }
     fs.mkdirSync(path.dirname(path.join(app,file)),{recursive:true});
     fs.writeFileSync(path.join(app,file),bytes);
   }
   assert.throws(()=>imageManifest(dir,profile),
     {message:'READONLY_SOURCE_PACKAGE: image mismatch resources/app/'+name});
 }
});
test('hard links cannot enter a native snapshot',t=>{
  const dir=temp(t),file=path.join(dir,'a');fs.writeFileSync(file,'a');
  fs.linkSync(file,path.join(dir,'b'));assert.throws(()=>tree(dir),/link/);
});
test('no caller verified flag, arbitrary output or network',()=>{
  const r={source:'files/work17-readonly-source/checkout',output:'.work/work17-release',command:'$node',network:false,
    args:['scripts/pack.cjs','--work17-native-pack','{"verified":true}']};
  assert.throws(()=>policy(r),/schema/);
  assert.throws(()=>policy({...r,network:true}),/recipe/);
  assert.throws(()=>policy({...r,output:'../escape'}),/recipe/);
});
