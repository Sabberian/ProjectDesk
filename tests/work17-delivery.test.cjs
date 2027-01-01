'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {versionOnly,requirePass}=require('../scripts/work17-delivery.cjs');
const buf=o=>Buffer.from(JSON.stringify(o,null,2));
const obj={name:'project-desk',version:'3.0.101'};
test('only application and root lock version change',()=>{
 const lock={...obj,packages:{'':obj,dep:{version:'1.0.0'}}};
 const updated=JSON.parse(versionOnly(buf(lock),'package-lock.json'));
 assert.deepEqual(updated,{...lock,version:'3.0.102',packages:{...lock.packages,'':{...obj,version:'3.0.102'}}});
 assert.deepEqual(JSON.parse(versionOnly(buf(obj),'package.json')),{...obj,version:'3.0.102'});
});
test('reject unrelated files, stale versions, ambiguous dependency rewrite',()=>{
 for(const [data,file] of [[obj,'engine.cjs'],[{...obj,version:'3.0.100'},'package.json'],[{...obj,packages:{'':obj,dep:obj}},'package-lock.json']])
  assert.throws(()=>versionOnly(buf(data),file));
});
test('current three reviews and verified R1 required',()=>{
 const roles=['requirements','code','integration'];
 const runs=roles.map(id=>({id,status:'submitted',verdict:'pass',checks:[{status:'pass'}],baseline:'current',
 evidence:[{kind:'execution',receiptId:'r1',verifiedAtSubmission:true,exitCode:0}]}));
 const acceptance={hash:'current',reviewIds:roles,history:{checkedReceipts:['r1']}};
 const verify=(active=false)=>requirePass('p',{latest:(_,w,r)=>runs.find(x=>x.id===r),jobActive:()=>active},acceptance,'current','r1');
 verify();
 assert.throws(()=>verify(true));
 for(const row of runs){
  for(const [key,value] of [['baseline','old'],['verdict','blocked'],['checks',[]],['status','queued']]){
   const original=row[key];row[key]=value;assert.throws(()=>verify());row[key]=original;
  }
 }
 runs[2].evidence[0].verifiedAtSubmission=false;
 assert.throws(()=>verify());
});
test('byte inspection alone cannot authorize release',async()=>{
 await assert.rejects(require('../scripts/smoke-readonly-source.cjs').checkInstaller('native-enabled'),/R1 handoff/);
});
test('Work17 rejects an absent or inconsistent TAP ending even if all events remain',()=>{
 const {completeTap}=require('../scripts/work17-tap.cjs');
 const events='TAP version 13\n    ok 1 - child\n    1..1\nok 1 - parent\n';
 const tail='1..1\n# tests 2\n# suites 0\n# pass 2\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n# duration_ms 56.33\n';
 assert.deepEqual(completeTap(Buffer.from(events+tail)),{root:1,nested:1,total:2});
 for(const ending of ['',tail+tail,tail.replace('1..1','1..2'),tail.replace('tests 2','tests 1'),tail.replace('pass 2','pass 3'),tail.replace('skipped 0','skipped 1')])
  assert.throws(()=>completeTap(Buffer.from(events+ending)));
});

test('release identity may update version and revision but no module digest',t=>{
 const {nextIdentity}=require('../scripts/work17-delivery.cjs'),revision='b'.repeat(40);
 const old=require('../lib/release-base.cjs').create(require('path').join(__dirname,'..'),'07786b30f5ec351cda9c6bd33593dded16037132');
 // Exercise the historical 101 -> 102 transition independently of the current checkout.
 const release=require('../lib/release-base.cjs'),create=release.create;
 const currentVersion=old.version;
 old.version='3.0.101';
 if(currentVersion!=='3.0.102')assert.throws(()=>nextIdentity(buf(old),revision));
 t.mock.method(release,'create',(dir,rev)=>({...create(dir,rev),version:'3.0.102'}));
 assert.deepEqual(JSON.parse(nextIdentity(buf(old),revision)),{...old,version:'3.0.102',revision});
 old.files[0].sha256='c'.repeat(64);
 assert.throws(()=>nextIdentity(buf(old),revision));
});
test('reject unreviewed delivery commit even if Git tree matches',()=>{
 const {requireRevision}=require('../scripts/work17-delivery.cjs');
 const pin={revision:'a'.repeat(40),tree:'b'.repeat(40)};
 requireRevision(pin,pin.revision,pin.tree);
 assert.throws(()=>requireRevision(pin,'c'.repeat(40),pin.tree),/unreviewed delivery commit/);
 assert.throws(()=>requireRevision(pin,pin.revision,'d'.repeat(40)),/unreviewed delivery tree/);
});