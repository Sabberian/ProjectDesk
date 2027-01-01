'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {test}=require('node:test'),a=require('node:assert/strict');
const {verifyWriterImage,verifyWriterRows}=require('../lib/writer-image.cjs');
const {pin}=require('../lib/writer-guard.cjs');
const relative='resources/app/lib/DeskWriter.exe';
const bytes=fs.readFileSync(path.join(__dirname,'../.work/work17-writer/DeskWriter.exe'));
const row={path:relative,size:bytes.length,sha256:pin};
function setup(t){
 const root=fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(),'pd-image-')));
 const file=path.join(root,relative);
 fs.mkdirSync(path.dirname(file),{recursive:true});
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 return {root,file,verify:()=>verifyWriterImage(root,[row],pin)};
}
test('image, input and delivery each require exactly one pinned helper',t=>{
 for(const profile of ['host-only','pending-candidate','native-enabled']){
  const {file,verify}=setup(t);a.throws(verify);fs.writeFileSync(file,bytes);
  a.deepEqual(verify(),row,profile);const next=Buffer.from(bytes);next[next.length-1]^=1;
  fs.writeFileSync(file,next);a.throws(verify);
 }
});
test('reject missing, duplicated, mislocated, unpinned and mismatched rows',()=>{
 for(const rows of [[],[row,row],[row,{...row,path:relative.toLowerCase()}],[{...row,path:'other/DeskWriter.exe'}],[{...row,sha256:'f'.repeat(64)}],[{...row,size:-1}]])
  a.throws(()=>verifyWriterRows(rows,pin));
 for(const [path,sha256] of [['resources/app/lib/DeskWriter-copy.exe',pin],['other.bin',pin],['resources/app/lib/other.exe','a'.repeat(64)],['resources/app/lib/DeskWriter-copy.cjs','a'.repeat(64)]]){
  a.throws(()=>verifyWriterRows([row,{path,sha256,size:row.size}],pin));
 }
 a.throws(()=>verifyWriterRows([row],undefined));
});
test('reject extra hard links and a redirected candidate directory',t=>{
 const {root,file,verify}=setup(t);fs.writeFileSync(file,bytes);
 fs.linkSync(file,path.join(root,'second'));a.throws(verify);
 const redirected=setup(t);fs.writeFileSync(redirected.file,bytes);
 const link=path.join(root,'redirect');fs.symlinkSync(redirected.root,link,'junction');
 a.throws(()=>verifyWriterImage(link,[row],pin));
});

test('closed image requires every source module and proof companion; rejects extras',()=>{
 const {pins,checkFiles}=require('../lib/host-image-inputs.cjs');
 const mod={path:'resources/app/lib/module.cjs',sha256:'c'.repeat(64)}
 const rows=[row,mod,...Object.entries(pins).map(([name,sha256])=>({path:'resources/app/lib/'+name,sha256}))]
 const run=items=>checkFiles(items,[{path:'lib/module.cjs',sha256:mod.sha256}])
 run(rows)
 for(const x of rows){
   a.throws(()=>run(rows.filter(r=>r!==x)))
   a.throws(()=>run(rows.map(r=>r===x?{...x,sha256:'f'.repeat(64)}:r)))
 }
 a.throws(()=>run([...rows,{...mod,path:'resources/app/lib/extra.cjs'}]))
})

test('both profiles verify runtime metadata, lock and modules on first inspection',t=>{
 const {imageManifest}=require('../scripts/smoke-readonly-source.cjs');
 const {hostFiles}=require('../lib/native-pack-evidence.cjs');
 const source=path.resolve(__dirname,'..');
 const paths=hostFiles(fs.readdirSync(path.join(source,'lib')).map(file=>'lib/'+file));
 a.ok(!paths.has('lib/extra.cjs'));
 const lock=fs.readFileSync(path.join(source,'package-lock.json'));
 const pkg=JSON.parse(fs.readFileSync(path.join(source,'package.json')));
 for(const key of ['private','scripts','devDependencies'])delete pkg[key];
 for(const profile of ['host-only','pending-candidate'])for(const change of ['missing','replaced','dependencies','extra','valid']){
  const {root,file}=setup(t);
  fs.writeFileSync(file,bytes);
  fs.writeFileSync(path.join(root,'ProjectDesk.exe'),'fixture');
  // The current host ships the C# sources for its three proof helpers too.
  for(const name of new Set([...paths,...fs.readdirSync(path.join(source,'lib'),{recursive:true}).filter(file=>fs.statSync(path.join(source,'lib',file)).isFile()).map(file=>'lib/'+file)])){
   const dest=path.join(root,'resources/app',name);
   fs.mkdirSync(path.dirname(dest),{recursive:true});
   fs.copyFileSync(path.join(source,name),dest);
  }
  const app=path.join(root,'resources/app');
  for(const name of Object.keys(require('../lib/host-image-inputs.cjs').pins))fs.copyFileSync(path.join(source,'.work/work17-writer',name),path.join(app,'lib',name));
  const packaged=structuredClone(pkg);
  if(change==='dependencies')packaged.dependencies={...pkg.dependencies,'fixture-only':'1.0.0'};
  fs.writeFileSync(path.join(app,'package.json'),JSON.stringify(packaged));
  const copy=Buffer.from(lock);
  if(change==='replaced')copy[0]^=1;
  if(change!=='missing')fs.writeFileSync(path.join(app,'package-lock.json'),copy);
  const inspect=()=>imageManifest(root,profile);
  if(change==='missing'||change==='replaced')a.throws(inspect,/image mismatch resources\/app\/package-lock\.json/);
  else if(change==='dependencies')a.throws(inspect,/package metadata/);
  else if(change==='extra'){
   const content='module.exports = 42;';
   a.notEqual(require('node:crypto').createHash('sha256').update(content).digest('hex'),pin);
   fs.writeFileSync(path.join(path.dirname(file),'extra.cjs'),content);
   a.throws(inspect,/DeskWriter image verification failed/);
  }else a.doesNotThrow(inspect);
 }
});
