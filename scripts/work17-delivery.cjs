'use strict';
// Delivery is downstream of Rp. Never mutate the goal, the installed app or either receipt.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {tree,releaseContext,reviewProof,derive,envelope,policy}=require('../lib/native-pack-evidence.cjs');
const {RunnerReceipts,hash}=require('../lib/runner-receipts.cjs');
const {APPROVED:a}=require('../lib/readonly-source-host.cjs');
const smoke=require('./smoke-readonly-source.cjs');
const root=path.dirname(__dirname),target=require('./package-location.cjs');
const sha=b=>createHash('sha256').update(b).digest('hex');
const from='3.0.101',to='3.0.102',workId=a.workId;
const versionFiles=['package.json','package-lock.json'];
const read=p=>JSON.parse(fs.readFileSync(p,'utf8'));
function versionOnly(buf,name){
 assert(versionFiles.includes(name));
 const data=JSON.parse(buf);
 assert.equal(data.name,'project-desk');
 assert.equal(data.version,from);
 data.version=to;
 if(name==='package-lock.json'){
  assert.equal(data.packages[''].version,from);
  data.packages[''].version=to;
 }
 const next=Buffer.from(buf.toString('utf8').replaceAll('"version": "'+from+'"','"version": "'+to+'"'));
 assert.deepEqual(JSON.parse(next),data);
 return next;
}
function requirePass(project,reviews,accept,baseline,id){
 assert(accept&&accept.hash===baseline&&accept.history?.checkedReceipts?.includes(id));
 for(const role of ['code','requirements','integration']){
  const run=reviews.latest(project,workId,role);
  assert(run&&run.baseline===baseline&&run.verdict==='pass'&&run.status==='submitted');
  assert(run.checks?.length&&run.checks.every(c=>c.status==='pass'));
  assert(accept.reviewIds.includes(run.id)&&!reviews.jobActive(project,run));
  if(role==='integration')assert(run.evidence.some(e=>e.kind==='execution'&&e.receiptId===id&&e.verifiedAtSubmission&&e.exitCode===0));
 }
}

function authority(){
 const home=path.resolve(process.env.APPDATA,'project-desk'),settings=read(path.join(home,'settings.json'));
 const project=settings.projects.find(p=>p.name==='project-desk').root;
 const host=new (require('../lib/store.cjs').Store)(project);
 const load=name=>read(host.resolve('.orchestrator/'+name+'.json'));
 const state=load('pipeline'),work=state.works.find(w=>w.id===workId);
 const goal=load('workspaces').goals.find(g=>g.workId===workId);
 const spec=new (require('../lib/spec-kit.cjs').SpecKit)();
 assert(goal&&!goal.archivedAt&&work.status==='active'&&host.project().id===a.projectId);
 assert.equal(spec.hash(host,work),a.combinedHash);
 assert.equal(work.approvedHash,a.combinedHash);
 const decisions=state.decisions.filter(d=>d.workId===workId);
 assert(!decisions.some(d=>d.status==='open'||['sending','unknown'].includes(d.answerDelivery?.status)));
 const decision=decisions.filter(d=>d.kind==='plan').at(-1);
 assert(decision?.response?.action==='approve'&&!decision.revokedAt&&decision.id==='cf023937-ee99-4098-a6ac-5ea79723b1af');
 const store=require('../lib/workspaces.cjs').mapStore(host,goal),jobs=load('state').jobs;
 const reviews=new (require('../lib/reviews.cjs').Reviews)({store:()=>store,jobs:()=>jobs,work:()=>work,specHash:()=>spec.hash(host,work)});
 for(const [file,expected] of [[a.mappingPath,a.mappingHash],[a.appendixPath,a.appendixHash]]){
  assert.equal(sha(fs.readFileSync(host.resolve(file))),expected);
 }
 const acceptance=reviews.state(project).acceptances.findLast(t=>t.workId===workId);
 const integration=reviews.latest(project,workId,'integration');
 const baseline=reviews.fingerprint(project,reviews.plan(project,workId));
 assert.equal(integration?.verdict,"pass");
 const ids=integration.evidence.filter(e=>e.kind==='execution'&&e.receiptId);
 assert.equal(ids.length,1);
 const id=ids[0].receiptId;
 requirePass(project,reviews,acceptance,baseline,id);
 const scope=new Set(reviews.scope(project,reviews.plan(project,workId)));
 for(const f of [...versionFiles,'scripts/installer.cjs','scripts/work17-delivery.cjs','tests/work17-delivery.test.cjs','scripts/work17-tap.cjs','scripts/w17-native-report.cjs']){
  const file='files/work17-readonly-source/delivery-30102/'+f;
  assert(scope.has(file),'unreviewed delivery '+f);
  assert.equal(sha(fs.readFileSync(store.resolve(file))),sha(fs.readFileSync(path.join(root,f))),f);
 }
 const revisionFile='files/work17-readonly-source/delivery-30102/revision.json';
 assert(scope.has(revisionFile),'missing reviewed revision');
 const pin=read(store.resolve(revisionFile));
 assert.equal(pin.version,to);
 const vault=path.join(home,'runner-receipts');
 assert(fs.statSync(path.join(vault,'key')).isFile());
 const receipts=new RunnerReceipts(vault),recipes=read(host.resolve('.tools/config.json')).recipes;
 const active=fs.realpathSync.native(goal.path);
 const source='files/work17-readonly-source/checkout',src=tree(path.join(active,source));
 function evidence(rid){
  const rc=receipts.read(rid),job=read(host.resolve('.builds/jobs/'+rc.jobId+'.json'));
  assert(job.receiptId===rid&&job.id===rc.jobId&&job.status==='completed'&&job.exitCode===0&&job.workId===workId);
  assert.equal(rc.artifacts.path,'files/builds/'+job.id);
  const dir=path.join(active,rc.artifacts.path);
  smoke.directoryChain(dir);
  const rows=tree(dir),recipe=require('../lib/tools-config.cjs').cleanRecipe(recipes.find(x=>x.id===rc.recipeId));
  receipts.verify(rid,{projectId:a.projectId,recipe,source:src,environment:rc.environment,log:job.log,
    artifacts:{path:rc.artifacts.path,manifestHash:hash(rows)}});
  return {rc,job,dir,rows,recipe};
 }
 const rp=evidence(id),pins=policy(rp.recipe);
 const release=releaseContext({resolve:q=>path.join(active,q)},rp.job,rp.rc,rp.rows);
 const proof=reviewProof(reviews,project,workId,pins,release,integration);
 const rt=evidence(proof.id),d=read(path.join(rp.dir,'D1.json'));
 const log=fs.readFileSync(path.join(rt.dir,'native.log'));
 assert.equal(sha(log),rt.rows.find(r=>r.path==='native.log').sha256);
 require('./work17-tap.cjs').completeTap(log);
 require('../lib/native-pack-evidence.cjs').verifyTranscript(log,sha(log));
 assert.equal(rt.rc.id,'8ca85590-56ba-4270-88f9-dfe5e5da1259');
 assert.equal(d.receiptId,rt.rc.id);
 assert.equal(d.decisionHash,hash(decision));
 assert.equal(d.approval,a.combinedHash);
 assert.equal(rp.rc.environment,rt.rc.environment);
 assert.equal(d.sourceHash,hash(src));
 assert.equal(d.receiptSha256,envelope(receipts,rt.rc.id,rt.rc));
 const file='image/resources/app/assets/native/win32-x64/readonly-source.';
 const m=derive(fs.readFileSync(path.join(rt.dir,file+'exe')),fs.readFileSync(path.join(rt.dir,file+'json')),d.receiptSha256);
 const expected=rt.rows.filter(r=>r.path.startsWith('image/')).map(r=>r.path===file+'json'?{...r,size:m.length,sha256:sha(m)}:r);
 assert.equal(hash(expected),d.imageHash);
 assert.deepEqual(rp.rows.filter(r=>r.path!=='D1.json'),expected);
 return {baseline,id,dir:rp.dir,expected,src,pin};
}

// Preserve every E1 byte except version, lock and source identity metadata required by the updater.
function nextIdentity(before,revision){
 const identity=require('../lib/release-base.cjs').create(root,revision);
 const old=JSON.parse(before);
 assert.equal(old.version,from);
 assert.equal(old.revision,'07786b30f5ec351cda9c6bd33593dded16037132');
 assert.deepEqual({...old,version:to,revision},identity);
 return Buffer.from(JSON.stringify(identity));
}
function requireRevision(pin,head,treeId){
 assert.match(head,/^[a-f0-9]{40}$/);
 assert.match(treeId,/^[a-f0-9]{40}$/);
 assert.equal(head,pin.revision,'unreviewed delivery commit');
 assert.equal(treeId,pin.tree,'unreviewed delivery tree');
}
function publishRows(proof,prepare){
 const git=(...args)=>require('node:child_process').execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
 assert.equal(git('status','--porcelain','--untracked-files=no'),'');
 const revision=git('rev-parse','HEAD');
 requireRevision(proof.pin,revision,git('rev-parse','HEAD^{tree}'));
 const image=path.join(proof.dir,'image');
 if(prepare){
  smoke.newDirectoryParent(target);
  fs.mkdirSync(path.dirname(target),{recursive:true});
  fs.mkdirSync(target);
 }
 smoke.directoryChain(target);
 const expected=proof.expected.map(row=>{
  assert(row.path.startsWith('image/'));
  const name=row.path.slice(6),source=path.join(image,name),file=path.join(target,name);
  const pkg=versionFiles.find(f=>name==='resources/app/'+f);
  if(prepare)fs.mkdirSync(path.dirname(file),{recursive:true});
  if(pkg||name==='resources/app/release-base.json'){
   const before=fs.readFileSync(source);
   assert.equal(sha(before),row.sha256);
   const after=pkg?versionOnly(before,pkg):nextIdentity(before,revision);
   if(prepare)fs.writeFileSync(file,after,{flag:'wx'});
   return {path:name,size:after.length,sha256:sha(after)};
  }
  if(prepare)fs.copyFileSync(source,file,fs.constants.COPYFILE_EXCL);
  return {...row,path:name};
 });
 const report=smoke.imageManifest(target,'native-enabled');
 assert.equal(report.version,to);
 assert.equal(require('../lib/release-base.cjs').installed(path.join(target,'resources/app')).revision,revision);
 assert.deepEqual(report.files,expected);
 assert.equal(smoke.inspectNative(path.join(target,'resources/app')).manifest.windowsValidation.status,'passed');
 return Buffer.from(JSON.stringify({version:to,baseline:proof.baseline,receipt:proof.id,hash:hash(expected)}));
}
function verify(prepare=false){
 assert.equal(process.platform,'win32');
 assert.equal(require('../package.json').version,to);
 const proof=authority();
 for(const row of proof.src){
  if(!versionFiles.includes(row.path)&&!['scripts/installer.cjs','scripts/w17-native-report.cjs'].includes(row.path)){
   assert.equal(sha(fs.readFileSync(path.join(root,row.path))),row.sha256,row.path);
  }
 }
 return publishRows(proof,prepare);
}
if(require.main===module){
 assert.deepEqual(process.argv.slice(2),['--prepare']);
 console.log(verify(true).toString());
}
module.exports={verify,versionOnly,requirePass,nextIdentity,requireRevision};
