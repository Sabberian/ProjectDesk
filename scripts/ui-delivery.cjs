'use strict';
// A single UI patch on the published native image. Never compile, replace or
// reauthorize a native component. A different baseline needs its own release.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {execFileSync}=require('node:child_process');
const {tree}=require('../lib/native-pack-evidence.cjs');
const {hash}=require('../lib/runner-receipts.cjs');
const {create,installed}=require('../lib/release-base.cjs');
const smoke=require('./smoke-readonly-source.cjs');
const root=path.dirname(__dirname);
const base='2d6e02ec3bd1ce9937a95e6c77eaf5b489f6eba0';
const previousHash='615e3d559a7b7fc2b26db93bf52b7be0e9e4ab2051e4aecfe629c7d841512637';
const from='3.0.102',to='3.0.103';
const previous=path.join(root,'dist','v'+from,'ProjectDesk-win32-x64');
const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
function patchMetadata(bytes,lock=false){
 const pkg=JSON.parse(bytes);
 assert.equal(pkg.name,'project-desk');
 assert.equal(pkg.version,from);
 pkg.version=to;
 if(lock){
   assert.equal(pkg.packages[''].version,from);
   pkg.packages[''].version=to;
 }
 const result=Buffer.from(bytes.toString('utf8').replaceAll('"version": "'+from+'"','"version": "'+to+'"'));
 assert.deepEqual(JSON.parse(result),pkg);
 return result;
}
function verify(prepare=false){
 const target=require('./package-location.cjs');
 assert.equal(require('../package.json').version,to);
 const revision=git('rev-parse','HEAD');
 assert.equal(git('status','--porcelain','--untracked-files=no'),'');
 git('merge-base','--is-ancestor',base,revision);
 const allowed=new Set(['scripts/installer.cjs','scripts/ui-delivery.cjs','scripts/smoke-sections.cjs','scripts/smoke-chat-layout.cjs','tests/ui-delivery.test.cjs','tests/work17-delivery.test.cjs']);
 const changed=git('diff','--name-only','--no-renames',base,revision).split('\n');
 for(const name of changed)assert(allowed.has(name)||/^ui\/[a-z0-9-]+\.(js|css|html)$/.test(name)||['package.json','package-lock.json'].includes(name),name);
 for(const name of ['package.json','package-lock.json']){
   assert.deepEqual(fs.readFileSync(path.join(root,name)),patchMetadata(execFileSync('git',['show',base+':'+name],{cwd:root}),name==='package-lock.json'));
 }
 smoke.directoryChain(previous);
 const original=tree(previous);
 assert.equal(hash(original),previousHash,'Unexpected base image');
 assert.equal(installed(path.join(previous,'resources/app')).revision,base);
 const replacements=new Map();
 for(const name of changed.filter(n=>n.startsWith('ui/')||n==='package-lock.json')){
   const bytes=execFileSync('git',['show',revision+':'+name],{cwd:root});
   assert.deepEqual(fs.readFileSync(path.join(root,name)),bytes);
   replacements.set('resources/app/'+name,bytes);
 }
 replacements.set('resources/app/package.json',patchMetadata(fs.readFileSync(path.join(previous,'resources/app/package.json'))));
 replacements.set('resources/app/release-base.json',Buffer.from(JSON.stringify(create(root,revision))));
 const expected=new Map(original.map(r=>[r.path,r.sha256]));
 for(const [name,bytes] of replacements)expected.set(name,require('node:crypto').createHash('sha256').update(bytes).digest('hex'));
 if(prepare){
   smoke.newDirectoryParent(target);
   fs.mkdirSync(path.dirname(target),{recursive:true});
   fs.mkdirSync(target);
   for(const name of expected.keys()){
     const file=path.join(target,name);
     fs.mkdirSync(path.dirname(file),{recursive:true});
     if(replacements.has(name))fs.writeFileSync(file,replacements.get(name),{flag:'wx'});
     else fs.copyFileSync(path.join(previous,name),file,fs.constants.COPYFILE_EXCL);
   }
 }
 const report=smoke.imageManifest(target,'native-enabled');
 const app=path.join(target,'resources/app');
 assert.equal(report.version,to);
 assert.equal(report.files.length,expected.size);
 for(const row of report.files)assert.equal(row.sha256,expected.get(row.path),row.path);
 assert.equal(installed(app).revision,revision);
 assert.equal(smoke.inspectNative(app).manifest.windowsValidation.status,'passed');
 return Buffer.from(JSON.stringify({version:to,revision,files:report.files.length,hash:hash(report.files)}));
}
if(require.main===module){
 assert.deepEqual(process.argv.slice(2),['--prepare']);
 console.log(verify(true).toString());
}
module.exports={verify,patchMetadata};
