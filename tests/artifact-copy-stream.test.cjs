'use strict';
// Run only through the approved test route; fixtures never use a real profile.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const {artifactCopy,validate}=require('../lib/artifact-copy.cjs');
const {tempPath}=require('../lib/artifact-copy-commit.cjs');
const S=require('../lib/artifact-copy-stream.cjs');
const sandbox=path.resolve(__dirname,'../.work/artifact-copy-stream-tests');
function fixture(t,size=2*S.CHUNK_SIZE+17){
  fs.mkdirSync(sandbox,{recursive:true});
  const root=fs.mkdtempSync(path.join(sandbox,'copy-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const worker=path.join(root,'worker'),source=path.join(worker,'files/in/a');
  fs.mkdirSync(path.dirname(source),{recursive:true});
  const fd=fs.openSync(source,'wx'),chunk=Buffer.alloc(S.CHUNK_SIZE),hash=createHash('sha256');
  for(let i=0;i<chunk.length;i++)chunk[i]=i%251;
  try{for(let left=size;left>0;){
    const n=Math.min(left,chunk.length);let written=0;
    while(written<n)written+=fs.writeSync(fd,chunk,written,n-written);
    hash.update(chunk.subarray(0,n));left-=n;
  }}finally{fs.closeSync(fd);}
  const a={sourcePath:'files/in/a',path:'files/out/a',expectedSourceHash:hash.digest('hex'),expectedSize:size,expectedHash:null};
  const ctx={workerRoot:worker,originalRoot:root,workerId:'worker',workId:'work',mappingId:'map',
    active:true,approved:true,readPaths:['files/in'],writePaths:['files/out'],goalPaths:['files'],
    resolveMapped:p=>path.join(worker,p)};
  const target=path.join(worker,a.path);
  return {root,worker,source,target,a,ctx,temp:tempPath(target,a),
    call:(args=a,get=()=>ctx)=>artifactCopy(args,args,get)};
}
function patch(method,replacement,fn){
  const original=fs[method];fs[method]=replacement(original);
  try{return fn();}finally{fs[method]=original;}
}
function isTempFd(f,fd){return fs.existsSync(f.temp)&&fs.fstatSync(fd).ino===fs.statSync(f.temp).ino&&fs.fstatSync(fd).dev===fs.statSync(f.temp).dev;}
function absent(f){assert(!fs.existsSync(f.target));assert(!fs.existsSync(f.temp));}
test('128 MiB constant and invalid sizes fail before context or filesystem',()=>{
  assert.equal(S.MAX,134217728);
  const a={sourcePath:'files/in/a',path:'files/out/a',expectedSourceHash:'a'.repeat(64),expectedSize:0,expectedHash:null};
  for(const size of [134217729,-1,0.5,'1',null,true,NaN,Infinity,{},[]]){
    const b={...a,expectedSize:size};
    assert.throws(()=>artifactCopy(b,b,()=>assert.fail('context accessed')),/invalid_size/);
  }
  for(const size of [0,26214400,26214401,34016795,134217728])
    assert.doesNotThrow(()=>validate({...a,expectedSize:size},a));
});
for(const size of [0,26214400,34016795,134217728]){
  test('stream create and verified noop at '+size+' bytes with bounded IO',t=>{
    const f=fixture(t,size),alloc=Buffer.alloc,unsafe=Buffer.allocUnsafe,concat=Buffer.concat;
    let reads=0,writes=0,allocations=0;
    Buffer.alloc=function(n,...args){assert(n<=S.CHUNK_SIZE,'file-sized allocation');allocations++;return alloc(n,...args);};
    Buffer.allocUnsafe=function(n,...args){assert(n<=S.CHUNK_SIZE,'file-sized allocation');return unsafe(n,...args);};
    Buffer.concat=()=>assert.fail('whole-file concat');
    try{
      patch('readFileSync',()=>()=>assert.fail('whole-file read'),()=>patch('readSync',original=>(fd,b,offset,length,position)=>{
        assert(length<=S.CHUNK_SIZE);assert(b.length<=S.CHUNK_SIZE);reads++;
        return original(fd,b,offset,length,position);
      },()=>patch('writeSync',original=>(fd,b,offset,length,position)=>{
        assert(length<=S.CHUNK_SIZE);assert(b.length<=S.CHUNK_SIZE);writes++;
        return original(fd,b,offset,length,position);
      },()=>{
        assert.equal(f.call().status,'created');
        const before=fs.statSync(f.target);
        assert.equal(f.call({...f.a,expectedHash:f.a.expectedSourceHash}).status,'verified_noop');
        const after=fs.statSync(f.target);
        assert.equal(after.ino,before.ino);assert.equal(after.mtimeMs,before.mtimeMs);
        assert.throws(()=>f.call(),/destination_conflict/);
      })));
    }finally{Buffer.alloc=alloc;Buffer.allocUnsafe=unsafe;Buffer.concat=concat;}
    assert(reads>0);assert(allocations>0);if(size)assert(writes>0);
    assert.equal(S.scan(f.target,size).hash,f.a.expectedSourceHash);
    assert.equal(fs.statSync(f.target).nlink,1);assert(!fs.existsSync(f.temp));
  });
}
test('wrong size and SHA leave no target or owned temp',t=>{
  const f=fixture(t);
  for(const extra of [{expectedSize:f.a.expectedSize-1},{expectedSize:f.a.expectedSize+1},{expectedSourceHash:'0'.repeat(64)}]){
    assert.throws(()=>f.call({...f.a,...extra}));absent(f);
  }
});
test('short reads and partial writes preserve exact content',t=>{
  const f=fixture(t);let shortReads=0,shortWrites=0;
  patch('readSync',original=>(fd,b,o,n,p)=>{shortReads++;return original(fd,b,o,Math.min(n,997),p);},
    ()=>patch('writeSync',original=>(fd,b,o,n,p)=>{shortWrites++;return original(fd,b,o,Math.min(n,127),p);},
      ()=>assert.equal(f.call().status,'created')));
  assert(shortReads>2);assert(shortWrites>2);
  assert.equal(S.scan(f.target,f.a.expectedSize).hash,f.a.expectedSourceHash);
});
test('zero progress and failure after partial write clean owned temp',t=>{
  for(const zero of [false,true]){
    const f=fixture(t);let writes=0;
    patch('writeSync',original=>(...args)=>{
      if(isTempFd(f,args[0])&&++writes===2){if(zero)return 0;throw Object.assign(Error('partial failure'),{code:'ENOSPC'});}
      return original(...args);
    },()=>assert.throws(()=>f.call(),zero?/write_no_progress/:/partial failure/));
    assert.equal(writes,2);absent(f);
  }
});
test('read failure in temp readback cleans owned temp',t=>{
  const f=fixture(t);let triggered=false;
  patch('readSync',original=>(...args)=>{
    if(fs.existsSync(f.temp)&&fs.fstatSync(args[0]).ino===fs.statSync(f.temp).ino){
      triggered=true;throw Object.assign(Error('readback failure'),{code:'EIO'});
    }
    return original(...args);
  },()=>assert.throws(()=>f.call(),/readback failure/));
  assert(triggered);absent(f);
});
test('source replaced after initial hash is rejected even with identical bytes',t=>{
  const f=fixture(t);let calls=0;
  assert.throws(()=>f.call(f.a,()=>{
    if(++calls===3){fs.renameSync(f.source,f.source+'.old');fs.copyFileSync(f.source+'.old',f.source);}
    return f.ctx;
  }),/file_changed/);absent(f);
});
test('source changes during streaming copy are not published',t=>{
  const f=fixture(t);let changed=false;
  patch('writeSync',original=>(...args)=>{
    const result=original(...args);
    if(!changed&&isTempFd(f,args[0])){changed=true;fs.appendFileSync(f.source,'x');}
    return result;
  },()=>assert.throws(()=>f.call(),/file_changed/));
  assert(changed);absent(f);
});
test('target race preserves competitor and removes only owned temp',t=>{
  const f=fixture(t);
  patch('linkSync',original=>(from,to)=>{
    fs.writeFileSync(to,'competitor',{flag:'wx'});return original(from,to);
  },()=>assert.throws(()=>f.call(),/EEXIST/));
  assert.equal(fs.readFileSync(f.target,'utf8'),'competitor');assert(!fs.existsSync(f.temp));
});
test('temp replacement before publication is retained for reconciliation',t=>{
  const f=fixture(t);let calls=0;
  const result=f.call(f.a,()=>{
    if(++calls===5){fs.renameSync(f.temp,f.temp+'.old');fs.copyFileSync(f.temp+'.old',f.temp);}
    return f.ctx;
  });
  assert.equal(result.status,'reconciliation_required');
  assert(!fs.existsSync(f.target));assert(fs.existsSync(f.temp));
});
test('post-publication unlink error reconciles with bounded recovery hashing',t=>{
  const f=fixture(t);let triggered=false;
  const result=patch('unlinkSync',original=>p=>{
    if(p===f.temp){triggered=true;throw Object.assign(Error('unlink blocked'),{code:'EPERM'});}
    return original(p);
  },()=>f.call());
  assert(triggered);assert.equal(result.status,'reconciliation_required');assert.equal(result.published,true);
  assert.equal(fs.statSync(f.target).nlink,2);
  patch('readSync',original=>(fd,b,o,n,p)=>{
    assert(n<=S.CHUNK_SIZE);return original(fd,b,o,n,p);
  },()=>assert.equal(f.call({...f.a,expectedHash:f.a.expectedSourceHash}).status,'verified_noop'));
  assert(!fs.existsSync(f.temp));assert.equal(fs.statSync(f.target).nlink,1);
});
test('schema updates only artifact_copy size limit',()=>{
  const text=fs.readFileSync(path.resolve(__dirname,'../mcp.cjs'),'utf8');
  const copy=text.split('\n').find(line=>line.includes("{name:'artifact_copy',"));
  assert.match(copy,/maximum:134217728/);assert.match(copy,/128 MiB/);
  assert.match(text.split('\n').find(line=>line.includes("{name:'artifact_write',")),/max 25 MiB/);
});

test('mapping revoked during copy prevents publication',t=>{
  const f=fixture(t);let changed=false;
  patch('writeSync',original=>(...args)=>{
    const result=original(...args);if(isTempFd(f,args[0]))changed=true;return result;
  },()=>assert.throws(()=>f.call(f.a,()=>changed?{...f.ctx,mappingId:'other'}:f.ctx),/stale_mapping/));
  assert(changed);absent(f);
});
test('source truncation and growth during first hash fail closed',t=>{
  for(const grow of [false,true]){
    const f=fixture(t);let triggered=false;
    patch('readSync',original=>(...args)=>{
      if(!triggered){triggered=true;if(grow)fs.appendFileSync(f.source,'x');else fs.truncateSync(f.source,1);}
      return original(...args);
    },()=>assert.throws(()=>f.call(),/file_changed/));
    assert(triggered);absent(f);
  }
});
test('source hash must be a string, without regex coercion',()=>{
  const a={sourcePath:'files/in/a',path:'files/out/a',expectedSourceHash:['a'.repeat(64)],expectedSize:0,expectedHash:null};
  assert.throws(()=>validate(a,a),/invalid_hash/);
});
