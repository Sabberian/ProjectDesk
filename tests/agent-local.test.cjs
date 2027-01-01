const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {Store}=require('../lib/store.cjs');
const local=require('../lib/agent-local.cjs');
const permissions=require('../lib/permissions.cjs');
function fixture(t) {
  const root=fs.mkdtempSync(path.resolve(__dirname,'../.work/agent-local-'));
  t.after(()=>fs.rmSync(root,{force:true,recursive:true}));
  const store=new Store(root);
  store.create('local');
  store.writeArtifact('files/src/check.js','console.log("confirmed")');
  const events=[];
  return {store,scope:['files/src'],entry:{job:{log:''}},events,nodePath:process.execPath,
    validate(){},audit:event=>events.push(event),identity:{taskId:'test'}};
}
test('local mode retains native read protection and excludes reviewers and documentary roles',()=>{
  assert.equal(permissions.options('local').sandbox,'read-only');
  permissions.verify('local',{sandbox:{type:'readOnly'}});
  const {allowed}=require('../lib/role-tools.cjs');
  assert.equal(allowed('worker').has('agent_local'),true);
  for(const role of ['reviewer:integration','reviewer:domain','worker:documentary'])assert.equal(allowed(role).has('agent_local'),false);
});
test('direct checks respect assignment and do not execute checked source',async t=>{
  const f=fixture(t);
  const name='files/src/check.js';
  const result=await local.run({...f,args:{action:'syntax',path:name}});
  assert.equal(result.exitCode,0);
  assert.equal(result.output,'');
  assert.deepEqual((await local.run({...f,args:{action:'sha256',paths:[name]}})).files,[result.input]);
  for(const path of ['files/other.js','files/src/../x','files/src/.reviews/s','files/src/test:bad','notes/a']){
    await assert.rejects(local.run({...f,args:{action:'syntax',path}}));
  }
});
test('one-time command is shown in full, cancelled or rechecked before process start',async t=>{
  const f=fixture(t);
  const args={action:'run',program:process.execPath,argv:['check.js'],reason:'check',cwd:'files/src'};
  await assert.rejects(local.run({...f,args,confirm:async()=>({response:0})}),/откл/);
  assert.equal(f.entry.c,undefined);
  let valid=true;
  await assert.rejects(local.run({...f,args,validate(){if(!valid)throw Error('revoked');},confirm:async()=>{valid=false;return {response:1};}}),/revoked/);
  assert.equal(f.entry.c,undefined);
  const result=await local.run({...f,args,confirm:async options=>{
    assert.equal(options.defaultId,0);
    assert.match(options.detail,/check\.js/);
    return {response:1};
  }});
  assert.equal(result.exitCode,0);
  assert.match(result.output,/confirmed/);
  assert.equal(f.events.filter(e=>e.status==='starting').length,1);
});

test('bounded SHA checks every version and handles cancellation and concurrency',async t=>{
 const f=fixture(t),name='files/src/check.js',args={action:'sha256',paths:[name]};
 await assert.rejects(local.run({...f,args,hashBudget:{bytes:2}}),/бюджет/);
 const first=local.run({...f,args});
 await assert.rejects(local.run({...f,args}),/Дождитесь/);
 f.entry.cancelled=true;
 await assert.rejects(first,/остановлено/);
 f.entry.cancelled=false;
 let checks=0;
 await assert.rejects(local.run({...f,args,validate(){if(++checks===2)fs.appendFileSync(f.store.resolve(name),'!')}}),/изменился/);
 assert.equal(f.events.some(e=>e.status==='completed'),false);
 assert.equal((await local.run({...f,args})).files.length,1);
 assert.throws(()=>local.policy({parallel:4}));
});

test('approved local command binds both streams, inputs, work and binary independently from built-in recipes',async t=>{
 const f=fixture(t),{RunnerReceipts}=require('../lib/runner-receipts.cjs'),{verify}=require('../lib/local-proof.cjs');
 const receipts=new RunnerReceipts(f.store.resolve('.history/local-test')),identity={workId:'work',projectId:f.store.project().id};
 const args={action:'run',program:process.execPath,argv:['-e','console.log("out");console.error("err")'],cwd:'files/src',reason:'local test',recordExecution:true};
 const options={...f,args,identity,receipts,confirm:async opts=>{assert.match(opts.detail,/Входы SHA/);return {response:1}}};
 await assert.rejects(local.run({...options,confirm:async()=>{throw Error('Истекло время ожидания диалога')}}));
 assert.equal(f.events.at(-1).reason,'permission_timeout');assert.equal(f.entry.c,undefined);
 const result=await local.run(options),id=result.receiptId,r=receipts.read(id);
 assert.equal(verify(receipts,f.store,'work',id).actionId,result.actionId);
 const matching=paths=>require('../lib/local-proof.cjs').matching(receipts,f.store,'work',paths);
 assert.deepEqual(matching(['files/other']),[]);
 const [localProof]=matching(['files/src/check.js']);
 assert.equal(localProof.kind,'local');assert.equal(localProof.receiptId,id);
 assert.equal(localProof.actionId,result.actionId);assert.equal(localProof.exitCode,0);
 assert.equal(localProof.output,undefined);assert.equal(localProof.argv,undefined);
 assert.equal(Buffer.from(r.output.stdout,'base64').toString().trim(),'out');
 assert.equal(Buffer.from(r.output.stderr,'base64').toString().trim(),'err');
 assert.throws(()=>verify(receipts,f.store,'other',id));
 fs.appendFileSync(f.store.resolve('files/src/check.js'),' ');
 assert.throws(()=>verify(receipts,f.store,'work',id));assert.deepEqual(matching(['files/src']),[]);
});

test('timeout survives restart, duplicate dialog suppressed, report resolves without execution',async t=>{
 const f=fixture(t),ledger=()=>require('../lib/action-holds.cjs').holds(f.store.root,'demo');
 const args={action:'run',program:process.execPath,argv:['-v'],cwd:'files/src',reason:'version'};
 let calls=0;
 const attempt=()=>local.run({...f,holds:ledger(),args,confirm:async()=>{calls++;throw Error('Истекло время ожидания диалога')}});
 await assert.rejects(attempt(),/Истекло/);
 await assert.rejects(attempt(),/Повтор/);
 const [row]=ledger().open();assert.equal(calls,1);assert.equal(row.status,'permission_timeout');
 ledger().resolve(row.actionId,'retry');assert.equal(calls,1);
 await assert.rejects(attempt(),/Истекло/);assert.equal(calls,2);
 const [newer]=ledger().open();assert.notEqual(newer.actionId,row.actionId);
 ledger().resolve(newer.actionId,'evidence',{path:'notes/f.txt',sha256:'a'.repeat(64)});
 assert.equal(ledger().open().length,0);
 await assert.rejects(attempt(),/Повтор/);assert.equal(calls,2);
 assert.equal(f.entry.c,undefined);
});
test('failed command receipt cannot be retried as an unanswered prompt',t=>{
 const f=fixture(t),l=require('../lib/action-holds.cjs').holds(f.store.root,'project');
 const start=l.begin({commandHash:'x',actionId:'one'},{file:'node'},'files/src');
 start('running');assert.throws(()=>l.resolve('one','retry'));
 start('execution_unconfirmed');assert.throws(()=>l.resolve('one','retry'));
 assert.equal(l.open().length,1);
});

test('host preflight never runs commands, change between prompt and execution blocks',async t=>{
 const f=fixture(t);
 const args={action:'preflight',program:process.execPath,argv:['check.js'],reason:'check',cwd:'files/src',requireStandard:true};
 const route={inspect(file,argv,standard){assert.equal(standard,true);return {description:'Ordinary'};},verify(){throw Error('changed token');}};
 const checked=await local.run({...f,args,route});assert.equal(checked.executed,false);assert.equal(f.entry.c,undefined);
 args.action='run';await assert.rejects(local.run({...f,args,route,confirm:async o=>{assert.match(o.detail,/Ordinary/);return {response:1};}}),/changed token/);
 assert.equal(f.entry.c,undefined);
});
