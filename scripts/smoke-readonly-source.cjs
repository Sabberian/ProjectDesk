'use strict';
// P4 authored preparation; execute only in the approved isolated P5 stage.
// Hashes/this report prove byte identity, NOT host verification of a receipt.
const fs=require('node:fs'),path=require('node:path');
const {createHash}=require('node:crypto');
const root=path.resolve(__dirname,'..');
const nativeRelative='assets/native/win32-x64';
const names=['readonly-source.exe','readonly-source.json'];
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
function demand(ok,message){if(!ok)throw Error('READONLY_SOURCE_PACKAGE: '+message);}
function exact(value,keys){
 demand(value&&typeof value==='object'&&!Array.isArray(value)&&
  Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k)),'manifest keys');
}
function regular(file,max){
 const s=fs.lstatSync(file,{bigint:true});
 demand(s.isFile()&&s.nlink===1n&&s.size>0n&&s.size<=BigInt(max)&&
  fs.realpathSync.native(file)===path.resolve(file),'file type/size');
 const fd=fs.openSync(file,'r');
 const same=t=>demand(['dev','ino','size','mtimeNs','ctimeNs','nlink'].every(k=>s[k]===t[k]),'file changed');
 try{
  same(fs.fstatSync(fd,{bigint:true}));
  const bytes=Buffer.alloc(Number(s.size));
  for(let pos=0;pos<bytes.length;){
   const n=fs.readSync(fd,bytes,pos,bytes.length-pos,pos);
   demand(n>0,'short read');pos+=n;
  }
  same(fs.fstatSync(fd,{bigint:true}));same(fs.lstatSync(file,{bigint:true}));
  return bytes;
 }finally{fs.closeSync(fd);}
}
function directoryChain(dir){
 const absolute=path.resolve(dir);
 for(let current=absolute;;current=path.dirname(current)){
  const s=fs.lstatSync(current);
  demand(s.isDirectory()&&!s.isSymbolicLink(),'directory link/type');
  demand(fs.realpathSync.native(current).toLowerCase()===current.toLowerCase(),'directory alias');
  if(path.dirname(current)===current)break;
 }
 return absolute;
}
function newDirectoryParent(dir){
 let current=path.resolve(dir);
 while(!fs.existsSync(current)){
  const parent=path.dirname(current);demand(parent!==current,'missing ancestor');current=parent;
 }
 directoryChain(current);
}
function readPair(executable,manifest){
 directoryChain(path.dirname(executable));directoryChain(path.dirname(manifest));
 const manifestBytes=regular(manifest,4096),m=JSON.parse(manifestBytes.toString('utf8'));
 exact(m,['schema','protocol','version','sha256','windowsValidation']);
 exact(m.windowsValidation,['status','receiptSha256']);
 demand(m.schema===1&&m.protocol===1&&m.version==='pdr-1.0.0','protocol/version');
 demand(typeof m.sha256==='string'&&/^[a-f0-9]{64}$/.test(m.sha256),'helper digest');
 const v=m.windowsValidation;
 demand((v.status==='pending'&&v.receiptSha256===null)||
  (v.status==='passed'&&typeof v.receiptSha256==='string'&&/^[a-f0-9]{64}$/.test(v.receiptSha256)),
  'validation shape');
 const bytes=regular(executable,8*1024*1024);
 demand(bytes.length>=64&&bytes[0]===0x4d&&bytes[1]===0x5a,'PE header');
 const pe=bytes.readUInt32LE(0x3c);
 demand(pe>=64&&pe<=bytes.length-6&&bytes.readUInt32LE(pe)===0x00004550&&
  bytes.readUInt16LE(pe+4)===0x8664,'Windows x64 PE');
 demand(sha(bytes)===m.sha256,'helper hash mismatch');
 return {manifest:m,bytes,manifestBytes,nativeResources:[
  {path:nativeRelative+'/'+names[0],size:bytes.length,sha256:m.sha256},
  {path:nativeRelative+'/'+names[1],size:manifestBytes.length,sha256:sha(manifestBytes)},
 ]};
}
function pending(pair){
 demand(pair.manifest.windowsValidation.status==='pending','only disabled pending candidate supported');
}
function inspectNative(app){
 const dir=path.join(app,nativeRelative);directoryChain(dir);
 demand(JSON.stringify(fs.readdirSync(dir).sort())===JSON.stringify([...names].sort()),'unexpected native payload');
 return readPair(path.join(dir,names[0]),path.join(dir,names[1]));
}
const {tree,policy,hostFiles,verifyRuntimePackage}=require('../lib/native-pack-evidence.cjs');
const {hash}=require('../lib/runner-receipts.cjs');
const work=path.join(root,'.work');
const input=path.join(work,'work17-input'),output=path.join(work,'work17-release');
const fixed='resources/app/'+nativeRelative+'/';
function imageManifest(dir,profile){
 directoryChain(dir);
 const files=tree(dir);
 const lib=path.join(root,'lib');
 directoryChain(lib);
 for(const name of hostFiles(fs.readdirSync(lib).map(file=>'lib/'+file)))
  matchFile(files,'resources/app/'+name,regular(path.join(root,name),8*1024*1024));
 const app=path.join(dir,'resources/app');
 directoryChain(app);
 matchFile(files,'resources/app/package-lock.json',regular(path.join(root,'package-lock.json'),8*1024*1024));
 const metadata=regular(path.join(app,'package.json'),1024*1024);
 matchFile(files,'resources/app/package.json',metadata);
 const pkg=verifyRuntimePackage(regular(path.join(root,'package.json'),1024*1024),metadata);
 const source=require('../package.json');
 demand(pkg.name===source.name&&pkg.version===source.version&&pkg.main===source.main,'package metadata');
 for(const row of files){
  demand(!/(^|\/)(?:tests?|\.work|intake|specs?|profiles?|user data|audit|projects?\.sqlite)(\/|$)|\.(?:sqlite3?|db)(?:-(?:journal|shm|wal))?$|(^|\/)audit\.jsonl?$/i.test(row.path),'forbidden image content');
  if(/\/assets\/native\/|(^|\/)readonly-source\.(exe|json)$/i.test(row.path))
   demand(profile!=='host-only'&&names.some(name=>row.path===fixed+name),'unexpected native resource');
 }
 require('../lib/host-image-inputs.cjs').checkFiles(files,tree(lib).map(r=>({...r,path:'lib/'+r.path})));
 require('../lib/writer-image.cjs').verifyWriterImage(dir,files,require('../lib/writer-guard.cjs').pin);
 demand(files.some(r=>r.path==='ProjectDesk.exe'&&r.size>0),'missing application');
 return {version:pkg.version,files,totalBytes:files.reduce((n,r)=>n+r.size,0),fileCount:files.length};
}
function matchFile(files,name,bytes){
 const row=files.find(r=>r.path===name);
 demand(row&&row.size===bytes.length&&row.sha256===sha(bytes),'image mismatch '+name);
}
// Check consistency only. The installed host owns authentication, admission,
// the exact allowed delta, publication and the subsequent receipt check.
function releaseGate(pair,dir,image,pins){
 const v=pair.manifest.windowsValidation;
 demand(v.status==='passed','native Windows validation pending');
 const rows=tree(dir),proof=regular(path.join(dir,'D1.json'),65536);
 matchFile(rows,'D1.json',proof);
 const d=JSON.parse(proof.toString('utf8'));
 const ids='projectId workId reviewId receiptId testJobId packJobId'.split(' ');
 const digests='baseline approval decisionHash criteriaHash policyHash sourceHash receiptSha256 testRecipeHash packRecipeHash environment inventoryHash testsHash evidenceHash helper pending passed imageHash'.split(' ');
 exact(d,['schema','complete',...ids,...digests]);
 demand(d.schema===1&&d.complete===false&&ids.every(k=>typeof d[k]==='string'&&
  /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(d[k]))&&
  digests.every(k=>typeof d[k]==='string'&&/^[a-f0-9]{64}$/.test(d[k])),'D1 shape');
 const {APPROVED}=require('../lib/readonly-source-host.cjs');
 demand(d.projectId===APPROVED.projectId&&d.workId===APPROVED.workId&&
  d.approval===APPROVED.combinedHash&&d.sourceHash===hash(tree(root,true)),'source scope');
 demand(d.testJobId!==d.packJobId&&d.policyHash===hash(pins)&&
  ['reviewId','baseline','sourceHash','testRecipeHash','inventoryHash'].every(k=>d[k]===pins[k]),'policy mismatch');
 const wanted=image.files.map(r=>({...r,path:'image/'+r.path}));
 demand(d.helper===sha(pair.bytes)&&d.passed===sha(pair.manifestBytes)&&d.pending!==d.passed&&
  v.receiptSha256===d.receiptSha256&&d.imageHash===hash(wanted)&&
  rows.length===wanted.length+1&&hash(rows.slice(1))===d.imageHash,'release bytes');
 return rows;
}
function candidatePath(){
 const candidate=path.resolve(require('./package-location.cjs'));
 demand(candidate===path.join(root,'dist','v'+require('../package.json').version,'ProjectDesk-win32-x64'),'candidate path');
 return candidate;
}
async function inspectCandidate({profile,stage,pins}={}){
 demand(process.platform==='win32'&&process.arch==='x64','requires Windows x64');
 const release=profile==='native-enabled',disabled=profile==='host-only';
 demand(release||disabled||profile==='pending-candidate','explicit profile required');
 demand(release?(stage===input||stage===output):stage===undefined,'invalid stage');
 const candidate=release?path.join(stage,'image'):candidatePath(),app=path.join(candidate,'resources/app');
 directoryChain(app);
 const image=imageManifest(candidate,profile);
 const pair=disabled?null:inspectNative(app);
 if(pair)for(const r of pair.nativeResources)
  demand(image.files.some(f=>f.path==='resources/app/'+r.path&&f.size===r.size&&f.sha256===r.sha256),'native snapshot');
 if(release)releaseGate(pair,stage,image,pins);
 else{
  if(pair)pending(pair);
  else demand(!fs.existsSync(path.join(app,nativeRelative)),'host-only reader present');
  const reader=require(path.join(app,'lib/readonly-source-reader.cjs'));
  demand(reader.VERSION==='pdr-1.0.0'&&reader.PROTOCOL===1,'packaged wrapper version');
  let refused=false;
  try{await reader.verifyBase(path.join(work,'work17-readonly-source/never-opened').replaceAll('\\','/'));}
  catch(e){demand(e.code==='READER_UNAVAILABLE','unexpected disabled denial');refused=true;}
  demand(refused,'disabled helper was enabled');
 }
 demand(hash(tree(candidate))===hash(image.files),'image changed during inspection');
 return {schema:1,kind:'candidate-byte-inspection',profile,version:image.version,hostReceiptVerified:false,
  readerEnabled:release,validation:pair?.manifest.windowsValidation.status??'absent',
  nativeResources:pair?.nativeResources??[],imageHash:hash(image.files),
  ...image,exportLimitBytes:512*1024**2,imageOnlyHeadroomBytes:512*1024**2-image.totalBytes};
}
// The child can only stage an untrusted proposal. Builds.publish rechecks
// the approved source, test receipt, inputs and outputs after child exit.
async function stageNative(args){
 const pins=policy({source:'files/work17-readonly-source/checkout',output:'.work/work17-release',
  command:'$node',network:false,args:['scripts/pack.cjs',...args]});
 directoryChain(input);
 const rows=tree(input),seal=hash(rows);
 await inspectCandidate({profile:'native-enabled',stage:input,pins});
 fs.mkdirSync(output);
 for(const row of rows){
  const from=path.join(input,row.path),to=path.join(output,row.path);
  directoryChain(path.dirname(from));
  fs.mkdirSync(path.dirname(to),{recursive:true});directoryChain(path.dirname(to));
  const fd=fs.openSync(from,'r');
  try{
   const before=fs.fstatSync(fd,{bigint:true});
   demand(before.isFile()&&before.nlink===1n&&before.size===BigInt(row.size),'input identity');
   const dest=fs.openSync(to,'wx');
   try{
    const digest=createHash('sha256'),buf=Buffer.alloc(Math.min(row.size,1024*1024));
    for(let pos=0;pos<row.size;){
     const n=fs.readSync(fd,buf,0,Math.min(row.size-pos,buf.length),pos);
     demand(n>0&&fs.writeSync(dest,buf,0,n,pos)===n,'short transfer');
     digest.update(buf.subarray(0,n));pos+=n;
    }
    const after=fs.fstatSync(fd,{bigint:true}),named=fs.lstatSync(from,{bigint:true});
    demand(digest.digest('hex')===row.sha256&&['dev','ino','size','mtimeNs','ctimeNs','nlink']
     .every(k=>before[k]===after[k]&&before[k]===named[k]),'changed transfer');
   }finally{fs.closeSync(dest);}
  }finally{fs.closeSync(fd);}
 }
 const report=await inspectCandidate({profile:'native-enabled',stage:output,pins});
 demand(hash(tree(root,true))===pins.sourceHash&&hash(tree(input))===seal&&hash(tree(output))===seal,'stage delta');
 console.log(JSON.stringify({kind:'untrusted-stage',hostReceiptVerified:false,seal,nativeResources:report.nativeResources}));
 return [output];
}
function imageRecord(report){
 demand(report.profile==='host-only'&&!report.readerEnabled&&report.nativeResources.length===0,'host-only image required');
 return Buffer.from(JSON.stringify({profile:report.profile,version:report.version,readerEnabled:false,
  nativeResources:[],imageHash:report.imageHash,fileCount:report.fileCount,totalBytes:report.totalBytes}));
}
function imageRecordPath(){return path.join(path.dirname(candidatePath()),'host-only-image.json');}
async function checkInstaller(profile){
 demand(profile==='host-only','native installer requires host-controlled R1 handoff');
 const record=imageRecord(await inspectCandidate({profile}));
 demand(regular(imageRecordPath(),4096).equals(record),'host-only manifest mismatch');
 return record;
}
function profileArg(args){
 demand(args.length===1&&['--host-only','--pending-candidate'].includes(args[0]),'expected --host-only or --pending-candidate');
 return args[0].slice(2);
}
if(require.main===module){
 Promise.resolve().then(()=>inspectCandidate({profile:profileArg(process.argv.slice(2))}))
  .then(report=>console.log(JSON.stringify(report))).catch(e=>{console.error(e.message);process.exitCode=1;});
}
module.exports={imageRecord,imageRecordPath,checkInstaller,readPair,pending,inspectNative,imageManifest,candidatePath,inspectCandidate,directoryChain,newDirectoryParent,nativeRelative,stageNative,profileArg};
