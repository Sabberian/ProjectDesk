'use strict';
const assert = require('node:assert/strict');
const {evaluatePreflight,STEPS,ROLES,GUARDS} = require('../lib/release-preflight.cjs');
const H = 'a'.repeat(64), J = 'b'.repeat(64);
function fixture() {
  const x = {schemaVersion:2,mode:'synthetic',identity:'fixture-attempt/candidate-a/env-a/snapshot-1',facts:{}};
  const f = (key,value) => { x.facts[key] = {state:/^chain\.(?:(?:source|build|test|delivery|install)\.)?(?:inputPins|outputPins)$/.test(key)?'planned':'observed',kind:'synthetic',
    source:'fixture:'+key,identity:x.identity,value}; };
  ROLES.forEach(role => f('storage.'+role,{path:'fixture/'+role,volumeId:'volume-1',
    freeBytes:1000,requiredBytes:100,reserveBytes:100,accessible:true}));
  f('time',{durationMs:253431,overheadMs:58000,timeoutMs:400000,
    progressGapMs:30000,progressBudgetMs:60000});
  f('relay.expected',H); f('relay.actual',H); f('relay.ready',true);
  f('scope.paths',['files/candidate']);
  f('scope.limits',{maxPaths:40,maxFiles:5000,maxBytes:268435456});
  const manifest = [{path:'files/candidate/source.cjs',sha256:H,bytes:100,binary:false},
    {path:'files/candidate/asset.bin',sha256:J,bytes:200,binary:true}];
  f('manifest.expected',structuredClone(manifest)); f('manifest.actual',structuredClone(manifest));
  f('manifest.physicallyVerified',true); f('manifest.binaryManifestVerified',true);
  const executors = STEPS.map((s,i) => ({id:s+'-executor',tool:i===0?'artifact_copy':s+'_tool',versionHash:H}));
  f('chain.executors',executors); f('chain.buildRecipes',['fixture-recipe']);
  f('chain.selectedRecipe','fixture-recipe');
  const pin = i => [{id:'artifact-'+i,sha256:i%2?H:J}];
  f('chain.inputPins',pin(0)); f('chain.outputPins',pin(5));
  STEPS.forEach((s,i) => {
    f('chain.'+s+'.executor',structuredClone(executors[i]));
    for (const k of ['callableNow','authorizedNow','prerequisitesKnown','isolationVerified'])
      f('chain.'+s+'.'+k,true);
    f('chain.'+s+'.dependsOn',i?[STEPS[i-1]]:[]);
    f('chain.'+s+'.inputPins',pin(i)); f('chain.'+s+'.outputPins',pin(i+1));
  });
  GUARDS.forEach(g => f('guards.'+g,true));
  return x;
}
let passed=0;
const names=[], samples=[];
function check(name,fn) { fn(); passed++; names.push(name); }
const value = (x,k) => x.facts[k].value;
function denied(name,mutate,code,ref) {
  check(name,() => {
    const x=fixture(); mutate(x);
    const r=evaluatePreflight(x);
    assert.equal(r.status,'blocked',name);
    assert.equal(r.executionAllowed,false);
    assert.equal(r.liveReady,false);
    if (/recipes empty|120s less|relay mismatch|shared volume is not|historical NSIS|install authorizedNow|artifact_copy not registered/.test(name))
      samples.push({name,status:r.status,reasons:r.reasons,budgets:r.budgets,
        checks:r.checks.filter(c=>r.reasons.some(v=>v.ref===c.ref))});
    if(code) assert.ok(r.reasons.some(v=>v.code===code&&(!ref||v.ref===ref)),
      name+': '+JSON.stringify(r.reasons));
  });
}
check('synthetic ready is not live readiness or permission',() => {
  const r=evaluatePreflight(fixture());
  assert.equal(r.status,'ready'); assert.equal(r.basis,'synthetic');
  assert.equal(r.liveReady,false); assert.equal(r.executionAllowed,false);
  assert.equal(r.budgets[0].minimumBytes,500);
});
check('supplied current measurements also cannot issue execution permission',() => {
  const x=fixture(); x.mode='measured';
  Object.values(x.facts).forEach(f=>f.kind=f.state==='planned'?'plan':'current');
  const r=evaluatePreflight(x);
  assert.equal(r.status,'ready'); assert.equal(r.executionAllowed,false); assert.equal(r.liveReady,false);
});
for (const key of Object.keys(fixture().facts)) {
  denied('missing '+key,x=>delete x.facts[key],'MISSING_FACT',key);
  denied('unknown '+key,x=>x.facts[key].state='unknown','UNKNOWN_FACT',key);
  denied('state invalid '+key,x=>x.facts[key].state='historic','INVALID_FACT_STATE',key);
  denied('no provenance '+key,x=>x.facts[key].source='','MISSING_PROVENANCE',key);
  denied('stale identity '+key,x=>x.facts[key].identity='old','IDENTITY_MISMATCH',key);
  denied('historical '+key,x=>x.facts[key].kind='historical','NONCURRENT_FACT',key);
  denied('malformed value '+key,x=>x.facts[key].value=null,'INVALID_FACT_VALUE',key);
}
for (const role of ROLES) {
  denied(role+' inaccessible',x=>value(x,'storage.'+role).accessible=false,'PATH_INACCESSIBLE');
  denied(role+' exhausted',x=>value(x,'storage.'+role).freeBytes=0,'DISK_BUDGET');
  for(const field of ['freeBytes','requiredBytes','reserveBytes'])
    for(const bad of [-1,NaN,Infinity,-Infinity,'100',null,1.5,Number.MAX_SAFE_INTEGER+1])
      denied(role+' '+field+' invalid '+String(bad),x=>value(x,'storage.'+role)[field]=bad,'INVALID_FACT_VALUE');
}
denied('shared volume is not counted four times',x=>{
  ROLES.forEach(r=>value(x,'storage.'+r).freeBytes=499);
},'DISK_BUDGET');
check('exact shared volume boundary accepted',()=>{
  const x=fixture(); ROLES.forEach(r=>value(x,'storage.'+r).freeBytes=500);
  assert.equal(evaluatePreflight(x).status,'ready');
});
check('distinct physical volumes have separate budgets',()=>{
  const x=fixture(); ROLES.forEach(r=>Object.assign(value(x,'storage.'+r),{volumeId:r,freeBytes:200}));
  assert.equal(evaluatePreflight(x).status,'ready');
  assert.equal(evaluatePreflight(x).budgets.length,5);
});
denied('sum overflow',x=>value(x,'storage.disk').requiredBytes=Number.MAX_SAFE_INTEGER,'BUDGET_OVERFLOW');
for(const field of ['durationMs','overheadMs','timeoutMs','progressGapMs','progressBudgetMs'])
  for(const bad of [-1,NaN,Infinity,-Infinity,'400000',null,0.5,Number.MAX_SAFE_INTEGER+1])
    denied('time '+field+' invalid '+String(bad),x=>value(x,'time')[field]=bad,'INVALID_FACT_VALUE');
denied('120s less than measured 253s suite envelope',x=>value(x,'time').timeoutMs=120000,'TIMEOUT_BUDGET');
denied('zero duration not a measurement',x=>value(x,'time').durationMs=0,'INVALID_FACT_VALUE');
denied('timeout sum overflow',x=>value(x,'time').durationMs=Number.MAX_SAFE_INTEGER,'BUDGET_OVERFLOW');
denied('progress silence budget too small',x=>value(x,'time').progressBudgetMs=29999,'PROGRESS_BUDGET');
denied('progress budget larger than total timeout',x=>value(x,'time').progressBudgetMs=400001,'PROGRESS_BUDGET');
denied('relay mismatch',x=>x.facts['relay.actual'].value=J,'RELAY_IDENTITY_MISMATCH');
denied('relay not ready',x=>x.facts['relay.ready'].value=false,'RELAY_NOT_READY');
denied('scope overflow',x=>value(x,'scope.limits').maxPaths=0,'INVALID_FACT_VALUE');
denied('scope count exceeds limit',x=>{
  x.facts['scope.paths'].value.push('files/extra'); value(x,'scope.limits').maxPaths=1;
},'SCOPE_LIMIT');
denied('staging byte limit',x=>value(x,'scope.limits').maxBytes=299,'STAGING_LIMIT');
denied('staging file limit',x=>value(x,'scope.limits').maxFiles=1,'STAGING_LIMIT');
denied('scope sibling prefix escape',x=>x.facts['scope.paths'].value=['files/candid'],'SCOPE_MISMATCH');
for(const path of ['../secret','/absolute','C:/x','files/../x','files//x','files/x.',
  'files/x ','files/CON','files/x:ads','files\\escape']) {
  denied('invalid manifest path '+path,x=>value(x,'manifest.actual')[0].path=path,'INVALID_FACT_VALUE');
}
denied('case alias duplicates',x=>value(x,'manifest.actual').push({
  ...value(x,'manifest.actual')[0],path:'FILES/CANDIDATE/SOURCE.CJS'}),'INVALID_FACT_VALUE');
denied('manifest missing item',x=>value(x,'manifest.actual').pop(),'MANIFEST_MISMATCH');
denied('manifest hash mismatch',x=>value(x,'manifest.actual')[0].sha256=J,'MANIFEST_MISMATCH');
denied('manifest size mismatch',x=>value(x,'manifest.actual')[0].bytes++,'MANIFEST_MISMATCH');
denied('binary cannot disappear from review',x=>value(x,'manifest.actual')[1].binary=false,'MANIFEST_MISMATCH');
denied('physical verification absent',x=>x.facts['manifest.physicallyVerified'].value=false,'MANIFEST_NOT_VERIFIED');
denied('binary manifest unverified',x=>x.facts['manifest.binaryManifestVerified'].value=false,'BINARY_MANIFEST_NOT_VERIFIED');
denied('recipes empty and artifact_copy unregistered',x=>{
  x.facts['chain.buildRecipes'].value=[];
  x.facts['chain.executors'].value=value(x,'chain.executors').filter(e=>e.tool!=='artifact_copy');
},'NO_BUILD_RECIPES');
denied('artifact_copy not registered',x=>value(x,'chain.executors').shift(),'EXECUTOR_UNREGISTERED');
denied('different recipe',x=>x.facts['chain.selectedRecipe'].value='absent','RECIPE_UNAVAILABLE');
for(const step of STEPS) {
  for(const [field,code] of [['callableNow','EXECUTOR_NOT_CALLABLE'],
      ['authorizedNow','ACTION_NOT_AUTHORIZED'],['prerequisitesKnown','PREREQUISITES_UNKNOWN'],
      ['isolationVerified','ISOLATION_UNVERIFIED']])
    denied(step+' '+field,x=>x.facts['chain.'+step+'.'+field].value=false,code);
  denied(step+' wrong executor version',x=>value(x,'chain.'+step+'.executor').versionHash=J,'EXECUTOR_UNREGISTERED');
  denied(step+' input mismatch',x=>value(x,'chain.'+step+'.inputPins')[0].sha256='c'.repeat(64),'INPUT_PIN_MISMATCH');
  denied(step+' dependency mismatch',x=>x.facts['chain.'+step+'.dependsOn'].value=['install'],'DEPENDENCY_MISMATCH');
}
denied('output contract mismatch',x=>value(x,'chain.outputPins')[0].sha256=J,'OUTPUT_PIN_MISMATCH');
denied('historical NSIS receipt cannot grant callableNow',x=>{
  x.facts['chain.install.callableNow']={state:'observed',kind:'historical',identity:x.identity,
    source:'NSIS-3.0.2-success-receipt',value:true};
},'NONCURRENT_FACT');
denied('approval does not provide missing tool',x=>{
  x.facts['chain.install.authorizedNow'].value=true; x.facts['chain.install.callableNow'].value=false;
},'EXECUTOR_NOT_CALLABLE');
for(const g of GUARDS) denied('guard '+g,x=>x.facts['guards.'+g].value=false,'GUARD_UNVERIFIED');
check('determinism, frozen inputs and detached receipt',()=>{
  const x=fixture(), before=structuredClone(x);
  const freeze=o=>{if(o&&typeof o==='object'){Object.values(o).forEach(freeze);Object.freeze(o);}};
  freeze(x);
  const a=evaluatePreflight(x),b=evaluatePreflight(x);
  assert.deepEqual(a,b);assert.deepEqual(x,before);
  a.checks.find(c=>c.ref==='storage.disk').value.requiredBytes=0;
  assert.equal(value(x,'storage.disk').requiredBytes,100);
  assert.deepEqual(evaluatePreflight(x),b);
});
for(const bad of [null,undefined,[],true,42,'',()=>{},new Date(),Object.create({})]) {
  check('invalid top-level '+typeof bad,()=>assert.equal(evaluatePreflight(bad).status,'blocked'));
}
check('cycle/accessor/sparse fail closed without evaluation',()=>{
  const cyclic=fixture();cyclic.loop=cyclic;
  assert.equal(evaluatePreflight(cyclic).reasons[0].code,'INVALID_INPUT');
  const getter=fixture();Object.defineProperty(getter,'payload',{get(){throw Error('must not read');}});
  assert.equal(evaluatePreflight(getter).reasons[0].code,'INVALID_INPUT');
  const sparse=fixture();value(sparse,'manifest.actual').length=3;
  assert.equal(evaluatePreflight(sparse).reasons[0].code,'INVALID_INPUT');
});
check('no dispatch callbacks are accepted or invoked',()=>{
  const x=fixture();let calls=0;x.dispatch=()=>calls++;
  assert.equal(evaluatePreflight(x).status,'blocked');assert.equal(calls,0);
});
denied('bad schema',x=>x.schemaVersion=1,'INVALID_SCHEMA');
denied('no identity',x=>x.identity='','INVALID_IDENTITY');
denied('unknown mode',x=>x.mode='live','INVALID_MODE');
check('sparse array with compensating property is invalid',()=>{
  const x=fixture(); const a=value(x,'manifest.actual');delete a[0];a.extra={};
  assert.equal(evaluatePreflight(x).reasons[0].code,'INVALID_INPUT');
});
check('deep malformed input fails without recursion overflow',()=>{
  const x=fixture();let p=x;for(let i=0;i<100;i++){p.deep={};p=p.deep;}
  assert.equal(evaluatePreflight(x).reasons[0].code,'INVALID_INPUT');
});
check('manifest and pin set order is irrelevant',()=>{
  const x=fixture();value(x,'manifest.actual').reverse();
  assert.equal(evaluatePreflight(x).status,'ready');
});
check('zero overhead and allocations are explicit values',()=>{
  const x=fixture();ROLES.forEach(r=>Object.assign(value(x,'storage.'+r),
    {freeBytes:0,requiredBytes:0,reserveBytes:0}));
  value(x,'time').overheadMs=0;
  assert.equal(evaluatePreflight(x).status,'ready');
});
denied('missing budget cannot default to zero',x=>delete value(x,'storage.temp').requiredBytes,'INVALID_FACT_VALUE');
denied('registry duplicate IDs',x=>value(x,'chain.executors').push({...value(x,'chain.executors')[0]}),'INVALID_FACT_VALUE');
denied('unsafe manifest bytes',x=>value(x,'manifest.actual')[0].bytes=Infinity,'INVALID_FACT_VALUE');
denied('invalid hash',x=>value(x,'manifest.actual')[0].sha256='hash','INVALID_FACT_VALUE');
denied('empty manifest',x=>x.facts['manifest.actual'].value=[],'INVALID_FACT_VALUE');
denied('empty pins',x=>x.facts['chain.install.inputPins'].value=[],'INVALID_FACT_VALUE');
denied('synthetic claims in measured mode',x=>x.mode='measured','NONCURRENT_FACT');

check('hidden timeout cannot disappear during receipt cloning',()=>{
 const x=fixture();Object.defineProperty(value(x,'time'),'timeoutMs',{value:1,enumerable:false});
 assert.equal(evaluatePreflight(x).reasons[0].code,'INVALID_INPUT');
});
check('hidden manifest path fails closed without throwing',()=>{
 const x=fixture();Object.defineProperty(value(x,'manifest.actual')[0],'path',{enumerable:false});
 assert.equal(evaluatePreflight(x).reasons[0].code,'INVALID_INPUT');
});
check('shared DAG has bounded validation work and is rejected before cloning',()=>{
 const x=fixture();let branch={leaf:true};for(let i=0;i<20;i++)branch={left:branch,right:branch};x.extra=branch;
 const original=Object.getOwnPropertyDescriptor;let visits=0;
 Object.getOwnPropertyDescriptor=(...args)=>{visits++;return original(...args);};
 try{assert.equal(evaluatePreflight(x).reasons[0].code,'INVALID_INPUT');assert.ok(visits<5000);}finally{Object.getOwnPropertyDescriptor=original;}
});
check('large unique input tree respects the total traversal budget',()=>{
 const x=fixture();x.extra=Array.from({length:100001},(_,i)=>i);
 assert.equal(evaluatePreflight(x).reasons[0].code,'INVALID_INPUT');
});
check('input string budget prevents oversized receipt allocation',()=>{
 const x=fixture();x.extra='x'.repeat(4*1024*1024+1);assert.equal(evaluatePreflight(x).reasons[0].code,'INVALID_INPUT');
});
function plannedAttempt(){const x=fixture();x.mode='measured';for(const f of Object.values(x.facts)){f.kind=f.state==='planned'?'plan':'current';if(f.state==='planned')for(const pin of f.value)pin.sha256=null;}return x;}
function observedBuild(x,sha=H){const f=(ref,value)=>x.facts[ref]={state:'observed',kind:'current',source:'fixture:verified-build',identity:x.identity,value};f('artifact.build.outputPins',[{id:'artifact-2',sha256:sha}]);f('artifact.build.verified',true);}
check('future output stays planned with an explicitly unknown content hash',()=>{
 const r=evaluatePreflight(plannedAttempt());assert.equal(r.status,'ready');assert.equal(r.basis,'supplied-plan-and-measurements');
 assert.equal(r.checks.find(c=>c.ref==='chain.build.outputPins').status,'planned');
 assert.equal(r.checks.find(c=>c.ref==='chain.build.outputPins').value[0].sha256,null);
 assert.equal(r.checks.find(c=>c.ref==='artifact.build.outputPins').status,'not-produced');
 assert.equal(r.executionAllowed,false);assert.equal(r.liveReady,false);
});
check('observed artifacts are separate from plan continuity and still cannot issue a permit',()=>{
 const x=plannedAttempt();observedBuild(x);const r=evaluatePreflight(x);assert.equal(r.status,'ready');
 assert.equal(r.checks.find(c=>c.ref==='artifact.build.outputPins').status,'observed');
 assert.equal(r.checks.find(c=>c.ref==='artifact.build.outputPins').value[0].sha256,H);
 assert.equal(r.checks.find(c=>c.ref==='chain.build.outputPins').status,'planned');assert.equal(r.executionAllowed,false);
});
check('a declared future plan cannot masquerade as an observed measurement',()=>{
 const x=plannedAttempt();x.facts['chain.build.outputPins'].state='observed';x.facts['chain.build.outputPins'].kind='current';
 assert.ok(evaluatePreflight(x).reasons.some(r=>r.code==='INVALID_FACT_STATE'&&r.ref==='chain.build.outputPins'));
});
check('actual artifact mismatch rejects a known planned hash',()=>{
 const x=fixture();x.mode='measured';for(const f of Object.values(x.facts))f.kind=f.state==='planned'?'plan':'current';observedBuild(x,H);
 assert.ok(evaluatePreflight(x).reasons.some(r=>r.code==='ARTIFACT_PLAN_MISMATCH'));
});
check('actual artifact IDs must match the complete planned output set',()=>{
 const x=plannedAttempt();observedBuild(x);value(x,'artifact.build.outputPins')[0].id='foreign-output';
 assert.ok(evaluatePreflight(x).reasons.some(r=>r.code==='ARTIFACT_PLAN_MISMATCH'));
});
check('claimed artifact observations require a current verification fact',()=>{
 const x=plannedAttempt();observedBuild(x);delete x.facts['artifact.build.verified'];
 assert.ok(evaluatePreflight(x).reasons.some(r=>r.code==='MISSING_FACT'&&r.ref==='artifact.build.verified'));
});
check('unknown or false artifact evidence does not become a measurement',()=>{
 const x=plannedAttempt();observedBuild(x);x.facts['artifact.build.outputPins'].state='unknown';
 assert.ok(evaluatePreflight(x).reasons.some(r=>r.code==='UNKNOWN_FACT'));
 x.facts['artifact.build.outputPins'].state='observed';x.facts['artifact.build.verified'].value=false;
 assert.ok(evaluatePreflight(x).reasons.some(r=>r.code==='ARTIFACT_NOT_VERIFIED'));
});

console.log(JSON.stringify({suite:'P1 pure fixtures',passed,failed:0,
  scope:'synthetic only; no runtime/build/install/integration evidence',cases:names,samples}));
