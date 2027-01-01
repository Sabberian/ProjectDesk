'use strict';
const fs=require('node:fs'),path=require('node:path');
const {performance}=require('node:perf_hooks');
const {createHash}=require('node:crypto');
const {readArchive,limits}=require('./archive-read.cjs');
const hash=b=>createHash('sha256').update(b).digest('hex');
function check(ok,code){if(!ok)throw Error(code);}
function page(store,args,scope,reader=readArchive){
 const start=performance.now(),origin=args.path;
 function read(rel,max,exact){
   check(performance.now()-start<15000,'archive_input_timeout');
   check(typeof rel==='string'&&rel.startsWith('files/')&&rel.length<=1024&&
     !/[\\:\x00-\x1f]/.test(rel)&&!/^files\/(?:\.reviews|imported-chat)(?:\/|$)/i.test(rel)&&
     rel.split('/').every(s=>s&&s[0]!=='.'&&!/[. ]$/.test(s)),'invalid_archive_path');
   if(scope)check(scope.paths.some(p=>p==='.'||rel===p||rel.startsWith(p+'/')),'archive_outside_scope');
   const file=store.resolve(rel),stat=fs.lstatSync(file);
   check(stat.isFile()&&stat.nlink===1&&stat.size<=max&&(exact===undefined||stat.size===exact),'archive_input_size');
   const fd=fs.openSync(file,'r');
   try{
     const s=fs.fstatSync(fd);
     check(s.isFile()&&s.ino===stat.ino&&s.dev===stat.dev&&s.size===stat.size,'archive_changed');
     const buf=Buffer.alloc(s.size);
     for(let i=0;i<buf.length;){const n=fs.readSync(fd,buf,i,buf.length-i,i);check(n,'archive_short_read');i+=n;}
     const after=fs.fstatSync(fd);
     check(after.size===s.size&&after.ctimeMs===s.ctimeMs&&after.mtimeMs===s.mtimeMs,'archive_changed');
     return buf;
   }finally{fs.closeSync(fd);}
 }
 let source;
 if(/\.jar$|\.zip$/i.test(origin)){
   const bytes=read(origin,limits.archive);
   source={origin,size:bytes.length,sha256:hash(bytes),bytes};
 }else{
   check(typeof args.archiveId==='string'&&/^[\w.-]{1,128}$/.test(args.archiveId)&&origin.endsWith('/documents-index.json'),'archive_index_required');
   const base=path.posix.dirname(origin)+'/',index=read(origin,1024*1024);
   const one=rows=>{check(rows.length===1,'archive_index_ambiguous');return rows[0];};
   const desc=one(JSON.parse(index).filter(d=>d.path==='archive-parts-manifest.json'));
   check(Number.isSafeInteger(desc.bytes)&&desc.bytes>0&&desc.bytes<=2*1024**2&&desc.parts===Math.ceil(desc.bytes/6000),'archive_index_size');
   const raw=Buffer.concat(Array.from({length:desc.parts},(_,i)=>read(base+desc.path+'.part'+String(i+1).padStart(4,'0'),6000,Math.min(6000,desc.bytes-i*6000))));
   check(hash(raw)===desc.sha256,'archive_manifest_hash');
   const a=one(JSON.parse(raw).archives.filter(x=>x.id===args.archiveId));
   check(Number.isSafeInteger(a.bytes)&&a.bytes>0&&a.bytes<=limits.archive&&Array.isArray(a.parts)&&a.parts.length<=limits.parts,'archive_limit');
   let offset=0;
   const parts=a.parts.map((p,index)=>{
     check(p.path===base+a.id+'/part'+String(index).padStart(4,'0')&&p.offset===offset&&Number.isSafeInteger(p.bytes)&&p.bytes>0&&p.bytes<=a.bytes-offset,'archive_part_order');
     offset+=p.bytes;
     return {index,size:p.bytes,sha256:p.sha256,bytes:read(p.path,a.bytes,p.bytes)};
   });
   source={origin:origin+'#'+a.id,size:a.bytes,sha256:a.sha256,parts,manifestSha256:desc.sha256};
 }
 return reader(source,args);
}
module.exports={page};
