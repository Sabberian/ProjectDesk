'use strict';
// Private runner contract. Only the installed host resolves the review, recipes
// and receipt. Neither the pack process nor a file in its workspace can attest.
const fs=require('node:fs'),path=require('node:path');
const {createHash,timingSafeEqual}=require('node:crypto');
const {hash}=require('./runner-receipts.cjs');
const {cleanRecipe}=require('./tools-config.cjs');
const flag='--work17-native-pack',source='files/work17-readonly-source/checkout';
const output='.work/work17-release',input='.work/work17-input';
const native='image/resources/app/assets/native/win32-x64/readonly-source.';
const exe=native+'exe',meta=native+'json',MiB=1024**2;
const sha=b=>createHash('sha256').update(b).digest('hex');
const hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const uuid=s=>typeof s==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s);
function check(ok,label){if(!ok)throw Error('WORK17_PACK: '+label);}
function exact(o,keys){
  check(o&&typeof o==='object'&&!Array.isArray(o)&&
    Object.keys(o).sort().join('\0')===keys.split(' ').sort().join('\0')&&
    keys.split(' ').every(k=>Object.hasOwn(o,k)),'schema');
}
function requested(recipe){return recipe.args.includes(flag);}
// Host-owned case names distinguish groups sharing the same node:test file.
const registration=Object.freeze(['mcp.cjs','lib/role-tools.cjs','engine.cjs','lib/readonly-source-host.cjs',
  'main.cjs','desktop.cjs','ipc-methods.cjs','preload.cjs','lib/tools-config.cjs',
  'lib/builds.cjs','lib/native-pack-evidence.cjs','lib/build-evidence-store.cjs',
  'lib/runner-receipts.cjs','lib/readonly-source-reader.cjs','lib/readonly-source-paths.cjs',
  'lib/readonly-sources.cjs','lib/store.cjs','lib/sqlite-store.cjs','lib/codex.cjs',
  'lib/backups.cjs','lib/disk-space.cjs','lib/reviews.cjs','assets/runtime-sandbox-access.ps1']);
// Include other host modules from the approved source, never from the candidate.
function hostFiles(paths){
  return new Set([...registration,...paths.filter(name=>/^lib\/[^/]+\.cjs$/.test(name))]);
}
// Match export-local-update.verifyRuntime. Only the source loses build fields.
function verifyRuntimePackage(sourceBytes,imageBytes){
  const expected=JSON.parse(sourceBytes),pkg=JSON.parse(imageBytes);
  for(const key of ['private','scripts','devDependencies'])delete expected[key];
  check(require('node:util').isDeepStrictEqual(pkg,expected),'package metadata');
  check(pkg.main==='main.cjs','application entry');
  return pkg;
}
const criteria={
  'native':{path:'tests/readonly-source-windows.test.cjs',cases:[
    'fresh bytes, empty, BOM/CRLF, max and max+1',
  ]},
  'adversarial':{path:'tests/readonly-source-windows.test.cjs',cases:[
    'missing helper denies reads before spawn',
    'real helper timeout retains slot until close without bytes',
    'real helper cancellation waits for close',
    'real helper abnormal termination discards output',
    'real helper truncated response yields no bytes',
    'hardlinks rejected on final handle',
    'base identity replacement rejected',
    'base junction, intermediate junction and final symlink rejected',
    'each nested allowlist directory rejects a junction',
    'canonical base aliases and nested base junction denied',
    'mapped section survives original handle: read must refuse',
    'live write handle conflicts',
    'barrier replacement before child open cannot escape',
    'retained directory handles prevent rename swaps',
    'final rename attempt breaks RH without returning bytes',
    'real RH break while reader is paused discards all bytes',
    'native independently rejects malformed/alias paths and oversized protocol',
  ]},
  'sqlite':{path:'tests/readonly-source-bridge.test.cjs',cases:[
    'exact live assignment reads BOM/CRLF bytes, lists only five paths and adds provenance',
    'only separate admin and source tokens authorize; source ID and common Bearer are not grants',
    'worker, supervisor, foreign admin root and stale approval cannot configure',
    'wrong root/session and foreign source fail without source metadata',
    'roles, task, worker, attempt, plan and lifecycle checked on every request',
    'extra fields, paths, request size, CAS and exact five-path configuration',
    'completion invalidates token even if the same agent becomes busy again; restart has no grant',
    'revoke commits even if audit fails; replay does not resurrect access',
    'revoke aborts helper, keeps lease until settlement and never returns partial data',
    'reconfigure aborts a pending read and changes revision',
    'revocation queued during audit prevents delivery after audit await',
    'approval expires while audit awaits: bytes are withheld',
    'single session and response-buffer leases, malformed/oversize reader and audit fail closed',
    'four host slots and independent payload/base64/envelope budgets',
    'deadline never releases a lease until explicit settlement cleanup',
    'corrupt registry and uncertain writes fail closed without diagnostics',
    'two host instances share storage CAS; no duplicate source after concurrent configure',
    'Work17 approval pins match the amended spec, plan and combined decision',
    'saved approval requires matching actual bytes, latest approved decision and delivery, even in light mode',
    'strict schemas at every object boundary and runtime exactness',
    'disk lock is shared across adapter instances, bounded, and never stolen',
    'storage directory junction/symlink is refused before opening registry',
    'audit adapter enforces rotation and sanitizes failures',
    'quota stop invalidates source access and quota recovery requires manual resume',
    'stop observed during helper execution aborts without early lease release',
    'request cancellation aborts only its helper; no bytes delivered',
    'host deadline aborts helper and reports READ_TIMEOUT after settlement',
    'names precede grant, then configure/read/revoke in the SAME session and attempt',
    'base digest is exact; altered synthetic base or digest refuses without plaintext error',
    'unrelated coordinator completion leaves list and read intact',
    'case variants of writable roots cannot overlap host storage',
    'real SQLite FULL/DELETE configure, close/reopen, revoke and audit-failure persistence',
    'SQLite legacy files require explicit migration; no import or replacement',
    'SQLite bounded segments, storage CAS and real commit failure refuse safely',
    'disk adapter denies project-owned storage and corrupt bytes',
    'disk lock excludes a different process and permits later reacquisition',
    'two concurrent rejected revokes preserve the live binding',
    'SQLite crash releases registry and audit ownership',
  ]},
  'mcp':{path:'tests/context.test.cjs',cases:[
    'Windows SDK first catalog, denied, configure, native read, revoke and denied in one session',
    'Windows SDK revoke interrupts a pending real helper read before delivery',
    'Windows SDK stop interrupts a pending real helper read before delivery',
  ]},
  'role-tools':{path:'tests/role-tools.test.cjs',cases:[
    'unprivileged MCP roles cannot discover or call source methods',
  ]},
  'pending-denial':{path:'tests/readonly-source-windows.test.cjs',cases:[
    'packaged pending candidate denies the exact native helper',
  ]},
  'consent-session-ui':{path:'tests/consent-session-ui.test.cjs',cases:[
    'project consent shows stale error inside modal and prevents duplicate pending responses',
    'actual worker dialog preserves explicit session choice in its IPC route',
    'actual coordinator dialog preserves explicit session choice in its IPC route',
    'actual project dialog starts unchecked and sends scope only on explicit selection',
  ]},
};
function policy(recipe){
  check(recipe.source===source&&recipe.output===output&&recipe.command==='$node'&&!recipe.network&&
    recipe.args.length===3&&recipe.args[0]==='scripts/pack.cjs'&&recipe.args[1]===flag,'pack recipe');
  // These pins are part of the normalized, locally trusted Rp fingerprint.
  const p=JSON.parse(recipe.args[2]);
  exact(p,'reviewId baseline sourceHash testRecipeHash inventoryHash hostHash required');
  check(uuid(p.reviewId)&&[p.baseline,p.sourceHash,p.testRecipeHash,p.inventoryHash,p.hostHash].every(hex),'pins');
  check(Array.isArray(p.required)&&p.required.length&&new Set(p.required).size===p.required.length&&
    p.required.every(id=>typeof id==='string'&&/^[\w.:-]{1,160}$/.test(id)),'required IDs');
  check(p.required.length===Object.keys(criteria).length,'criterion count');
  for(const id of Object.keys(criteria))
    check(p.required.includes(id),'missing criterion '+id);
  return p;
}
function identity(file,dir){
  const s=fs.lstatSync(file,{bigint:true});
  check(!s.isSymbolicLink()&&(dir?s.isDirectory():s.isFile()&&s.nlink===1n)&&
    fs.realpathSync.native(file)===path.resolve(file),'link or alias');
  return s;
}
function child(root,rel){
  check(path.resolve(root)===root,'absolute root');identity(root,true);
  let file=root;
  for(const part of rel.split('/')){
    check(part&&!/[\\:\0-\x1f]|[. ]$/.test(part)&&!part.includes('~')&&
      !/^(?:con|nul|prn|aux|com\d|lpt\d)(?:\.|$)/i.test(part),'invalid path');
    file=path.join(file,part);
  }
  for(let parent=path.dirname(file);parent!==root;parent=path.dirname(parent))identity(parent,true);
  return file;
}
function same(a,b){
  check(['dev','ino','size','mtimeNs','ctimeNs','nlink'].every(k=>a[k]===b[k]),'writer or replacement');
}
// Read a bounded snapshot from one descriptor. Only the verified buffer goes
// to the next boundary; never reopen a verified path for a blind copy.
function read(root,rel,max,row){
  const file=child(root,rel),s=identity(file,false);
  check(s.size<=BigInt(max),'size '+rel);
  const fd=fs.openSync(file,'r');
  try{
    same(s,fs.fstatSync(fd,{bigint:true}));
    const b=Buffer.alloc(Number(s.size));
    let offset=0;
    while(offset<b.length){
      const n=fs.readSync(fd,b,offset,b.length-offset,offset);
      check(n>0,'short read');offset+=n;
    }
    same(s,fs.fstatSync(fd,{bigint:true}));same(s,identity(child(root,rel),false));
    if(row)check(row.size===b.length&&row.sha256===sha(b),'digest '+rel);
    return b;
  }finally{fs.closeSync(fd);}
}
// Same ordering and rows as runner-receipts.manifest, with bounded descriptor
// reads and identity checks before and after each file and directory.
function tree(root,skipWork=false){
  const rows=[],seen=new Set(),buffer=Buffer.alloc(1024*1024);
  let bytes=0,entries=0;
  function walk(dir,prefix,depth){
    check(depth<=40,'depth');
    const before=identity(dir,true);
    for(const name of fs.readdirSync(dir).sort()){
      if(!prefix&&skipWork&&name==='.work')continue;
      const rel=prefix+name,key=rel.toLowerCase(),file=child(dir,name);
      check(++entries<=24000&&!seen.has(key)&&!key.endsWith('readonly-source-fixture.exe'),'duplicate or fixture');
      seen.add(key);
      if(fs.lstatSync(file).isDirectory()){walk(file,rel+'/',depth+1);continue;}
      const stat=identity(file,false),size=Number(stat.size);
      check((bytes+=size)<=512*MiB&&rows.length<12000,'tree budget');
      const digest=createHash('sha256'),fd=fs.openSync(file,'r');
      try{
        same(stat,fs.fstatSync(fd,{bigint:true}));
        let pos=0;
        while(pos<size){
          const n=fs.readSync(fd,buffer,0,Math.min(buffer.length,size-pos),pos);
          check(n>0,'short read');digest.update(buffer.subarray(0,n));pos+=n;
        }
        same(stat,fs.fstatSync(fd,{bigint:true}));same(stat,identity(file,false));
      }finally{fs.closeSync(fd);}
      rows.push({path:rel,size,sha256:digest.digest('hex')});
    }
    same(before,identity(dir,true));
  }
  walk(root,'',0);return rows;
}
function destination(root,rel){
  let dir=root;
  for(const part of rel.split('/').slice(0,-1)){
    const next=child(dir,part);
    if(!fs.existsSync(next))fs.mkdirSync(next);
    identity(next,true);dir=next;
  }
  return child(root,rel);
}
function transfer(root,row,target,name){
  const file=child(root,row.path),before=identity(file,false);
  check(before.size===BigInt(row.size),'transfer size');
  const src=fs.openSync(file,'r');
  try{
    same(before,fs.fstatSync(src,{bigint:true}));
    const dst=fs.openSync(destination(target,name),'wx');
    try{
      const digest=createHash('sha256'),buf=Buffer.alloc(Math.min(row.size,MiB));
      let offset=0;
      while(offset<row.size){
        const n=fs.readSync(src,buf,0,Math.min(row.size-offset,buf.length),offset);
        check(n>0&&fs.writeSync(dst,buf,0,n,offset)===n,'short transfer');
        digest.update(buf.subarray(0,n));offset+=n;
      }
      check(digest.digest('hex')===row.sha256,'transfer digest');
      same(before,fs.fstatSync(src,{bigint:true}));same(before,identity(file,false));
    }finally{fs.closeSync(dst);}
  }finally{fs.closeSync(src);}
}
function write(root,rel,bytes){
  fs.writeFileSync(destination(root,rel),bytes,{flag:'wx'});
  check(read(root,rel,bytes.length).equals(bytes),'copy');
}
function envelope(receipts,id,r){
  check(uuid(id),'receipt id');
  const bytes=read(receipts.root,id+'.json',16*MiB);
  const value=JSON.parse(bytes.toString('utf8'));
  exact(value,'receipt signature');
  check(hex(value.signature)&&hash(value.receipt)===hash(r)&&
    timingSafeEqual(Buffer.from(value.signature,'hex'),Buffer.from(receipts.signature(r),'hex')),'envelope');
  return sha(bytes);
}
function budget(rows,recipe){
  check(rows.length+32<=(recipe.outputFiles??2000)&&
    rows.reduce((n,r)=>n+r.size,16*MiB)<=(recipe.outputMB??200)*MiB,'reserve');
}
function validateResults(result,p,rows,sourceRows,transcript){
  exact(result,'schema before after inventory tests counts logSha256 imageHash');
  const row=name=>rows.find(r=>r.path===name);
  const pair={helper:row(exe)?.sha256,manifest:row(meta)?.sha256};
  for(const x of [result.before,result.after]){
    exact(x,'helper manifest');
    check(x.helper===pair.helper&&x.manifest===pair.manifest,'test pair');
  }
  for(const name of hostFiles(sourceRows.map(r=>r.path))){
    const src=sourceRows.find(r=>r.path===name),image=row('image/resources/app/'+name);
    check(src?.size>0&&hex(src.sha256)&&image?.size===src.size&&image.sha256===src.sha256,
      'registration mismatch '+name);
  }
  require('./host-image-inputs.cjs').checkFiles(rows.filter(r=>r.path.startsWith('image/')).map(r=>({...r,path:r.path.slice(6)})),sourceRows);
  require('./writer-image.cjs').verifyWriterRows(rows.filter(r=>r.path.startsWith('image/'))
    .map(r=>({...r,path:r.path.slice(6)})),require('./writer-guard.cjs').pin);
  const log=row('native.log');
  check(result.schema===1&&log?.size>0&&log.size<=32*MiB&&result.logSha256===log.sha256&&
    result.imageHash===hash(rows.filter(r=>r.path.startsWith('image/'))),'test output');
  exact(result.inventory,'childEnv cmake compiler linker sdk');
  check(Object.values(result.inventory).every(hex)&&hash(result.inventory)===p.inventoryHash,'inventory');
  exact(result.counts,'passed failed cancelled skipped todo');
  check(result.counts.passed===p.required.length&&
    ['failed','cancelled','skipped','todo'].every(k=>result.counts[k]===0),'counts');
  check(Array.isArray(result.tests)&&result.tests.length===p.required.length,'tests');
  const missing=new Set(p.required);
  for(const test of result.tests){
    exact(test,'id path sha256 status exitCode cases');
    const spec=criteria[test.id];
    check(missing.delete(test.id)&&test.status==='passed'&&test.exitCode===0&&hex(test.sha256)&&
      spec&&test.path===spec.path&&
      sourceRows.some(r=>r.path===test.path&&r.sha256===test.sha256),'test identity');
    const pending=new Set(spec.cases);
    check(Array.isArray(test.cases)&&test.cases.length===pending.size,'case count');
    for(const item of test.cases){
      exact(item,'name status');
      check(pending.delete(item.name)&&item.status==='passed','case identity');
    }
  }
  // Match node:test TAP events from the same signed E0, not just group totals.
  const proof=verifyTranscript(transcript,log.sha256);
  for(const tag of ['SDK','revoke','stop','timeout','cancel','crash','truncate'])
    check(proof.has(tag+' '+pair.helper),'native execution');
  const candidate=rows.filter(r=>r.path.startsWith('image/')).map(r=>({...r,path:r.path.slice(6)}));
  check(proof.has('PENDING '+pair.helper+' '+pair.manifest+' '+hash(candidate)),'pending execution');
}
function verifyTranscript(transcript,digest){
  check(Buffer.isBuffer(transcript)&&sha(transcript)===digest,'test transcript');
  const required=new Set(Object.values(criteria).flatMap(spec=>spec.cases));
  const passed=new Set(),proof=new Set();
  for(const raw of transcript.toString('utf8').split(/\r?\n/)){
    const line=raw.trim();
    check(!/^(?:not ok\b|Bail out!|ok \d+ .* # (?:SKIP|TODO)\b)/i.test(line),'failed TAP event');
    const event=/^ok \d+ - (.+)$/.exec(line);
    if(event&&required.has(event[1])){
      check(!passed.has(event[1]),'duplicate TAP case');
      passed.add(event[1]);
    }
    if(line.startsWith('# W17 ')){
      const marker=line.slice(6);
      check(!proof.has(marker),'duplicate proof marker');
      proof.add(marker);
    }
  }
  for(const spec of Object.values(criteria))
    for(const name of spec.cases)check(passed.has(name),'missing TAP case');
  return proof;
}
function validatePending(bytes,pending){
  const m=JSON.parse(pending.toString('utf8'));
  exact(m,'schema protocol version sha256 windowsValidation');
  exact(m.windowsValidation,'status receiptSha256');
  check(m.schema===1&&m.protocol===1&&m.version==='pdr-1.0.0'&&m.sha256===sha(bytes)&&
    m.windowsValidation.status==='pending'&&m.windowsValidation.receiptSha256===null,'pending');
  check(bytes.length>=64&&bytes.readUInt16LE(0)===0x5a4d,'DOS');
  const pe=bytes.readUInt32LE(60);
  check(pe>=64&&pe+6<=bytes.length&&bytes.readUInt32LE(pe)===0x4550&&bytes.readUInt16LE(pe+4)===0x8664,'x64');
  return m;
}
function derive(bytes,pending,r0){
  const m=validatePending(bytes,pending);
  check(hex(r0),'pending');
  return Buffer.from(JSON.stringify({...m,windowsValidation:{status:'passed',receiptSha256:r0}}));
}
// D1 has a closed schema. Its criteriaHash commits to the complete review
// contract, keeping potentially large/private plan data out of the image.
function releaseContext(store,job,receipt,rows){
  const row=rows?.find(r=>r.path==='D1.json');
  check(row&&job.sourceReview&&receipt.artifacts?.manifestHash===hash(rows)&&
    receipt.artifacts.path==='files/builds/'+job.id,'release manifest');
  const bytes=read(store.resolve(receipt.artifacts.path),row.path,65536,row);
  const d=JSON.parse(bytes.toString('utf8'));
  check(d.packJobId===job.id&&d.workId===job.workId&&d.criteriaHash===hash(job.sourceReview),
    'source review seal');
  return {original:job.sourceReview,path:receipt.artifacts.path+'/'+row.path,row};
}
function reviewProof(reviews,root,workId,p,release,releaseRun){
  const current=reviews.plan(root,workId),run=reviews.run(root,p.reviewId);
  const original=release?release.original:{
    plan:structuredClone(current),scope:[...reviews.scope(root,current)],baseline:p.baseline
  };
  const {plan,scope}=original;
  check(plan.workId===workId&&original.baseline===p.baseline&&scope.length,'source plan');
  // The release may replace the manifest at the same path. Replay its signed
  // R0 expansion and manifest SHA, but read every input and spec hash live.
  const sourceView=release?Object.assign(Object.create(reviews),{scope:()=>scope}):reviews;
  check(!reviews.state(root).runs.some(other=>other.workId===workId&&other.role==='integration'&&
    other.round>run.round&&other.status==='submitted'&&other.verdict!=='pass'),'superseded review');
  check(run.workId===workId&&run.role==='integration'&&run.status==='submitted'&&run.verdict==='pass'&&
    !reviews.jobActive(root,run)&&run.baseline===p.baseline&&sourceView.fingerprint(root,plan)===run.baseline&&
    run.checks?.length&&run.checks.every(c=>c.status==='pass')&&
    !reviews.state(root).findings.some(f=>f.workId===workId&&f.status==='open'),'integration review');
  const items=run.evidence.filter(e=>e.kind==='execution'&&e.receiptId);
  check(items.length===1&&uuid(items[0].receiptId)&&items[0].exitCode===0,'execution proof');
  if(release){
    check(releaseRun?.workId===workId&&releaseRun.baseline!==run.baseline&&
      reviews.fingerprint(root,current)===releaseRun.baseline,'release baseline');
    const active=new Set(reviews.scope(root,current)),store=reviews.store(root,workId);
    check(active.has(release.path)&&require('./backups.cjs').digest(store.resolve(release.path))===
      release.row.sha256,'release D1');
    const exclude=new Set(['node_modules','.git','.history','.orchestrator','.reviews','.builds','chats','checkpoints','.requests']);
    const {scopedManifest}=require('./native-admission.cjs');
    const files=new Map(scopedManifest(store,[...active],{exclude}).map(r=>[r.path,r.sha256]));
    check(scopedManifest(store,scope,{exclude}).every(r=>files.get(r.path)===r.sha256),
      'missing release input');
  }
  return {id:items[0].receiptId,criteriaHash:hash(original),scope,original};
}
function snapshot(builds,store,recipe,job,sourceRows,environment,resolve,release){
  check(builds.receipts&&typeof resolve==='function'&&uuid(job.id)&&uuid(job.workId),'host required');
  const p=policy(recipe),ctx=resolve(p,release);
  check(ctx.original&&hash(ctx.original)===ctx.criteriaHash&&
    (!release||ctx.criteriaHash===hash(release.original)),'review contract');
  check(hex(ctx.decisionHash),'approval decision');
  const rt=cleanRecipe(ctx.test),id=ctx.id;
  check(!requested(rt)&&rt.command==='$node'&&rt.id!==recipe.id&&!rt.network&&rt.source===source&&
    hash(rt)===p.testRecipeHash&&hash(cleanRecipe(ctx.pack))===hash(recipe),'trusted recipes');
  check(job.projectId===store.project().id&&job.workId===ctx.workId&&job.projectId===ctx.projectId&&
    job.recipeId===recipe.id&&uuid(id)&&hex(ctx.approval)&&hex(ctx.criteriaHash)&&
    ctx.selected.resolve(source)===store.resolve(source),'scope');
  check(hash(sourceRows)===p.sourceHash&&hash(tree(store.resolve(source)))===p.sourceHash&&
    ['package.json','package-lock.json','scripts/pack.cjs','scripts/smoke-readonly-source.cjs',
      ...registration].every(name=>
      sourceRows.some(r=>r.path===name))&&sourceRows.every(r=>!/^\.work(\/|$)/i.test(r.path)&&
      ctx.scope.some(s=>s==='.'||source+'/'+r.path===s||(source+'/'+r.path).startsWith(s+'/'))),'source');
  const r=builds.verifyReceipt(ctx.selected,rt,id);
  check(uuid(r.jobId),'test job');
  const tested=require('./store.cjs').json(ctx.selected.resolve('.builds/jobs/'+r.jobId+'.json'));
  check(tested?.workId===job.workId&&tested.finishedAt&&tested.commandFinishedAt&&
    tested.id===r.jobId&&tested.receiptId===id&&tested.status==='completed'&&tested.exitCode===0,'terminal test job');
  check(r.recipeId===rt.id&&r.sourceHash===p.sourceHash&&r.jobId!==job.id&&uuid(r.jobId)&&
    r.environment===environment&&r.artifacts?.path==='files/builds/'+r.jobId,'R0');
  const r0=envelope(builds.receipts,id,r);
  const root=ctx.selected.resolve(r.artifacts.path),rows=tree(root);
  budget(rows,rt);
  check(hash(rows)===r.artifacts.manifestHash&&rows.every(({path:f})=>
    ['native.log','results.json',exe,meta].includes(f)||
    (f.startsWith('image/')&&!/\/assets\/native\/|\/readonly-source\.(exe|json)$/i.test(f)))&&
    rows.some(r=>r.path==='image/ProjectDesk.exe')&&rows.some(r=>r.path==='image/resources/app/package.json'),'E0');
  const get=(name,max)=>{
    const row=rows.find(r=>r.path===name);check(row,'missing '+name);
    return read(root,name,max,row);
  };
  const sourceBytes=(name,max)=>{
    const row=sourceRows.find(r=>r.path===name);
    check(row?.size>0,'missing source '+name);
    return read(store.resolve(source),name,max,row);
  };
  const lock=sourceBytes('package-lock.json',8*MiB);
  const packaged=get('image/resources/app/package-lock.json',8*MiB);
  check(packaged.length===lock.length&&sha(packaged)===sha(lock),'package-lock.json mismatch');
  verifyRuntimePackage(sourceBytes('package.json',MiB),get('image/resources/app/package.json',MiB));
  const helper=get(exe,8*MiB),m0=get(meta,4096);
  const result=JSON.parse(get('results.json',MiB).toString('utf8'));
  validateResults(result,p,rows,sourceRows,get('native.log',32*MiB));
  const m1=derive(helper,m0,r0);
  const image=rows.filter(r=>r.path.startsWith('image/')).map(row=>
    row.path===meta?{path:meta,size:m1.length,sha256:sha(m1)}:row);
  const d1=Buffer.from(JSON.stringify({
    schema:1,projectId:r.projectId,workId:job.workId,reviewId:p.reviewId,baseline:p.baseline,
    approval:ctx.approval,decisionHash:ctx.decisionHash,criteriaHash:ctx.criteriaHash,policyHash:hash(p),sourceHash:r.sourceHash,
    receiptId:id,receiptSha256:r0,testJobId:r.jobId,packJobId:job.id,
    testRecipeHash:r.recipeHash,packRecipeHash:hash(recipe),environment,inventoryHash:p.inventoryHash,
    testsHash:hash(result.tests),evidenceHash:r.artifacts.manifestHash,helper:sha(helper),
    pending:sha(m0),passed:sha(m1),imageHash:hash(image),complete:false
  }));
  const expected=[{path:'D1.json',size:d1.length,sha256:sha(d1)},...image];
  budget(expected,recipe);
  check(expected.reduce((n,r)=>n+r.size,16*MiB)<=(recipe.workspaceMB??512)*MiB,'input workspace reserve');
  return {expected,root,m1,d1,original:ctx.original};
}
function begin(builds,store,recipe,job,sourceRows,environment,resolve,release){
  const current=()=>snapshot(builds,store,recipe,job,sourceRows,environment,resolve,release);
  const {expected,root,m1,d1,original}=current(),seal=hash(expected);
  if(!release)job.sourceReview=structuredClone(original);
  const recheck=()=>check(hash(current().expected)===seal,'authority changed');
  const inspect=root=>check(hash(tree(root))===seal,'unexpected release delta');
  function inputs(stage){
    check(hash(tree(stage,true))===hash(sourceRows),'stage source');
    inspect(child(stage,input));
  }
  return {
    inject(stage){
      check(hash(tree(stage))===hash(sourceRows)&&!fs.existsSync(path.join(stage,'.work')),'fresh stage');
      // Materialize the approved image with the single allowed delta.
      // No dependency on reproducibility of a second Electron packaging run.
      for(const row of expected){
        const name=input+'/'+row.path;
        if(row.path==='D1.json')write(stage,name,d1);
        else if(row.path===meta)write(stage,name,m1);
        else transfer(root,row,stage,name);
      }
      inputs(stage);recheck();
    },
    publish(stage,target){
      inputs(stage);recheck();
      const out=child(stage,output);
      inspect(out);
      // The command has terminated. Publish only measured bytes into a fresh
      // host target, never copy a caller-selected directory or follow links.
      identity(path.dirname(target),true);
      fs.mkdirSync(target);
      for(const row of expected)transfer(out,row,target,row.path);
      inspect(out);inputs(stage);recheck();inspect(target);
      return seal;
    },
    verify(target){recheck();inspect(target);return seal;}
  };
}
// Owner-provisioned offline image. Never read a caller-selected path or the live profile.
function stageTestImage(receipts,stage,recipe,sourceRows){
  check(require('./work-test.cjs').nativeReport(recipe),'test recipe');
  const digest=recipe.args[1],dir=path.join(path.dirname(receipts.root),'work17-images',digest);
  const rows=tree(dir);
  check(hash(rows)===digest,'offline image pin');
  budget(rows,recipe);
  check(rows.some(r=>r.path==='ProjectDesk.exe')&&!rows.some(r=>/\/assets\/native\//i.test(r.path)),'host only');
  require('./host-image-inputs.cjs').checkFiles(rows,sourceRows);
  const prefix='dist/v'+require('../package.json').version+'/ProjectDesk-win32-x64';
  for(const row of rows)transfer(dir,row,stage,prefix+'/'+row.path);
  check(hash(tree(child(stage,prefix)))===digest,'staged image pin');
}
// Validate the real captured output before issuing R0, then recheck it at Rp.
function verifyTestOutput(root,recipe,sourceRows){
  const rows=tree(root);
  budget(rows,recipe);
  check(rows.every(r=>['native.log','results.json'].includes(r.path)||r.path.startsWith('image/')),'unexpected output');
  const original=rows.filter(r=>r.path.startsWith('image/')&&r.path!==exe&&r.path!==meta)
    .map(r=>({...r,path:r.path.slice(6)}));
  check(hash(original)===recipe.args[1],'offline image changed');
  const get=(name,limit)=>{
    const row=rows.find(r=>r.path===name);
    check(row,'missing '+name);
    return read(root,name,limit,row);
  };
  const helper=get(exe,8*MiB),manifest=get(meta,4096);
  validatePending(helper,manifest);
  validateResults(JSON.parse(get('results.json',MiB)),{inventoryHash:recipe.args[2],required:Object.keys(criteria)},
    rows,sourceRows,get('native.log',32*MiB));
  return hash(rows);
}
module.exports={verifyTranscript,verifyTestOutput,stageTestImage,verifyRuntimePackage,hostFiles,registration,requiredCases:()=>structuredClone(criteria),requested,policy,reviewProof,releaseContext,begin,derive,validateResults,tree,envelope};
