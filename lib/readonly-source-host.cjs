'use strict';
// Host internal module. No source path, profile path, role or session supplied by
// an MCP caller is an authority. Production dependencies are owned by engine.cjs.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, randomBytes, createHash, timingSafeEqual } = require('node:crypto');
const P = require('./readonly-sources.cjs');
const policy = require('./readonly-source-paths.cjs');
const { fail } = policy;
const sha = value => createHash('sha256').update(value).digest('hex');
const ACTIONS = Object.freeze({ source_list:'sourceList', source_read:'sourceRead',
  source_configure:'sourceConfigure', source_revoke:'sourceRevoke' });
const APPROVED = Object.freeze({
  projectId:'9a1a7148-14c1-4922-9250-9de6b63d6f7d',
  workId:'aa787f1c-4d17-48b3-96fa-c4c3303ad78d',
  recipientProjectId:'56191a1a-944c-4a46-a17d-f45688096246',
  specHash:'b4515dcbcd5906260504ecb12d58e8ae7286938a92f21770d9f280552cc54991',
  planHash:'789a453be21c001b364e245d3b9792cecd61f2c4371c8d8edce0e4da8643b20c',
  combinedHash:'d7c3fcf54499b035bc7ba3013a0d274d9f0459bffc88b22eaf6f4f9dd19c7799',
  basePathSha256:'8da696dca8703419ea0a740f0f0063a2e4ecca28388fc8fbba435c6996d2144d',
  mappingPath:'files/work17-readonly-source/intake/source-mapping-required.md',
  mappingHash:'34d443da4269fc646ac33ddf4af2caefc62d4b7bc3704c7b5af222a52ca5857b',
  appendixPath:'files/work17-readonly-source/intake/plan-appendix-new-assignment.md',
  appendixHash:'69019d574f189dd875ac62c3ef03c3bb8eadc43d46d46f1783efd774975fd587',
});
const obj = (properties, required = Object.keys(properties)) =>
  ({ type:'object', properties, required, additionalProperties:false });
const uuid = {type:'string',pattern:'^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'};
const hash = {type:'string',pattern:'^[0-9a-f]{64}$'};
const schemas = Object.freeze({
  source_list:obj({}),
  source_read:obj({sourceId:uuid,path:{type:'string',minLength:1,maxLength:1024}}),
  source_configure:obj({
    recipientProjectId:uuid,workerId:uuid,taskId:uuid,
    basePath:{type:'string',minLength:4,maxLength:1024},
    paths:{type:'array',minItems:5,maxItems:5,uniqueItems:true,items:{type:'string',enum:[...policy.EXACT_PATHS]}},
    approval:obj({projectId:uuid,workId:uuid,specHash:hash,planHash:hash}),
    sourceId:uuid,expectedRevision:{type:'integer',minimum:0,maximum:Number.MAX_SAFE_INTEGER-1},
  },['recipientProjectId','workerId','taskId','basePath','paths','approval','expectedRevision']),
  source_revoke:obj({sourceId:uuid,expectedRevision:{type:'integer',minimum:1,maximum:Number.MAX_SAFE_INTEGER-1}}),
});
function input(name, args) {
  if (name==='source_list') {
    if (!args || typeof args!=='object' || Array.isArray(args) ||
        ![Object.prototype,null].includes(Object.getPrototypeOf(args)) || Object.keys(args).length) fail('INVALID_ARGUMENT');
    return {};
  }
  if(name==='source_read')return P.readInput(args);
  if(name==='source_configure')return P.configureInput(args);
  if(name==='source_revoke')return P.revokeInput(args);
  fail('INVALID_ARGUMENT');
}
function publicCode(error) { return P.ERROR_CODES.includes(error?.code)?error.code:'SOURCE_UNAVAILABLE'; }
function constantEqual(a,b) {
  return typeof a==='string' && typeof b==='string' && /^[a-f0-9]{64}$/.test(a) &&
    /^[a-f0-9]{64}$/.test(b) && timingSafeEqual(Buffer.from(a,'hex'),Buffer.from(b,'hex'));
}
// Physical backend approved by the amended Work17 spec/plan. P1 still sees
// schema-1 JSON and four bounded JSONL segments; no project Store projections.
// Two logical lock rows cover P1 async callbacks. SQL transactions themselves
// NEVER span awaits (configure can await native verification/audit). Each lock,
// CAS and segment operation is a short BEGIN IMMEDIATE/FULL COMMIT transaction.
// A nonce prevents ABA. Only an observed ESRCH or local callback completion
// permits replacement under BEGIN IMMEDIATE. Unknown legacy owners stay busy.
const retiredOwners=new Set();
function released(owner){
  if(retiredOwners.has(owner))return true;
  const match=/^P(\d{10}):[a-f0-9]{24}$/.exec(owner);
  if(!match||!Number(match[1]))return false;
  try{process.kill(Number(match[1]),0);return false;}
  catch(error){return error.code==='ESRCH';}
}
function createDiskStorage(dataHome, writableRoots = () => []) {
  const {DatabaseSync}=require('node:sqlite');
  const dir=path.join(path.resolve(dataHome),'readonly-sources');
  const file=path.join(dir,'readonly-sources.sqlite');
  const DB_BYTES=32*1024*1024,JOURNAL_BYTES=36*1024*1024,BUSY_MS=100,LOCK_MS=1500;
  const tableSQL={
    registry:"CREATE TABLE registry(id INTEGER PRIMARY KEY CHECK(id=1),version INTEGER NOT NULL CHECK(version>=0),payload TEXT NOT NULL CHECK(length(CAST(payload AS BLOB))<=65536)) STRICT",
    audit_segments:"CREATE TABLE audit_segments(slot INTEGER PRIMARY KEY CHECK(slot BETWEEN 0 AND 3),payload TEXT NOT NULL CHECK(length(CAST(payload AS BLOB))<=5242880)) STRICT",
    leases:"CREATE TABLE leases(kind TEXT PRIMARY KEY CHECK(kind IN ('registry','audit')),owner TEXT NOT NULL CHECK(length(owner)=36)) STRICT",
  };
  let db=null,identity=null,poisoned=false;
  const held=new Map();
  function canonical(root){
    let current=path.resolve(root);
    const rest=[];
    for(;;){
      try{
        const stat=fs.lstatSync(current,{bigint:true});
        if(!stat.isDirectory()||stat.isSymbolicLink())fail('SOURCE_UNAVAILABLE');
        const real=fs.realpathSync.native(current);
        return path.join(real,...rest);
      }catch(error){
        const parent=path.dirname(current);
        if(error.code!=='ENOENT'||parent===current)throw error;
        rest.unshift(path.basename(current));current=parent;
      }
    }
  }
  function inside(a,b){
    const rel=path.relative(b.toLowerCase(),a.toLowerCase());
    return !path.isAbsolute(rel)&&rel!=='..'&&!rel.startsWith('..'+path.sep);
  }
  function disjoint(){
    const home=canonical(dir);
    for(const root of writableRoots()){
      const r=canonical(root);
      if(inside(home,r)||inside(r,home))fail('SOURCE_UNAVAILABLE');
      if(fs.existsSync(home)&&fs.existsSync(r)){
        const a=fs.statSync(home,{bigint:true}),b=fs.statSync(r,{bigint:true});
        if(a.dev===b.dev&&a.ino===b.ino)fail('SOURCE_UNAVAILABLE');
      }
    }
  }
  function regular(name,max,optional=true) {
    try {
      const s=fs.lstatSync(name);
      if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.size>max)fail('SOURCE_UNAVAILABLE');
      return s;
    } catch(e){if(optional&&e.code==='ENOENT')return null;throw e;}
  }
  function guard() {
    disjoint();
    let current=path.dirname(dir);
    for(;;) {
      const s=fs.lstatSync(current);
      if(!s.isDirectory()||s.isSymbolicLink())fail('SOURCE_UNAVAILABLE');
      const parent=path.dirname(current);if(parent===current)break;current=parent;
    }
    try{fs.mkdirSync(dir,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
    const s=fs.lstatSync(dir);
    if(!s.isDirectory()||s.isSymbolicLink())fail('SOURCE_UNAVAILABLE');
    disjoint();
    // No implicit migration, including an orphaned legacy lock/temp file.
    if(fs.readdirSync(dir).some(n=>/^(registry(?:\.json|\.lock|-.*\.tmp)|audit(?:\.lock|\.jsonl(?:\.[123])?))$/i.test(n)))
      throw Object.assign(Error('SOURCE_UNAVAILABLE'),{code:'SOURCE_UNAVAILABLE',reason:'LEGACY_STORAGE_REQUIRES_MIGRATION'});
    const stat=regular(file,DB_BYTES);
    if(identity&&(!stat||stat.dev!==identity.dev||stat.ino!==identity.ino))fail('SOURCE_UNAVAILABLE');
    regular(file+'-journal',JOURNAL_BYTES);
    for(const suffix of ['-wal','-shm'])if(regular(file+suffix,JOURNAL_BYTES))fail('SOURCE_UNAVAILABLE');
    return stat;
  }
  function checkPragmas(connection) {
    if(connection.prepare('PRAGMA journal_mode').get().journal_mode!=='delete'||
       connection.prepare('PRAGMA synchronous').get().synchronous!==2||
       connection.prepare('PRAGMA page_size').get().page_size!==4096||
       connection.prepare('PRAGMA max_page_count').get().max_page_count!==8192)
      fail('SOURCE_UNAVAILABLE');
  }
  function connect() {
    if(poisoned)fail('SOURCE_UNAVAILABLE');
    guard();if(db)return db;
    const existed=!!regular(file,DB_BYTES);
    let connection;
    try {
      connection=new DatabaseSync(file);
      connection.exec('PRAGMA busy_timeout=100; PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA temp_store=MEMORY; PRAGMA cache_size=-2048; PRAGMA mmap_size=0;');
      // Reject unexpected existing modes; switching a supplied WAL database is
      // migration, not an ordinary open. New databases use SQLite's DELETE mode.
      if(connection.prepare('PRAGMA journal_mode').get().journal_mode!=='delete')fail('SOURCE_UNAVAILABLE');
      connection.exec('PRAGMA synchronous=FULL; PRAGMA max_page_count=8192;');
      checkPragmas(connection);
      const version=connection.prepare('PRAGMA user_version').get().user_version;
      if(version===0&&!existed) {
        connection.exec('BEGIN IMMEDIATE');
        try {
          if(connection.prepare('PRAGMA user_version').get().user_version===0) {
            if(connection.prepare("SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'").all().length)fail('SOURCE_UNAVAILABLE');
            connection.exec(Object.values(tableSQL).join(';')+
              ";INSERT INTO registry VALUES(1,0,'{\"schema\":1,\"sources\":[]}'); PRAGMA user_version=1;");
          }
          connection.exec('COMMIT');
        }catch(e){try{connection.exec('ROLLBACK');}catch{}throw e;}
      } else if(version!==1)fail('SOURCE_UNAVAILABLE');
      const names=connection.prepare("SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY name").all();
      if(JSON.stringify(names.map(({type,name})=>({type,name})))!==JSON.stringify([
        {type:'table',name:'audit_segments'},{type:'table',name:'leases'},{type:'table',name:'registry'}]))fail('SOURCE_UNAVAILABLE');
      if(names.some(row=>row.sql!==tableSQL[row.name]))fail('SOURCE_UNAVAILABLE');
      if(connection.prepare('PRAGMA quick_check').get().quick_check!=='ok')fail('SOURCE_UNAVAILABLE');
      const rows=connection.prepare('SELECT id,version,payload FROM registry').all();
      if(rows.length!==1||rows[0].id!==1||!Number.isSafeInteger(rows[0].version)||rows[0].version<0||
          Buffer.byteLength(rows[0].payload)>P.LIMITS.registryBytes)fail('SOURCE_UNAVAILABLE');
      P.validateRegistry(JSON.parse(rows[0].payload));
      identity=regular(file,DB_BYTES,false);db=connection;guard();return db;
    } catch(e){try{connection?.close();}catch{}if(db===connection)db=null;identity=null;if([5,6].includes(e.errcode))fail('SOURCE_BUSY');throw e;}
  }
  function transaction(fn) {
    const connection=connect();guard();let begun=false;
    try {
      connection.exec('BEGIN IMMEDIATE');begun=true;
      checkPragmas(connection);
      const result=fn(connection);
      if(result&&typeof result.then==='function')fail('SOURCE_UNAVAILABLE');
      connection.exec('COMMIT');begun=false;guard();return result;
    }catch(e){
      if(begun)try{connection.exec('ROLLBACK');}catch{poisoned=true;}
      // BUSY never silently retries a write. A failed/uncertain commit cannot
      // trigger restoration of an older registry. Subsequent use fails closed.
      if([5,6].includes(e.errcode))fail('SOURCE_BUSY');
      if(!P.ERROR_CODES.includes(e.code))poisoned=true;
      throw e;
    }
  }
  function own(connection,kind) {
    const context=held.get(kind);
    if(!context||connection.prepare('SELECT owner FROM leases WHERE kind=?').get(kind)?.owner!==context.owner)
      fail('SOURCE_UNAVAILABLE');
    return context;
  }
  async function lock(kind,fn) {
    const deadline=Date.now()+LOCK_MS,owner='P'+String(process.pid).padStart(10,'0')+':'+randomBytes(12).toString('hex');
    let acquired=false,replaced;
    while(!acquired) {
      let inserted=false;
      if(!held.has(kind))try {
        acquired=transaction(connection=>{
          const old=connection.prepare('SELECT owner FROM leases WHERE kind=?').get(kind);
          if(old){
            if(!released(old.owner))return false;
            replaced=old.owner;
            connection.prepare('DELETE FROM leases WHERE kind=? AND owner=?').run(kind,old.owner);
          }
          connection.prepare('INSERT INTO leases(kind,owner) VALUES(?,?)').run(kind,owner);
          inserted=true;return true;
        });
      }catch(e){
        if(e.code!=='SOURCE_BUSY'){
          if(inserted)retiredOwners.add(owner);
          throw e;
        }
      }
      if(!acquired){if(Date.now()>=deadline)fail('SOURCE_BUSY');await new Promise(r=>setTimeout(r,10));}
    }
    if(replaced)retiredOwners.delete(replaced);
    const context={owner,version:null};held.set(kind,context);
    try{return await fn();}
    finally{
      try{transaction(connection=>{
        own(connection,kind);
        connection.prepare('DELETE FROM leases WHERE kind=? AND owner=?').run(kind,owner);
      });}catch(error){
        retiredOwners.add(owner);
        throw error;
      }finally{held.delete(kind);}
    }
  }
  function registryRow(connection) {
    const row=connection.prepare('SELECT version,payload FROM registry WHERE id=1').get();
    if(!row||!Number.isSafeInteger(row.version)||row.version<0||row.version>=Number.MAX_SAFE_INTEGER||
        typeof row.payload!=='string'||Buffer.byteLength(row.payload)>P.LIMITS.registryBytes)fail('SOURCE_UNAVAILABLE');
    P.validateRegistry(JSON.parse(row.payload));return row;
  }
  function sizes(connection) {
    const values=[0,0,0,0],rows=connection.prepare('SELECT slot,length(CAST(payload AS BLOB)) AS bytes FROM audit_segments ORDER BY slot').all();
    if(rows.length>4)fail('AUDIT_UNAVAILABLE');
    for(const row of rows){
      if(!Number.isInteger(row.slot)||row.slot<0||row.slot>3||!Number.isInteger(row.bytes)||row.bytes<0||row.bytes>P.LIMITS.auditFileBytes)fail('AUDIT_UNAVAILABLE');
      values[row.slot]=row.bytes;
    }
    return values;
  }
  return {
    registry:{
      withLock:fn=>lock('registry',fn),
      read:max=>transaction(connection=>{
        const context=own(connection,'registry'),row=registryRow(connection);
        if(Buffer.byteLength(row.payload)>max)fail('SOURCE_UNAVAILABLE');
        context.version=row.version;return row.payload;
      }),
      writeAtomic:text=>transaction(connection=>{
        const context=own(connection,'registry');
        if(typeof text!=='string'||Buffer.byteLength(text)>P.LIMITS.registryBytes)fail('SOURCE_UNAVAILABLE');
        P.validateRegistry(JSON.parse(text));
        const row=registryRow(connection);
        if(context.version===null||context.version!==row.version)fail('REVISION_CHANGED');
        const result=connection.prepare('UPDATE registry SET payload=?,version=version+1 WHERE id=1 AND version=?').run(text,context.version);
        if(result.changes!==1)fail('REVISION_CHANGED');context.version++;
      }),
    },
    audit:{
      withLock:fn=>lock('audit',fn),
      readSizes:()=>transaction(connection=>{own(connection,'audit');return sizes(connection);}),
      rotate:count=>transaction(connection=>{
        own(connection,'audit');sizes(connection);
        if(count!==4)fail('AUDIT_UNAVAILABLE');
        connection.prepare('DELETE FROM audit_segments WHERE slot=3').run();
        for(let i=2;i>=0;i--)connection.prepare('UPDATE audit_segments SET slot=? WHERE slot=?').run(i+1,i);
      }),
      append:line=>transaction(connection=>{
        own(connection,'audit');
        if(typeof line!=='string'||!line.endsWith('\n')||Buffer.byteLength(line)>P.LIMITS.auditEntryBytes)fail('AUDIT_UNAVAILABLE');
        const size=sizes(connection)[0];
        if(size+Buffer.byteLength(line)>P.LIMITS.auditFileBytes)fail('AUDIT_UNAVAILABLE');
        connection.prepare("INSERT INTO audit_segments(slot,payload) VALUES(0,?) ON CONFLICT(slot) DO UPDATE SET payload=payload||excluded.payload").run(line);
      }),
    },
    close:()=>{if(held.size)fail('SOURCE_BUSY');if(db){db.close();db=null;}identity=null;poisoned=false;},
    // Diagnostic budgets only. No path, contents, tokens or source metadata.
    budgets:Object.freeze({databaseBytes:DB_BYTES,journalBytes:JOURNAL_BYTES,auditBytes:4*P.LIMITS.auditFileBytes,busyMs:BUSY_MS,lockMs:LOCK_MS}),
  };
}
// Current, persisted approval, not merely assertApproved's light/general bypass.
// readDocument returns trusted store bytes/hash; all expected identities are fixed
// by this reviewed contract, never by request arguments.
function verifyApprovalEvidence(config, {projectId,work,decisions,spec,plan,mapping,appendix}, contract) {
  const a=config.approval;
  // Exact UTF-8 bytes under the existing canonical policy: no aliases, BOM,
  // newline, trimming or path normalization. Digest is NOT an authorization.
  const base=policy.canonicalBase(config.basePath||config.canonicalBase);
  if(!a||projectId!==contract.projectId||a.projectId!==projectId||
      a.workId!==contract.workId||work?.id!==a.workId||work.status!=='active'||
      work.kind!=='code'||config.recipientProjectId!==contract.recipientProjectId||
      sha(base)!==contract.basePathSha256)fail('ACCESS_DENIED');
  policy.exactPaths(config.paths);
  if(a.specHash!==contract.specHash||a.planHash!==contract.planHash||
      spec?.hash!==a.specHash||plan?.hash!==a.planHash||
      sha(spec.text)!==spec.hash||sha(plan.text)!==plan.hash||
      mapping?.hash!==contract.mappingHash||sha(mapping.text)!==mapping.hash||
      appendix?.hash!==contract.appendixHash||sha(appendix.text)!==appendix.hash)fail('ACCESS_DENIED');
  const combined=sha('spec.md\0'+spec.text+'plan.md\0'+plan.text);
  if(combined!==contract.combinedHash||work.approvedHash!==combined||!Array.isArray(decisions))fail('ACCESS_DENIED');
  const relevant=decisions.filter(d=>d.workId===work.id);
  if(relevant.some(d=>d.status==='open'||['sending','unknown'].includes(d.answerDelivery?.status)))fail('ACCESS_DENIED');
  const plans=relevant.filter(d=>d.kind==='plan');
  const latest=plans[plans.length-1];
  if(!latest||latest.status!=='answered'||latest.response?.action!=='approve'||
      latest.specHash!==combined||latest.revokedAt||
      !['sent','manually-reconciled'].includes(latest.answerDelivery?.status))fail('ACCESS_DENIED');
  return true;
}
function verifyApproval(config,evidence) {return verifyApprovalEvidence(config,evidence,APPROVED);}
function createHost({storage,auditStorage,reader,inspectSession,resolveAssignment,approve}) {
  for(const fn of [inspectSession,resolveAssignment,approve,reader?.readFile,reader?.verifyBase])
    if(typeof fn!=='function')throw new TypeError('Host dependencies required');
  const audit=P.createAudit({storage:auditStorage}),limiter=P.createReadLimiter();
  const caps=new Map(),agents=new WeakMap(),bindings=new Map(),inflight=new Set();
  let epoch=0,mutations=0;
  function live(cap,admin=false) {
    if(!cap||!cap.valid||caps.get(cap.token)!==cap)fail('ACCESS_DENIED');
    const s=inspectSession(cap.key);
    if(!s||s.agent!==cap.agent||s.root!==cap.root||s.projectId!==cap.projectId||
        s.role!==cap.role||s.resetting||s.stopRequested||!s.open||!s.connected||
        !(s.busy||s.starting))fail('ACCESS_DENIED');
    if(admin) {if(cap.role!=='coordinator')fail('ACCESS_DENIED');}
    else if(cap.role!=='worker'||s.authority!=='implementation'||!s.workActive||
        !['starting','running'].includes(s.assignmentStatus)||s.followUp||s.reviewId||s.cancelled||
        s.workerId!==cap.workerId||s.taskId!==cap.taskId||s.attemptId!==cap.attemptId||
        s.taskStatus!=='active'||s.planIdentity!==cap.planIdentity||!s.attemptId)fail('ACCESS_DENIED');
    return s;
  }
  function auth(envelope,headers,admin=false) {
    const name=admin?'x-project-desk-source-admin':'x-project-desk-source';
    const token=headers[name],cap=typeof token==='string'?caps.get(token):null;
    if(!cap||!constantEqual(token,cap.token)||envelope.root!==cap.root||
        envelope.session!==cap.key)fail('ACCESS_DENIED');
    live(cap,admin);return cap;
  }
  function target(config) {
    const s=resolveAssignment(config);
    if(!s||s.projectId!==config.recipientProjectId||s.workerId!==config.workerId||
        s.taskId!==config.taskId||s.role!=='worker'||s.authority!=='implementation'||
        !s.open||!s.connected||!s.workActive||s.taskStatus!=='active'||s.followUp||
        s.reviewId||s.cancelled||s.resetting||s.stopRequested||!(s.busy||s.starting)||
        !['starting','running'].includes(s.assignmentStatus)||!s.attemptId)fail('ACCESS_DENIED');
    const cap=agents.get(s.agent);
    live(cap);
    if(cap.attemptId!==s.attemptId)fail('ACCESS_DENIED');
    return cap;
  }
  function sameTarget(config,cap) {if(target(config)!==cap)fail('ACCESS_DENIED');}
  const registry=P.createRegistry({
    storage,audit,verifyBase:base=>reader.verifyBase(base),
    authorizeAdmin:ctx=>{live(ctx.cap,true);return true;},
    authorizeConfigure:(_ctx,config)=>{
      live(_ctx.cap,true);sameTarget(config,_ctx.target);
      return approve(config)===true;
    },
  });
  function kill(predicate) {
    if(!predicate)epoch++;
    for(const op of inflight)if(!predicate||predicate(op))op.abort.abort();
  }
  function invalidate(agent) {
    const cap=agents.get(agent);if(!cap)return;
    cap.valid=false;caps.delete(cap.token);kill(op=>op.cap===cap);
    for(const [id,b] of bindings)if(b.cap===cap)bindings.delete(id);
  }
  function attach(key,agent) {
    invalidate(agent);
    const s=inspectSession(key);
    if(!s||s.agent!==agent)return {};
    if(s.role!=='coordinator'&&(s.role!=='worker'||s.authority!=='implementation'||
        s.reviewId||s.followUp||s.projectId!==APPROVED.recipientProjectId))return {};
    const cap={key,agent,root:s.root,projectId:s.projectId,role:s.role,
      taskId:s.taskId,workerId:s.workerId,attemptId:s.attemptId,planIdentity:s.planIdentity,
      token:randomBytes(32).toString('hex'),generation:randomUUID(),valid:true};
    caps.set(cap.token,cap);agents.set(agent,cap);
    return cap.role==='coordinator'?{PROJECT_DESK_SOURCE_ADMIN_TOKEN:cap.token}:{PROJECT_DESK_SOURCE_TOKEN:cap.token};
  }
  async function grant(cap, sourceId, expectedRevision) {
    live(cap);
    if(mutations)fail('SOURCE_BUSY');
    const db=await registry.snapshot();
    live(cap);
    const r=db.sources[0];
    if(!r||r.recipientProjectId!==cap.projectId||r.workerId!==cap.workerId||r.taskId!==cap.taskId||
        (sourceId&&r.sourceId!==sourceId))fail('ACCESS_DENIED');
    if(!r.enabled)fail('SOURCE_REVOKED');
    if(expectedRevision!==undefined&&r.revision!==expectedRevision)fail('REVISION_CHANGED');
    const b=bindings.get(r.sourceId);
    if(!b||b.cap!==cap||b.revision!==r.revision||b.attemptId!==cap.attemptId)fail('ACCESS_DENIED');
    if(approve(r)!==true)fail('ACCESS_DENIED');
    live(cap);
    return r;
  }
  function event(cap,auditContext,kind,phase,extra={}) {
    return {event:kind,phase,at:new Date().toISOString(),...auditContext,
      projectId:cap.projectId,taskId:cap.taskId,workerId:cap.workerId,
      sessionGeneration:cap.generation,...extra};
  }
  async function list(cap,deliver,auditContext) {
    const start=epoch,r=await grant(cap);
    Object.assign(auditContext,{sourceId:r.sourceId,revision:r.revision});
    await audit.record(event(cap,auditContext,'list','success'));
    await grant(cap,r.sourceId,r.revision);
    if(start!==epoch)fail('REVISION_CHANGED');
    return deliver({sources:[{sourceId:r.sourceId,revision:r.revision,paths:[...r.paths],
      maxBytes:r.maxBytes,method:'source_read'}]});
  }
  async function read(cap,args,deliver,signal,auditContext) {
    // Reserve BEFORE any await. Held until helper settlement and all local
    // payload references have been discarded, including on revoke/timeout.
    const lease=limiter.acquire(cap),abort=new AbortController();
    const op={cap,abort},start=epoch;inflight.add(op);
    const cancel=()=>abort.abort();signal?.addEventListener('abort',cancel,{once:true});if(signal?.aborted)cancel();
    let r,result,output,timer,monitor,timedOut=false;
    let checking=false;
    try {
      timer=setTimeout(()=>{timedOut=true;abort.abort();},P.LIMITS.deadlineMs);
      monitor=setInterval(()=>{
        try{live(cap);}catch{abort.abort();}
        if(r&&!checking){checking=true;grant(cap,r.sourceId,r.revision).catch(()=>abort.abort()).finally(()=>{checking=false;});}
      },50);
      r=await grant(cap,args.sourceId);
      Object.assign(auditContext,{sourceId:r.sourceId,revision:r.revision});
      if(r.paths.includes(args.path))auditContext.relativePath=args.path;
      lease.check();if(abort.signal.aborted)fail('SOURCE_REVOKED');
      result=await reader.readFile(r,args.path,{signal:abort.signal});
      lease.check();if(abort.signal.aborted)fail('SOURCE_REVOKED');
      lease.checkPayload(result.byteLength);
      if(result.relativePath!==args.path||result.originalPath!==r.canonicalBase+'/'+args.path||
          result.encoding!=='base64'||typeof result.content!=='string'||
          result.content.length>P.LIMITS.maxBase64Chars||!/^[a-f0-9]{64}$/.test(result.sha256)||
          !['readStartedAt','readCompletedAt','mtimeUtc'].every(k=>
            typeof result[k]==='string'&&Number.isFinite(Date.parse(result[k]))&&new Date(result[k]).toISOString()===result[k]))
        fail('READER_UNAVAILABLE');
      // Revalidate the P2 response without allocating another file-sized raw buffer.
      if(result.content.length!==4*Math.ceil(result.byteLength/3))fail('READER_UNAVAILABLE');
      const digest=createHash('sha256');let count=0;
      // Bounded scratch space, never a second file-sized payload buffer. Also
      // rejects malformed/noncanonical base64 from an injected or broken reader.
      for(let offset=0;offset<result.content.length;offset+=8192) {
        const part=result.content.slice(offset,offset+8192),bytes=Buffer.from(part,'base64');
        if(bytes.toString('base64')!==part)fail('READER_UNAVAILABLE');
        count+=bytes.length;digest.update(bytes);bytes.fill(0);
      }
      if(count!==result.byteLength||digest.digest('hex')!==result.sha256)fail('READER_UNAVAILABLE');
      await grant(cap,r.sourceId,r.revision);
      output={schema:1,sourceId:r.sourceId,revision:r.revision,method:'source_read',
        projectId:cap.projectId,workerId:cap.workerId,taskId:cap.taskId,sessionGeneration:cap.generation,
        relativePath:result.relativePath,originalPath:result.originalPath,
        readStartedAt:result.readStartedAt,readCompletedAt:result.readCompletedAt,
        byteLength:result.byteLength,sha256:result.sha256,encoding:'base64',content:result.content,mtimeUtc:result.mtimeUtc};
      lease.checkOutput(output.content.length,Buffer.byteLength(JSON.stringify(output)));
      await audit.record(event(cap,auditContext,'read','success',{byteLength:result.byteLength,sha256:result.sha256}));
      await grant(cap,r.sourceId,r.revision); // audit may have awaited revoke/stop
      lease.check();if(start!==epoch||abort.signal.aborted)fail('SOURCE_REVOKED');
      return await deliver(output,{signal:abort.signal});
    } catch(error) {
      result=null;output=null;
      fail(timedOut?'READ_TIMEOUT':publicCode(error));
    } finally {clearTimeout(timer);clearInterval(monitor);signal?.removeEventListener('abort',cancel);result=null;output=null;inflight.delete(op);lease.release();}
  }
  let mutationTail=Promise.resolve();
  async function mutate(fn) {
    // Cancel immediately, but take the binding snapshot only at the head of the queue.
    const previous=mutationTail;
    let unlock;
    mutationTail=new Promise(resolve=>{unlock=resolve;});
    mutations++;kill();
    await previous;
    const prior=new Map(bindings);
    bindings.clear();
    try{return await fn();}
    catch(error){
      // These rejects precede save. Never restore on I/O, commit or audit uncertainty.
      if(prior.size&&['REVISION_CHANGED','ACCESS_DENIED'].includes(error?.code)){
        try{
          const r=(await registry.snapshot()).sources[0],b=prior.get(r?.sourceId);
          if(r?.enabled&&b&&b.revision===r.revision&&b.attemptId===b.cap.attemptId&&
             b.cap===target(r)&&approve(r)===true)
            bindings.set(r.sourceId,b);
        }catch{} // no verified binding
      }
      throw error;
    }finally{mutations--;epoch++;unlock();}
  }
  async function handle(envelope,headers,deliver=async value=>value,signal) {
    const auditContext={requestId:randomUUID()};
    let name,cap;
    try {
      if(!envelope||Object.keys(envelope).some(k=>!['root','session','action','args','catalog'].includes(k))||
          !Object.hasOwn(envelope,'args'))fail('INVALID_ARGUMENT');
      name=Object.keys(ACTIONS).find(k=>ACTIONS[k]===envelope.action);
      if(!name)fail('INVALID_ARGUMENT');
      const admin=['source_configure','source_revoke'].includes(name);
      cap=auth(envelope,headers,admin);const args=input(name,envelope.args);
      if(Object.hasOwn(envelope,'catalog')) {
        // Host-only discovery envelope, never a public MCP argument. A live
        // exact assignment capability authorizes names, NOT a source grant.
        if(envelope.catalog!==true||name!=='source_list')fail('INVALID_ARGUMENT');
        live(cap);
        return await deliver({methods:['source_list','source_read']});
      }
      if(name==='source_list')return await list(cap,deliver,auditContext);
      if(name==='source_read')return await read(cap,args,deliver,signal,auditContext);
      if(name==='source_revoke') {
        const result=await mutate(()=>registry.revoke(args,{cap}));
        live(cap,true);return await deliver(result);
      }
      const recipient=target(args);
      if(approve(args)!==true)fail('ACCESS_DENIED');
      const configured=await mutate(async()=>{
        const result=await registry.configure(args,{cap,target:recipient});
        live(cap,true);sameTarget(args,recipient);
        if(approve(args)!==true)fail('ACCESS_DENIED');
        bindings.set(result.sourceId,{cap:recipient,revision:result.revision,attemptId:recipient.attemptId});
        return result;
      });
      return await deliver(configured);
    } catch(error){
      let code=publicCode(error);
      if(cap&&['source_list','source_read'].includes(name)) {
        try {await audit.record(event(cap,auditContext,name==='source_read'?'read':'list','error',{code}));}
        catch{code='AUDIT_UNAVAILABLE';}
      }
      if(cap?.role==='coordinator'&&code==='SOURCE_UNAVAILABLE'&&error.reason==='LEGACY_STORAGE_REQUIRES_MIGRATION'){
        live(cap,true);
        throw Object.assign(Error(code),{code,reason:'LEGACY_STORAGE_REQUIRES_MIGRATION'});
      }
      fail(code);
    }
  }
  return Object.freeze({
    attach,invalidate,handle,
    expired:agent=>agents.has(agent)&&!agents.get(agent).valid,
    // Only nonsecret, local revision/generation; no token in toolsSignature.
    signature:key=>{
      const s=inspectSession(key),cap=s&&agents.get(s.agent);
      if(!cap?.valid)return '';
      return [...bindings].filter(([,b])=>b.cap===cap).map(([id,b])=>id+':'+b.revision+':'+cap.generation).join(',');
    },
    usage:()=>limiter.usage(),
  });
}
module.exports={ACTIONS,schemas,input,APPROVED,verifyApproval,verifyApprovalEvidence,createDiskStorage,createHost,publicCode};
