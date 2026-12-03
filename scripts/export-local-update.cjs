/* Produce a portable, offline update pair from the exact committed runtime. */
const fs=require('node:fs'),path=require('node:path'),{execFileSync}=require('node:child_process');
const {digest}=require('../lib/backups.cjs'),{validate}=require('../lib/local-update.cjs'),{ignore}=require('./pack.cjs');
function verifyRuntime(source,image,relative){
 const bytes=Buffer.isBuffer(source)?source:fs.readFileSync(source);
 if(relative==='package.json'){
  const expected=JSON.parse(bytes);
  // @electron/packager removes these build-only fields. Runtime identity,
  // version, entry point and dependency declarations must still match exactly.
  for(const key of ['private','scripts','devDependencies'])delete expected[key];
  require('node:assert/strict').deepEqual(JSON.parse(fs.readFileSync(image)),expected,'Packaged runtime metadata differs');
 }else if(require('node:crypto').createHash('sha256').update(bytes).digest('hex')!==digest(image))throw Error('Packaged source differs from commit: '+relative);
}
function exportUpdate({previous,fromVersion,destination}){
 const root=path.resolve(__dirname,'..'),version=require('../package.json').version;
 if(!/^\d+\.\d+\.\d+$/.test(fromVersion))throw Error('Use --from-version=x.y.z');
 if(execFileSync('git',['status','--porcelain','--untracked-files=no'],{cwd:root,encoding:'utf8'}).trim())throw Error('Commit the tested source before exporting an update');
 const sourceRevision=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim();
 const image=path.join(require('./package-location.cjs'),'resources/app');
 const runtime=execFileSync('git',['ls-files','-z'],{cwd:root,encoding:'utf8'}).split('\0').filter(p=>p&&!ignore(p));
 // A Git mirror contains blob bytes, while a clean Windows checkout may use CRLF.
 // Compare the actual committed bytes without normalizing text or binary payloads.
 for(const p of runtime)verifyRuntime(execFileSync('git',['show',sourceRevision+':'+p],{cwd:root,maxBuffer:64*1024*1024}),path.join(image,p),p);
 const installer=path.join(root,`dist/installers/v${version}/ProjectDesk-Setup-${version}.exe`);
 const entry=(file,v)=>({file:`ProjectDesk-Setup-${v}.exe`,size:fs.statSync(file).size,sha256:digest(file)});
 const manifest={format:'project-desk-local-update',schema:1,version,fromVersion,sourceRevision,dataCompatibility:require('../lib/update-compatibility.cjs').CURRENT,installer:entry(installer,version),rollback:entry(previous,fromVersion)};
 const resources=require('../lib/native-update-resources.cjs'),previousImage=path.join(root,'dist/v'+fromVersion+'/ProjectDesk-win32-x64');
 // Legacy exports remain usable when only the previous installer is available;
 // they explicitly lack an expanded-payload contract instead of inventing a size.
 if(fs.existsSync(previousImage))manifest.nativeResources={schema:1,targetBytes:resources.distributionBytes(path.dirname(path.dirname(image))),rollbackBytes:resources.distributionBytes(previousImage)};
 validate(manifest,fromVersion);
 destination=path.resolve(destination);if(fs.existsSync(destination))throw Error('Choose a new output directory');
 fs.mkdirSync(destination,{recursive:true});
 for(const [input,item] of [[installer,manifest.installer],[previous,manifest.rollback]]){const out=path.join(destination,item.file);fs.copyFileSync(input,out,fs.constants.COPYFILE_EXCL);if(digest(out)!==item.sha256)throw Error('Copy verification failed');}
 const file=path.join(destination,'ProjectDesk-update.json');fs.writeFileSync(file,JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});return file;
}
if(require.main===module){try{const arg=name=>process.argv.find(x=>x.startsWith('--'+name+'='))?.slice(name.length+3);console.log(exportUpdate({previous:arg('previous'),fromVersion:arg('from-version'),destination:arg('out')}));}catch(e){console.error(e.message);process.exitCode=1;}}
module.exports={exportUpdate,verifyRuntime};
