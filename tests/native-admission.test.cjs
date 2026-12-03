const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {Store,json}=require('../lib/store.cjs'),{NativeAdmission,scopedManifest,timingBudget}=require('../lib/native-admission.cjs');
function fixture(t){const root=fs.mkdtempSync(path.join(os.tmpdir(),'desk-admission-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));const store=new Store(root);store.create('Native admission');fs.mkdirSync(store.resolve('files/source'),{recursive:true});fs.writeFileSync(store.resolve('files/source/input.bin'),Buffer.from([0,255,1,7]));return store;}
const at=n=>new Date(Date.UTC(2026,0,1)+n).toISOString();
test('native admission binds every binary byte and records failure before launch',t=>{
 const s=fixture(t),m=scopedManifest(s,['files/source']),a=new NativeAdmission(s,'build'),args={jobId:'job',operation:{id:'compile'},expected:m,actual:m,relay:{identity:'a'.repeat(64),ready:true},timeoutMs:10000};
 const accepted=a.admit(args);assert.equal(accepted.executionAllowed,false);assert.equal(accepted.status,'observed');assert.equal(json(s.resolve(accepted.manifest)).actual[0].size,4);
 fs.writeFileSync(s.resolve('files/source/input.bin'),Buffer.from([0,255,1,8]));let failed;try{a.admit({...args,actual:scopedManifest(s,['files/source'])});}catch(e){failed=e.admission;}
 assert.equal(failed.status,'blocked');assert.match(failed.reason,/Манифест/);assert.equal(json(s.resolve('.builds/admissions/'+failed.id+'.json')).status,'blocked');
 assert.throws(()=>a.admit({...args,relay:{identity:'a'.repeat(64),ready:false}}),/готовность/);
 assert.throws(()=>a.admit({...args,relay:{identity:'b'.repeat(64),expectedIdentity:'a'.repeat(64),ready:true}}),/Окружение/);
});
test('completed matching attempts calibrate timeout and progress without treating polling as progress',t=>{
 const s=fixture(t),m=scopedManifest(s,['files/source']),a=new NativeAdmission(s,'build'),args={jobId:'job',operation:{id:'compile'},expected:m,actual:m,relay:{identity:'a'.repeat(64),ready:true},timeoutMs:10000};
 const first=a.admit(args);assert.equal(first.budget.basis,'planned-cold-start');a.start(first,at(0));a.progress(first,at(1000));a.finish(first,'completed',at(4000));
 const measured=a.admit(args);assert.equal(measured.budget.durationMs,4000);assert.equal(measured.budget.maxProgressGapMs,3000);assert.equal(measured.budget.basis,'measured-comparable');
 assert.throws(()=>a.admit({...args,timeoutMs:4000}),/Бюджет/);assert.throws(()=>a.admit({...args,progressMs:3000}),/Бюджет/);
 const changed=a.admit({...args,operation:{id:'other'}});assert.equal(changed.budget.durationMs,null);
});
test('clock reversal and interrupted runs cannot establish a successful measured baseline',t=>{
 const s=fixture(t),m=scopedManifest(s,['files/source']),a=new NativeAdmission(s,'review'),args={jobId:'job',operation:{role:'code'},expected:m,actual:m,relay:{identity:'a'.repeat(64),ready:true},timeoutMs:10000};
 const r=a.admit(args);a.start(r,at(5000));a.progress(r,at(1000));a.finish(r,'completed',at(8000));assert.equal(a.history().length,0);
 const interrupted=a.admit(args);a.start(interrupted,at(0));a.finish(interrupted,'disconnected',at(1000));assert.equal(timingBudget(a.history(),interrupted.key,{timeoutMs:10000}).durationMs,null);
});
test('executor ceiling caps optional padding without blocking a repeat of a fitting command',()=>{
 const history=[{id:'measured',key:'k',status:'completed',durationMs:500000,maxProgressGapMs:500000}];
 const budget=timingBudget(history,'k',{timeoutMs:600000,hardLimitMs:600000});assert.equal(budget.requiredMs,600000);assert.equal(budget.sufficient,true);
 assert.equal(timingBudget(history,'k',{timeoutMs:500000,hardLimitMs:600000}).sufficient,false);
 history[0].durationMs=600001;assert.equal(timingBudget(history,'k',{timeoutMs:600000,hardLimitMs:600000}).sufficient,false);
});
