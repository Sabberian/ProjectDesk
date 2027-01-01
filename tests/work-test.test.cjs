const test=require('node:test'),assert=require('node:assert/strict');
const {validate}=require('../lib/work-test.cjs');
const recipe={source:'files/app',command:'$node',metricStage:'test',network:false,args:['--test','tests/math.test.cjs']};
const input=[{path:'tests/math.test.cjs'},{path:'lib/math.cjs'}],scope=input.map(f=>'files/app/'+f.path);
test('manual offline test admits only exact staged inputs in the reviewed work',()=>{
 assert.ok(validate(recipe,scope,input));
 assert.throws(()=>validate(recipe,scope.slice(0,1),input),/вне области/);
 assert.throws(()=>validate(recipe,scope,input.slice(1)),/отсутствует/);
 for(const change of [{network:true},{command:'powershell'},{local:true},{args:['--test','../tests/math.test.cjs']},{args:['-e','code']}]){
   assert.throws(()=>validate({...recipe,...change},scope,input),/изолированный/);
 }
});

test('offline ESM tests use the same staged path checks as CommonJS',()=>{
 const file='tests/ui-ux-evidence.test.mjs',r={...recipe,args:['--test',file]};
 const inputs=[{path:file}],paths=['files/app/'+file];
 assert.ok(validate(r,paths,inputs));
 for(const name of ['tests//a.test.mjs','tests/../a.test.mjs','tests/ui.js','tests/a.mjs','tests/*.test.mjs'])assert.throws(()=>validate({...r,args:['--test',name]},paths,inputs));
 assert.throws(()=>validate({...r,network:true},paths,inputs));
 assert.throws(()=>validate(r,[],inputs));
});
