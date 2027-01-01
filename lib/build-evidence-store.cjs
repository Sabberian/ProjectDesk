'use strict';
// Private to the installed runner. No caller path, GC, receipt key or reuse API.
const fs=require('node:fs'),path=require('node:path');
const {createHash}=require('node:crypto');
const {tree}=require('./native-pack-evidence.cjs');
const {hash,manifest}=require('./runner-receipts.cjs');
const MiB=1024**2,logs=32*MiB,reserve=16*MiB,compact=64*MiB;
const streams=['stdout','stderr'];
const checkout='files/work17-readonly-source/checkout';
function applies(recipe,store){
  const exact=recipe.source===checkout;
  const normalized=path.posix.normalize(recipe.source.replaceAll('\\','/')).replace(/\/+$/,'').toLowerCase();
  check(exact||normalized!==checkout,'source alias');
  if(exact)check(!recipe.local,'isolated checkout required');
  if(store){
    const src=store.resolve(recipe.source),expected=store.resolve(checkout);
    if(exact)directory(src);
    else if(fs.existsSync(expected)){
      const a=fs.statSync(src,{bigint:true}),b=fs.statSync(expected,{bigint:true});
      check(!(a.dev===b.dev&&a.ino===b.ino)&&
        fs.realpathSync.native(src).toLowerCase()!==fs.realpathSync.native(expected).toLowerCase(),'source alias');
    }
  }
  return exact;
}
function treeStopped(closed){return closed===true||closed?.terminal===true;}
function check(ok,label){if(!ok)throw Error('WORK17_EVIDENCE: '+label);}
function directory(p){
  const s=fs.lstatSync(p);
  check(s.isDirectory()&&!s.isSymbolicLink()&&fs.realpathSync.native(p)===path.resolve(p),'directory alias');
  return p;
}
function regular(p,max){
  const s=fs.lstatSync(p);
  check(s.isFile()&&s.nlink===1&&s.size<=max&&fs.realpathSync.native(p)===path.resolve(p),'file identity or size');
  return s;
}
function write(fd,b){
  let n=0;
  while(n<b.length){
    const count=fs.writeSync(fd,b,n,b.length-n);
    check(count>0,'short write');n+=count;
  }
  fs.fsyncSync(fd);
}
function record(dir,name,data,replace=false){
  const p=path.join(dir,name),b=Buffer.from(JSON.stringify(data));
  check(b.length<=65536,'metadata limit');
  if(replace&&fs.existsSync(p))regular(p,65536);
  const fd=fs.openSync(p,replace?'w':'wx',0o600);
  try{write(fd,b);}finally{fs.closeSync(fd);}
  check(fs.readFileSync(p).equals(b),'metadata readback');
}
function read(dir,name){
  const p=path.join(dir,name);
  regular(p,65536);return JSON.parse(fs.readFileSync(p,'utf8'));
}
function budget(recipe,rows,logBytes){
  const bytes=rows.reduce((n,r)=>n+r.size,0);
  check(logBytes<=logs&&bytes+logBytes+reserve<=(recipe.outputMB??200)*MiB&&
    rows.length+32<=(recipe.outputFiles??2000),'output reserve');
}
// Only runner-owned metadata selects the two volumes. PowerShell receives data
// through the environment, never as executable text or caller-supplied flags.
const inspectVolume=String.raw`
$ErrorActionPreference='Stop'
$b=$env:PD_CHECK|ConvertFrom-Json
if($b.file -notmatch '^[A-Z]:\\[^*?\[\]]+\.vhdx$'){throw 'file'}
$v=Get-VHD -Path $b.file
$d=$v|Get-Disk
if(!$v.Attached -or $v.Path -ne $b.file -or $d.IsBoot -or $d.IsSystem -or
   $v.Size -ne 8GB -or $v.DiskIdentifier.ToString() -ne $b.disk){throw 'disk'}
foreach($s in $b.stage,$b.evidence){
  if($s.root -cnotmatch '^[A-Z]:\\$'){throw 'drive'}
  $p=Get-Partition -DriveLetter $s.root[0]
  $vol=$p|Get-Volume
  if($d.Number -ne $p.DiskNumber -or $p.Guid -ne $s.partition -or
     $p.Size -ne $s.size -or $vol.UniqueId -ne $s.volume -or
     $vol.FileSystem -ne 'NTFS' -or $vol.Size -gt $p.Size){throw 'partition'}
}
'bound'
`;
function attest(receipts){
  check(receipts?.root,'host required');
  const file=path.join(directory(receipts.root),'work17-volume.json');
  check(fs.existsSync(file)&&require('node:os').platform()==='win32','hard stage quota unavailable before launch');
  regular(file,4096);
  const json=fs.readFileSync(file,'utf8'),b=JSON.parse(json);
  const {stage,evidence}=b;
  check(b.version===1&&b.cap===8192*MiB&&stage.size===1792*MiB&&
    Number.isSafeInteger(evidence.size)&&evidence.size>=6272*MiB&&evidence.size<=6400*MiB&&
    [b.disk,stage.partition,evidence.partition,stage.volume,evidence.volume].every(x=>typeof x==='string'&&x.trim())&&
    stage.partition!==evidence.partition&&stage.volume!==evidence.volume&&stage.root!==evidence.root,'geometry');
  check(typeof b.file==='string'&&path.isAbsolute(b.file)&&fs.realpathSync.native(b.file)===b.file&&fs.lstatSync(b.file).isFile(),'backing file');
  for(const part of [stage,evidence])check(typeof part.root==='string'&&path.isAbsolute(part.root)&&fs.realpathSync.native(part.root)===part.root,'drive');
  const shell=path.join(process.env.SystemRoot||'C:\\Windows','System32/WindowsPowerShell/v1.0/powershell.exe');
  const result=require('node:child_process').execFileSync(shell,['-NoProfile','-NonInteractive','-Command',inspectVolume],
    {windowsHide:true,timeout:30000,encoding:'utf8',env:{...process.env,PD_CHECK:JSON.stringify(b)}});
  check(result.trim()==='bound','host binding');
  return {binding:hash(b),stage:path.join(stage.root,'ProjectDeskBuilds'),
    vault:path.join(evidence.root,'work17-evidence'),b};
}
function stageEstimate(recipe){
  const w=recipe.workspaceMB??512,o=recipe.outputMB??200;
  check(Number.isSafeInteger(w)&&w>=0&&Number.isSafeInteger(o)&&o>=16&&o<=512&&
    512+w+o+64<=1792,'stage budget');
  return (512+w+o)*MiB;
}
function slots(root){
  if(!fs.existsSync(root))return 0;
  directory(root);
  // Ten exclusive slots, each bounded by 512 MiB output + 64 MiB compact.
  // Never reclaim a slot. An unfinished export may still own the only stage.
  const names=fs.readdirSync(root);
  check(names.length<10,'job quota');
  check(names.every((_,i)=>names.includes(String(i))),'foreign slot');
  for(const name of names){
    check(/^[0-9]$/.test(name),'foreign slot');
    const dir=directory(path.join(root,name));
    const end=read(dir,'end.json');
    check(end.copied===true&&end.cleaned===true,'unresolved quarantine');
    directory(path.join(dir,'output'));
    for(const file of fs.readdirSync(dir)){
      if(file==='output')continue;
      check(/^(start|stage|exit|seal|end|checkpoint[01])\.json$|^unverified$|^(?:final-)?(stdout|stderr)$/.test(file),'foreign evidence');
      regular(path.join(dir,file),file==='unverified'||/^(?:final-)?(stdout|stderr)$/.test(file)?logs:65536);
    }
    check(streams.reduce((n,file)=>{
      const final=path.join(dir,'final-'+file);
      return n+regular(path.join(dir,file),logs).size+(fs.existsSync(final)?regular(final,logs).size:0);
    },fs.existsSync(path.join(dir,'unverified'))?regular(path.join(dir,'unverified'),logs).size:0)<=logs,'log quota');
  }
  return names.length;
}
function requireStageQuota(receipts,recipe){
  check(applies(recipe),'source');
  // Never publish the diagnostic journal, including via its parent directory.
  const output=path.posix.normalize((recipe.output??'').replaceAll('\\','/')).toLowerCase().replace(/\/+$/,'');
  check(output!=='.work'&&output!=='.work/desk-writer'&&!output.startsWith('.work/desk-writer/'),'reserved journal output');
  budget(recipe,[],0);
  const bytes=stageEstimate(recipe),{stage,vault,binding,b}=attest(receipts);
  for(const [part,need] of [[b.stage,bytes],[b.evidence,1088*MiB]]){
    const stat=fs.statfsSync(part.root);
    check(stat.bsize>0&&stat.blocks>=stat.bavail&&stat.bsize*stat.blocks<=part.size&&
      stat.bsize*stat.bavail>=need+compact,'volume budget');
  }
  const backing=fs.statfsSync(path.dirname(b.file));
  check(backing.bsize*backing.bavail>=b.cap+128*MiB,'insufficient backing space');
  const index=slots(vault);
  check(!fs.readdirSync(b.stage.root).some(n=>n.toLowerCase()==='projectdeskbuilds'),'existing quarantine or active writer');
  return {stage,vault,binding,index,bytes,volumeRoot:b.stage.root,volumeIdentity:identity(b.stage.root)};
}
function identity(dir){
  const {dev,ino}=fs.lstatSync(directory(dir),{bigint:true});
  check(ino!==0n,'directory identity');
  return dev+':'+ino;
}
function reserveSlot(receipts,recipe,expected){
  const q=requireStageQuota(receipts,recipe);
  check(expected&&hash(q)===hash(expected),'admission changed');
  // A crash from here on leaves a visible lock or an unfinished slot.
  fs.mkdirSync(q.stage,{mode:0o700});
  const owner=identity(q.stage);
  if(!fs.existsSync(q.vault))fs.mkdirSync(q.vault,{mode:0o700});
  check(slots(q.vault)===q.index,'slot changed');
  const slot=String(q.index),dir=path.join(q.vault,slot);
  fs.mkdirSync(dir,{mode:0o700});
  return {dir:directory(dir),slot,owner,q};
}
function outputPath(stage,recipe){
  directory(stage);
  const p=path.resolve(stage,recipe.output);
  check(!recipe.output.split('/').some(part=>/[. ]$|[~:]/.test(part)),'output alias');
  check(p.startsWith(stage+path.sep),'output containment');
  let current=stage;
  for(const part of path.relative(stage,p).split(path.sep)){
    current=path.join(current,part);
    try{fs.lstatSync(current);}catch(e){if(e.code==='ENOENT')return null;throw e;}
    if(current!==p)directory(current);
  }
  return p;
}
function copyFile(src,dst,row){
  const before=regular(src,row.size),fd=fs.openSync(src,'r');
  const digest=createHash('sha256'),buf=Buffer.allocUnsafe(256*1024);
  try{
    const stat=fs.fstatSync(fd);
    check(before.dev===stat.dev&&before.ino===stat.ino&&stat.size===row.size,'source changed');
    fs.mkdirSync(path.dirname(dst),{recursive:true});
    const out=fs.openSync(dst,'wx',0o600);
    try{
      for(let pos=0;pos<row.size;){
        const n=fs.readSync(fd,buf,0,Math.min(row.size-pos,buf.length),pos);
        check(n>0,'short read');
        const b=buf.subarray(0,n);digest.update(b);
        check(fs.writeSync(out,b)===n,'short copy');pos+=n;
      }
      fs.fsyncSync(out);
    }finally{fs.closeSync(out);}
    check(digest.digest('hex')===row.sha256,'copy changed');
  }finally{fs.closeSync(fd);}
}
function digestFile(p,max){
  regular(p,max);
  return createHash('sha256').update(fs.readFileSync(p)).digest('hex');
}
function checkFiles(dir,seal){
  for(const name of streams){
    const p=path.join(dir,name),row=seal.streams[name];
    check(regular(p,logs).size===row.bytes&&digestFile(p,logs)===row.sha256,'log readback');
  }
  for(const [name,row] of Object.entries(seal.finalStreams||{})){
    if(row.missing)continue;
    const part=seal.streams[name];
    check((row.offset===0||row.offset===part.bytes&&row.prefixSha256===part.sha256)&&
      row.truncated===(row.offset+row.bytes<row.received)&&row.offset+row.bytes<=row.received,'final offset');
    const file=path.join(dir,'final-'+name);
    check(regular(file,logs).size===row.bytes&&digestFile(file,logs)===row.sha256,'final log readback');
  }
  if(seal.unverified?.bytes){
    const p=path.join(dir,'unverified');
    check(!seal.complete&&regular(p,logs).size===seal.unverified.bytes&&
      digestFile(p,logs)===seal.unverified.sha256,'unverified readback');
  }
  check(seal.copied&&hash(tree(path.join(dir,'output')))===seal.outputHash,'output readback');
}
function marker(slot,seal){return '\n[Work17 evidence '+slot+' '+hash(seal)+']';}
function startRecord(binding,slot,job,recipeHash,sourceHash,environment){
  check(job.writerProtocol==='W1','missing W1 protocol');
  return {binding,slot,writerProtocol:'W1',jobId:job.id,projectId:job.projectId,workId:job.workId,
    recipeHash,sourceHash,environment,createdAt:job.createdAt};
}
function exitRecord(job){
  return {exitCode:job.exitCode,signal:job.signal,at:job.commandFinishedAt,writer:job.writer};
}
function isSha256Base64(value){
  if(typeof value!=='string'||value.length!==44)return false;
  const bytes=Buffer.from(value,'base64');
  return bytes.length===32&&bytes.toString('base64')===value;
}
function checkTerminal(dir,job,seal){
  const writer=job.writer;
  check(job.writerProtocol==='W1'&&seal.writerProtocol==='W1'&&seal.jobId===job.id&&
    writer?.terminal===true&&writer.jobId===job.id&&writer.pin===require('./writer-guard.cjs').pin&&
    typeof writer.attempt==='string'&&/^[a-f0-9]{64}$/.test(writer.attempt)&&
    typeof writer.pid==='string'&&/^[1-9]\d{0,9}$/.test(writer.pid)&&isSha256Base64(writer.digest)&&
    Number.isSafeInteger(writer.chunkCount)&&writer.chunkCount>=0&&
    writer.chunkCount===seal.confirmedChunks&&writer.chunkCount===seal.sequence&&
    seal.writer&&hash(writer)===hash(seal.writer),'missing or foreign writer proof');
  check(!seal.finalStreams&&!seal.unverified&&(writer.chunkCount!==0||
    streams.every(name=>seal.streams?.[name]?.bytes===0)),'unframed streams');
  const at=job.commandFinishedAt;
  check(job.exitCode===0&&seal.exitCode===job.exitCode&&job.signal===null&&seal.signal===job.signal&&
    typeof at==='string'&&Number.isFinite(Date.parse(at))&&new Date(at).toISOString()===at&&
    seal.commandFinishedAt===at&&hash(read(dir,'exit.json'))===hash(exitRecord(job)),'foreign exit record');
}
function verify(receipts,job,receipt){
  const slot=job.diagnostics?.slot;
  check(typeof slot==='string'&&/^[0-9]$/.test(slot),'slot');
  const {vault,binding}=attest(receipts);
  const dir=directory(path.join(directory(vault),slot)),seal=read(dir,'seal.json');
  const start=startRecord(binding,slot,job,receipt.recipeHash,receipt.sourceHash,receipt.environment);
  check(seal.binding===binding&&seal.slot===slot&&hash(read(dir,'start.json'))===hash(start),'foreign binding or slot');
  const end=read(dir,'end.json');
  checkTerminal(dir,job,seal);
  check(job.finishedAt&&job.commandFinishedAt&&job.terminal===true&&job.exitCode===0&&
    job.diagnostics.complete===true&&seal.workId===job.workId&&
    seal.complete&&seal.terminal&&seal.exitCode===0&&seal.jobId===receipt.jobId&&
    seal.projectId===receipt.projectId&&seal.recipeHash===receipt.recipeHash&&
    seal.sourceHash===receipt.sourceHash&&seal.environment===receipt.environment&&
    seal.outputHash===receipt.artifacts?.manifestHash&&end.copied&&end.receiptId===receipt.id&&
    end.status==='completed'&&job.log.endsWith(marker(slot,seal)),'incomplete or foreign seal');
  checkFiles(dir,seal);
}
class Diagnostics{
  constructor(receipts,recipe,job,source,environment,expected){
    check(job.writerProtocol==='W1','missing W1 protocol');
    const {dir,slot,owner,q}=reserveSlot(receipts,recipe,expected);
    this.root=q.stage;this.owner=owner;this.receipts=receipts;
    this.quarantineBytes=1792*MiB;
    this.stageLimit=q.bytes;
    this.volumeRoot=q.volumeRoot;this.volumeIdentity=q.volumeIdentity;
    this.dir=dir;this.slotIdentity=identity(dir);this.slot=slot;this.recipe=recipe;
    this.identity=startRecord(q.binding,slot,job,hash(recipe),hash(source),environment);
    this.seq=0;this.bytes=0;this.parts={};this.copied=false;
    record(dir,'start.json',this.identity);
    for(const name of streams){
      const file=path.join(dir,name);
      fs.closeSync(fs.openSync(file,'wx',0o600));
      this.parts[name]={file,bytes:0,chunks:0,digest:createHash('sha256')};
    }
    job.diagnostics={slot,complete:false};
  }
  stage(stage){
    check(path.dirname(stage)===this.root&&identity(this.root)===this.owner,'stage root');
    this.stagePath=stage;this.stageIdentity=identity(stage);
    record(this.dir,'stage.json',{stage,limit:this.stageLimit,quarantineBytes:this.quarantineBytes});
  }
  cleanup(){
    check(this.copied&&this.sealed&&!this.exportFailed&&
      attest(this.receipts).binding===this.identity.binding&&identity(this.root)===this.owner&&
      identity(this.stagePath)===this.stageIdentity&&identity(this.dir)===this.slotIdentity,'stage identity changed');
    const seal=read(this.dir,'seal.json');
    check(hash(seal)===this.sealHash,'seal changed before cleanup');
    checkFiles(this.dir,seal);
    fs.rmSync(this.stagePath,{recursive:true,maxRetries:5,retryDelay:100});
    fs.rmdirSync(this.root);
    this.cleaned=true;
  }
  checkVolume(){
    // Only the attested drive root is outside the writer's mutable subtree.
    const root=this.volumeRoot;
    check(identity(root)===this.volumeIdentity,'stage volume changed');
    const {blocks,bsize,bfree}=fs.statfsSync(root);
    check([blocks,bsize,bfree].every(Number.isSafeInteger)&&blocks>0&&bsize>0&&
      bfree>=0&&bfree<=blocks&&blocks*bsize<=this.quarantineBytes,'stage volume geometry');
    const used=(blocks-bfree)*bsize;
    check(used<=this.stageLimit,'stage limit');
    return used;
  }
  checkStage(){
    let bytes=0;
    const dirs=[directory(this.stagePath)];
    while(dirs.length){
      const dir=dirs.pop();
      let files;
      try{
        const current=fs.lstatSync(dir);
        if(current.isSymbolicLink()||!current.isDirectory())continue;
        files=fs.readdirSync(dir);
      }catch(e){if(dir!==this.stagePath&&e.code==='ENOENT')continue;throw e;}
      for(const file of files){
        const p=path.join(dir,file);
        let s;
        try{s=fs.lstatSync(p);}catch(e){if(e.code==='ENOENT')continue;throw e;}
        // Adversarial fixtures create transient junctions. Never follow their targets.
        if(s.isSymbolicLink())continue;
        if(s.isDirectory())dirs.push(p);
        else{
          bytes+=s.size;
          check(s.isFile()&&bytes<=this.stageLimit,'stage limit');
        }
      }
    }
    return bytes;
  }
  exit(job){record(this.dir,'exit.json',exitRecord(job));}
  state(){
    return Object.fromEntries(streams.map(name=>{
      const s=this.parts[name];
      return [name,{bytes:s.bytes,chunks:s.chunks,sha256:s.digest.copy().digest('hex')}];
    }));
  }
  append(name,b){
    const s=this.parts[name];
    const room=this.remaining();
    const data=b.subarray(0,room);
    if(data.length){
      check(regular(s.file,logs).size===s.bytes,'offset');
      // Charge the full attempt even if write, fsync or close fails after persisting bytes.
      // Only a confirmed append advances the stream offset and digest.
      this.bytes+=data.length;
      const fd=fs.openSync(s.file,'a');
      try{write(fd,data);}finally{fs.closeSync(fd);}
      s.digest.update(data);s.bytes+=data.length;s.chunks++;
      // Alternate checkpoints so a torn last write leaves the previous durable offset.
      this.seq++;
      record(this.dir,'checkpoint'+(this.seq%2)+'.json',
        {sequence:this.seq,stream:name,streams:this.state()},true);
    }
    check(data.length===b.length,'log limit');return data;
  }
  remaining(){
    return Math.max(0,Math.min(logs,(this.recipe.outputMB??200)*MiB-reserve)-this.bytes);
  }
  // Each record is a JSON line followed by exactly "bytes" raw bytes.
  unverifiedDelta(stream,seq,data){
    const row=this.unverified??={bytes:0,chunks:0,truncated:false};
    const room=this.remaining();
    if(row.truncated||row.failed)return;
    const header=bytes=>Buffer.from(JSON.stringify({stream,seq:Number.isSafeInteger(seq)?seq:null,
      received:data.length,bytes})+'\n');
    const n=Math.min(data.length,Math.max(0,room-header(data.length).length));
    if(n<data.length)row.truncated=true;
    if(!n)return;
    const record=Buffer.concat([header(n),data.subarray(0,n)]);
    const file=path.join(this.dir,'unverified');
    this.bytes+=record.length;
    try{
      if(row.bytes)check(regular(file,logs).size===row.bytes,'unverified offset');
      const fd=fs.openSync(file,row.bytes?'a':'wx',0o600);
      try{write(fd,record);}finally{fs.closeSync(fd);}
      (this.unverifiedHash??=createHash('sha256')).update(record);
      row.bytes+=record.length;row.chunks++;
      row.sha256=this.unverifiedHash.copy().digest('hex');
    }catch(error){row.failed=true;throw error;}
  }
  delta(p,untrusted=false){
    check(!this.streamsFinished,'late delta');
    check(streams.includes(p.stream),'stream');
    const raw=p.deltaBase64??p.data;
    check(typeof raw==='string'&&raw.length>0&&raw.length<=Math.ceil(logs/3)*4,'delta');
    const bytes=Buffer.from(raw,'base64');
    check(bytes.toString('base64')===raw,'invalid base64');
    const seq=p.sequence??p.seq;
    if(untrusted||this.unverified||!Number.isSafeInteger(seq)||seq!==this.seq){
      this.unverifiedDelta(p.stream,seq,bytes);
      if(untrusted)return;
      throw Error('WORK17_EVIDENCE: sequence gap');
    }
    const saved=this.append(p.stream,bytes);
    check(!p.capReached&&!p.truncated,'stream cap');return saved;
  }
  preserveFinal(result){
    if(this.finalStreams)return;
    this.finalStreams={};
    this.exportFailed=true;
    let room=this.remaining();
    const offsets={};
    let exportError;
    const values=streams.map(name=>{
      if(typeof result?.[name]!=='string')return null;
      const value=require('./writer-guard.cjs').bytes(result,name),part=this.parts[name];
      // Only reference a complete, verified byte prefix in the durable delta log.
      let offset=0,prefixSha256=null,prefixError;
      try{
        const prefix=part.digest.copy().digest('hex');
        if(part.bytes<=value.length&&
          createHash('sha256').update(value.subarray(0,part.bytes)).digest('hex')===prefix&&
          regular(part.file,logs).size===part.bytes&&digestFile(part.file,logs)===prefix){
          offset=part.bytes;
          prefixSha256=prefix;
        }
      }catch(error){
        // Keep this stream from byte zero and still attempt both final writes.
        prefixError=error.code||'prefix verification failed';
        exportError??=error;
      }
      offsets[name]={offset,prefixSha256,...(prefixError?{prefixError}:{})};
      return value.subarray(offset);
    });
    const first=Math.min(values[0]?.length??0,Math.max(Math.floor(room/2),room-(values[1]?.length??0)));
    for(const [index,name] of streams.entries()){
      const value=values[index];
      if(!value){this.finalStreams[name]={missing:true};continue;}
      const data=value.subarray(0,index?room:first);
      // Reserve before writing. A failed write may have persisted a partial file.
      room-=data.length;this.bytes+=data.length;
      try{
        const file=path.join(this.dir,'final-'+name);
        const fd=fs.openSync(file,'wx',0o600);
        try{write(fd,data);}finally{fs.closeSync(fd);}
        check(fs.readFileSync(file).equals(data),'final readback');
        this.finalStreams[name]={...offsets[name],bytes:data.length,
          received:offsets[name].offset+value.length,truncated:data.length!==value.length,
          sha256:createHash('sha256').update(data).digest('hex')};
      }catch(error){
        this.finalStreams[name]={...offsets[name],missing:true,writeFailed:true};
        exportError??=error;
      }
    }
    if(exportError)throw exportError;
    this.exportFailed=!!this.unverified?.failed||!!this.unverified?.truncated||Object.values(this.finalStreams).some(x=>x.missing||x.truncated);
  }
  finishStreams(result,_tail,priorError){
    try{
      if(priorError)throw priorError;
      this.validateStreams(result);
    }catch(error){
      this.streamsFinished=false;
      this.preserveFinal(result);
      throw error;
    }
  }
  validateStreams(result){
    this.streamsFinished=false;
    check(result.chunkCount===this.seq,'missing chunk');
    let truncated=result.truncated||result.outputTruncated||result.capReached;
    for(const name of streams){
      const value=result[name],s=this.parts[name];
      check(typeof value==='string','missing stream');
      truncated||=result[name+'Truncated'];
      const b=require('./writer-guard.cjs').bytes(result,name);
      check(result.chunkCount!==0||b.length===0,'unframed streams');
      check(s.bytes===b.length&&s.digest.copy().digest('hex')===
        createHash('sha256').update(b).digest('hex'),'stream mismatch');
    }
    check(!truncated,'truncated');
    this.confirmedChunks=result.chunkCount;
    this.streamsFinished=true;
  }
  capture(stage,terminal){
    check(terminal,'writers not confirmed stopped');
    check(stage&&stage===this.stagePath&&identity(this.root)===this.owner&&
      identity(stage)===this.stageIdentity,'stage changed');
    this.checkStage(); // also on failed command before a second copy is made
    const out=path.join(this.dir,'output');
    fs.mkdirSync(out);
    const src=stage&&outputPath(stage,this.recipe);
    if(src){
      const single=!fs.lstatSync(src).isDirectory();
      const measure=()=>{
        if(!single)return tree(src);
        const size=regular(src,512*MiB).size;
        return [{path:path.basename(src),size,sha256:manifest(src)[0].sha256}];
      };
      const rows=measure();budget(this.recipe,rows,this.bytes);
      for(const row of rows)copyFile(single?src:path.join(src,row.path),path.join(out,row.path),row);
      this.outputHash=hash(rows);
      check(hash(measure())===this.outputHash&&hash(tree(out))===this.outputHash,'export readback');
      this.present=rows.length>0;
    }else this.outputHash=hash([]);
    this.copied=true;return out;
  }
  seal(job,complete){
    const seal={...this.identity,writer:job.writer,terminal:job.terminal===true,exitCode:job.exitCode??null,
      signal:job.signal??null,commandFinishedAt:job.commandFinishedAt,reason:job.reason,error:job.error?.slice(0,2048),
      ...(this.unverified?{unverified:this.unverified}:{}),finalStreams:this.finalStreams,sequence:this.seq,confirmedChunks:this.confirmedChunks,streams:this.state(),copied:this.copied,outputHash:this.outputHash,complete};
    if(complete)check(this.present&&job.terminal&&job.exitCode===0&&!job.signal&&
      !this.unverified&&!this.finalStreams&&this.streamsFinished&&job.reason==='terminal','nonterminal seal');
    if(complete){
      check(hash(read(this.dir,'start.json'))===hash(this.identity),'foreign start record');
      checkTerminal(this.dir,job,seal);
    }
    if(this.copied)checkFiles(this.dir,seal);
    record(this.dir,'seal.json',seal);
    this.sealHash=hash(seal);this.sealed=true;job.diagnostics.complete=complete;
    if(complete)job.log=(job.log+marker(this.slot,seal)).slice(-512000);
  }
  end(job){
    check(identity(this.dir)===this.slotIdentity,'slot changed');
    const cleaned=this.cleaned===true;
    if(!cleaned)job.diagnostics.quarantined=true;
    record(this.dir,'end.json',{cleaned,status:job.status,reason:job.reason,receiptId:job.receiptId,
      copied:this.copied&&this.sealed===true&&!this.exportFailed,error:job.error?.slice(0,2048),finishedAt:job.finishedAt});
  }
}
module.exports={requireStageQuota,treeStopped,applies,Diagnostics,verify,budget};
