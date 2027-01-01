const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {verify}=require('../lib/snapshot-proof.cjs');
const hash=bytes=>require('node:crypto').createHash('sha256').update(bytes).digest('hex');
test('Windows snapshot rejects an open writer and an impossible mixed capture',{skip:process.platform!=='win32'},t=>{
 const base=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'pd-source-'));
 t.after(()=>fs.rmSync(base,{recursive:true,force:true,maxRetries:4}));
 const file=path.join(base,'value.txt'),helper=path.join(base,'SnapshotProof.exe');
 require('../scripts/compile-snapshot.cjs').compile(helper);
 const A=Buffer.alloc(65536,65),B=Buffer.alloc(65536,66);
 const AB=Buffer.concat([A,B]),BB=Buffer.concat([B,B]);
 fs.writeFileSync(file,BB);
 const write=fs.openSync(file,'r+');
 try{assert.equal(verify(file,BB.length,hash(BB),helper),false);}finally{fs.closeSync(write);}
 assert.equal(verify(file,BB.length,hash(AB),helper),false);
 fs.writeFileSync(file,AB);
 const start=performance.now();
 assert.equal(verify(file,AB.length,hash(AB),helper),true);
 t.diagnostic('128 KiB capture and process startup ms: '+(performance.now()-start).toFixed(1));
 const alternate=path.join(base,'alternate.txt');fs.writeFileSync(alternate,AB);
 const original=fs.statSync(file,{bigint:true});
 const linked=path.join(base,'hardlink.txt');fs.linkSync(file,linked);
 for(const other of [file,alternate,linked]){
   const fd=fs.openSync(other,'r');
   try{
    assert.equal(verify(file,AB.length,hash(AB),helper,original,file,fd),other===file);
    assert.ok(fs.fstatSync(fd).isFile());
   }finally{fs.closeSync(fd);}
 }
 assert.equal(verify(alternate,AB.length,hash(AB),helper,original),false);
 assert.equal(verify(file,AB.length,hash(AB),helper,original,alternate),false);
 assert.equal(verify(file,AB.length+1,hash(AB),helper),false);
 assert.equal(verify(file,AB.length,hash(AB),helper+'.missing'),false);
 fs.writeFileSync(helper+'.sha256','0'.repeat(64));
 assert.equal(verify(file,AB.length,hash(AB),helper),false);
});

test('two block torn reads under frozen metadata never publish a cursor',{skip:process.platform!=='win32'},t=>{
 const base=fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()),'pd-source-'));
 t.after(()=>fs.rmSync(base,{recursive:true,force:true,maxRetries:4}));
 const s=new (require('../lib/store.cjs').Store)(path.join(base,'p'));s.create('snapshot');
 const rel='files/read.txt',file=s.resolve(rel),helper=path.join(base,'SnapshotProof.exe');
 require('../scripts/compile-snapshot.cjs').compile(helper);
 const proof=require('../lib/snapshot-proof.cjs');
 t.mock.method(proof,'packaged',()=>true);
 t.mock.method(proof,'verify',(p,n,h,_,...rest)=>verify(p,n,h,helper,...rest));
 const A=Buffer.alloc(65536,65),B=Buffer.alloc(65536,66);
 fs.writeFileSync(file,Buffer.concat([A,A]));
 const fixed=fs.statSync(file,{bigint:true});
 for(const name of ['statSync','fstatSync']){
  const original=fs[name];
  t.mock.method(fs,name,(target,options)=>{
   const actual=original(target,options);
   return options?.bigint&&fixed.ino===actual.ino&&fixed.dev===actual.dev?fixed:actual;
  });
 }
 const read=fs.readSync;
 const spy=t.mock.method(fs,'readSync',(...args)=>{
  const n=read(...args);
  if(args[4]+n===65536){
   const fd=fs.openSync(file,'r+');
   try{fs.writeSync(fd,B,0,B.length,0);fs.writeSync(fd,B,0,B.length,65536);}
   finally{fs.closeSync(fd);}
  }
  return n;
 });
 assert.throws(()=>s.readChunk(rel,0,1),{code:'ESTALE'});spy.mock.restore();
 fs.writeFileSync(file,Buffer.concat([A,B]));
 const first=s.readChunk(rel,0,1);
 assert.equal(first.text,'A');assert.equal(s.readChunk(rel,65536,1,first.version).text,'B');
});
