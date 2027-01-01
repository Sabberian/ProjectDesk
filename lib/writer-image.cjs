'use strict';
// Candidate-side checker. Values must originate in the trusted host/release
// profile. Do not load code, pin or manifest from the candidate to set policy.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const name='resources/app/lib/DeskWriter.exe';
const hash=bytes=>crypto.createHash('sha256').update(bytes).digest('hex');
function requireImage(ok){if(!ok)throw Error('DeskWriter image verification failed');}
function verifyWriterRows(rows,pin){
  requireImage(Array.isArray(rows)&&typeof pin==='string'&&/^[a-f0-9]{64}$/.test(pin));
  const all=rows.filter(r=>typeof r?.path==='string'&&/(^|[\\/])DeskWriter\.exe$/i.test(r.path));
  requireImage(all.length===1);
  // Reject renamed copies anywhere and unexpected companions in app/lib.
  for(const row of rows){
    requireImage(typeof row?.path==='string');
    if(row.path===name)continue;
    requireImage(row.sha256!==pin&&!/(^|[\\/])DeskWriter(?:[._ -]|$)/i.test(row.path));
    if(row.path.startsWith('resources/app/lib/')&&Object.hasOwn(require('./host-image-inputs.cjs').pins,row.path.slice(18))){
      requireImage(require('./host-image-inputs.cjs').pins[row.path.slice(18)]===row.sha256);
      continue;
    }
    if(/^resources[\\/]app[\\/]lib[\\/]/i.test(row.path))
      requireImage(/^resources\/app\/lib\/(?:(?:Snapshot|Archive|Token)Proof\.cs|p2_host\.py|p2-pins\.json|deskprobe\/(?:DeskProbe\.java|neoforge\.mods\.toml|observe\.cjs|README\.md))$/.test(row.path)||/^resources\/app\/lib\/[^/\\]+\.cjs$/.test(row.path));
  }
  const item=all[0];
  requireImage(item.path===name&&Number.isSafeInteger(item.size)&&item.size>0&&item.size<1024*1024&&item.sha256===pin);
  return {path:name,size:item.size,sha256:pin};
}
function verifyWriterImage(root,rows,pin){
  const row=verifyWriterRows(rows,pin);
  const base=path.resolve(root),file=path.join(base,...name.split('/'));
  for(const dir of [base,path.join(base,'resources'),path.join(base,'resources/app'),path.dirname(file)]){
    const s=fs.lstatSync(dir);
    requireImage(s.isDirectory()&&!s.isSymbolicLink()&&fs.realpathSync.native(dir)===dir);
  }
  const clean=s=>s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.size===row.size;
  const before=fs.lstatSync(file,{bigint:false});
  requireImage(clean(before)&&fs.realpathSync.native(file)===file);
  const fd=fs.openSync(file,'r');
  try {
    const held=fs.fstatSync(fd,{bigint:true});
    const same=s=>s.dev===held.dev&&s.ino===held.ino&&s.ctimeNs===held.ctimeNs&&s.size===BigInt(row.size)&&s.nlink===1n;
    requireImage(same(held)&&held.isFile());
    const b=Buffer.alloc(row.size);
    requireImage(fs.readSync(fd,b,0,b.length,0)===b.length&&hash(b)===pin);
    requireImage(same(fs.fstatSync(fd,{bigint:true}))&&same(fs.lstatSync(file,{bigint:true})));
  }finally{fs.closeSync(fd);}
  return row;
}
module.exports={verifyWriterImage,verifyWriterRows};
