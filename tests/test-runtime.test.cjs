const test=require('node:test'),assert=require('node:assert/strict'),fs=require('fs'),path=require('path'),os=require('os'),crypto=require('crypto');
const runtime=require('../lib/test-runtime.cjs'),{manifest}=require('../lib/runner-receipts.cjs'),{cleanRecipe}=require('../lib/tools-config.cjs');
const raw={id:'proof',name:'proof',command:'$node',args:['--test','tests/x.test.cjs'],metricStage:'test',testRuntime:'a'.repeat(64)};
test('only scoped offline owner test can declare runtime',()=>{
 assert.equal(cleanRecipe(raw).testRuntime,raw.testRuntime);
 for(const change of [{agentAllowed:true},{network:true},{command:'npm'},{evidenceClosedInputs:true},{testRuntime:'x'},{args:['--help']}])assert.throws(()=>cleanRecipe({...raw,...change}));
});
test('runtime snapshots preserve candidate, reject drift, collisions and mismatched dependencies',t=>{
 const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'pd-runtime-'));t.after(()=>fs.rmSync(tmp,{recursive:true,force:true}));
 const app=path.join(tmp,'app'),source=path.join(tmp,'source'),stage=path.join(tmp,'stage');
 for(const d of [app+'/lib',app+'/node_modules',source])fs.mkdirSync(d,{recursive:true});
 for(const d of [app,source])fs.writeFileSync(d+'/package-lock.json',JSON.stringify({packages:{'':{version:d},dep:{version:'1'}}}));
 fs.writeFileSync(app+'/node_modules/a.js','1');fs.writeFileSync(app+'/lib/SnapshotProof.exe','x');
 fs.writeFileSync(app+'/lib/SnapshotProof.exe.sha256',crypto.createHash('sha256').update('x').digest('hex'));
 const recipe={...raw,testRuntime:runtime.describe(app).pin},info=runtime.verify(recipe,source,app),before=manifest(source);
 fs.cpSync(source,stage,{recursive:true});
 assert.equal(runtime.stage(stage,before,info,app).length,before.length+3);
 assert.deepEqual(manifest(source),before);assert.throws(()=>runtime.stage(stage,before,info,app));
 fs.writeFileSync(app+'/node_modules/a.js','2');assert.throws(()=>runtime.verify(recipe,source,app));
 fs.writeFileSync(app+'/node_modules/a.js','1');fs.writeFileSync(source+'/package-lock.json','{"packages":{"":{}}}');assert.throws(()=>runtime.verify(recipe,source,app));
 fs.writeFileSync(app+'/lib/SnapshotProof.exe','y');assert.throws(()=>runtime.describe(app));
});
