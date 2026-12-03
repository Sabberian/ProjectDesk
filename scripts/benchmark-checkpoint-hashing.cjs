// Isolated allocation comparison, not a whole-application leak guarantee.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto'),{spawnSync}=require('node:child_process');
const rounds=2000,chunkBytes=1024*1024;
function legacyDigest(file){const h=createHash('sha256'),buffer=Buffer.alloc(chunkBytes),fd=fs.openSync(file,'r');try{let n;while((n=fs.readSync(fd,buffer,0,buffer.length,null))>0)h.update(buffer.subarray(0,n));return h.digest('hex');}finally{fs.closeSync(fd);}}
if(process.argv[2]==='--sample'){
 const mode=process.argv[3],file=process.argv[4];if(!['legacy','pooled'].includes(mode))throw Error('Unknown sample');
 const pooledDigest=require('../lib/backups.cjs').digest,digest=mode==='legacy'?legacyDigest:pooledDigest,expected=createHash('sha256').update(fs.readFileSync(file)).digest('hex');
 global.gc?.();const before=process.memoryUsage(),allocate=Buffer.alloc;let allocations=0,peakRSS=before.rss,peakExternal=before.external;
 Buffer.alloc=function(size,...args){if(size===chunkBytes)allocations++;return allocate(size,...args);};const started=performance.now();
 try{for(let i=0;i<rounds;i++){if(digest(file)!==expected)throw Error('Digest mismatch');if(i%10===0){const m=process.memoryUsage();peakRSS=Math.max(peakRSS,m.rss);peakExternal=Math.max(peakExternal,m.external);}}}finally{Buffer.alloc=allocate;}
 const elapsedMs=performance.now()-started;global.gc?.();const after=process.memoryUsage();
 console.log(JSON.stringify({mode,rounds,node:process.version,allocations,allocatedBufferBytes:allocations*chunkBytes,elapsedMs,before,after,peakRSS,peakExternal}));
}else{
 const base=path.resolve(__dirname,'../.work');fs.mkdirSync(base,{recursive:true});const root=fs.mkdtempSync(path.join(base,'hash-benchmark-')),file=path.join(root,'input.txt');fs.writeFileSync(file,'Identical small checkpoint input for both implementations.');
 const samples=[];for(const mode of ['legacy','pooled']){const result=spawnSync(process.execPath,['--expose-gc',__filename,'--sample',mode,file],{encoding:'utf8',windowsHide:true,maxBuffer:1024*1024});if(result.error)throw result.error;if(result.status!==0)throw Error(result.stderr||'Sample failed');samples.push(JSON.parse(result.stdout));}
 const result={scope:'isolated sequential Node processes; repeated small-file hashing; baseline is pre-pooling digest algorithm',samples};fs.writeFileSync(path.join(root,'result.json'),JSON.stringify(result,null,2));
 console.log(JSON.stringify({path:root,samples:samples.map(s=>({mode:s.mode,allocations:s.allocations,elapsedMs:Math.round(s.elapsedMs),peakRSSMiB:Math.round(s.peakRSS/1048576),peakExternalMiB:Math.round(s.peakExternal/1048576)}))}));
}
