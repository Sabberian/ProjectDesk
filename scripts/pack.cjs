const path=require('node:path'),fs=require('node:fs');
const runtimeFiles=new Set(['main.cjs','engine.cjs','desktop.cjs','ipc-methods.cjs','mcp.cjs','preload.cjs','package.json','package-lock.json']);
const runtimeDirectories=new Set(['lib','ui','assets','node_modules']);
function ignore(file){const relative=file.replaceAll('\\','/').replace(/^\/+/, '');if(!relative)return false;if(/(^|\/)(?:tests?|\.work|intake|specs?|profiles?|audit|readonly-source-fixture\.exe)(\/|$)/i.test(relative))return true;return !runtimeFiles.has(relative)&&!runtimeDirectories.has(relative.split('/')[0]);}
async function pack({loadPackager=()=>import('@electron/packager'),profile}={}){
 const version=require('../package.json').version;
 const root=fs.realpathSync.native(path.resolve(__dirname,'..'));
 if(process.argv.includes('--release'))require('./release-inputs.cjs').checkInputs(root,ignore);
 const native=require('./smoke-readonly-source.cjs');
 // Never modify source assets or an installed application. Generated files
 // are inserted only into the newly created fixed candidate image.
 const build=path.join(root,'.work/work17-readonly-source/build');
 if(!['host-only','pending-candidate'].includes(profile))throw Error('Explicit candidate profile required');
 const pair=profile==='host-only'?null:native.readPair(path.join(build,'Release/readonly-source.exe'),path.join(build,'readonly-source.json'));
 if(pair)native.pending(pair);
 // Trusted offline input, outside source and never selected by a recipe.
 const writerDir=path.join(root,'.work/work17-writer');
 native.directoryChain(writerDir);
 const writerFile=path.join(writerDir,'DeskWriter.exe');
 const st=fs.lstatSync(writerFile);
 if(!st.isFile()||st.nlink!==1||st.size<=0||st.size>=1024*1024)throw Error('DeskWriter input');
 const writer=fs.readFileSync(writerFile);
 if(require('node:crypto').createHash('sha256').update(writer).digest('hex')!==require('../lib/writer-guard.cjs').pin)
   throw Error('DeskWriter input pin mismatch');
 const candidate=native.candidatePath();
 if(fs.existsSync(candidate))throw Error('Candidate already exists; preserve evidence and select a fresh approved stage');
 native.newDirectoryParent(candidate);
 const options={dir:root,name:'ProjectDesk',platform:'win32',arch:'x64',icon:path.join(root,'assets/app.ico'),win32metadata:{FileDescription:'Project Desk',ProductName:'Project Desk'},out:path.join(root,'dist/v'+version),overwrite:true,asar:false,ignore};
 let result;
 if(process.env.PD_OFFLINE_ELECTRON_ROOT){
  const {PIN,select,packOffline}=require('./offline-electron.cjs'),{windowsIO}=require('./windows-io.cjs'),{withArchiveLock}=require('./offline-electron-lock.cjs');
  const inputRoot=process.env.PD_OFFLINE_ELECTRON_ROOT,request={inputRoot,zipPath:path.win32.join(inputRoot,PIN.file),version:PIN.version,platform:PIN.platform,arch:PIN.arch};
  select(request);result=await withArchiveLock(request.zipPath,()=>packOffline(request,options,windowsIO(),loadPackager));
 }else{
  const {packager}=await loadPackager();result=await packager(options);
 }
 if(!Array.isArray(result)||result.length!==1||path.resolve(result[0])!==candidate)
  throw Error('Unexpected packaged candidate path');
 const app=path.join(candidate,'resources/app');
 native.directoryChain(app);
 native.directoryChain(path.join(app,'lib'));
 fs.writeFileSync(path.join(app,'lib/DeskWriter.exe'),writer,{flag:'wx'});
 if(pair){
  const dir=path.join(app,native.nativeRelative);
  native.newDirectoryParent(dir);
  fs.mkdirSync(dir,{recursive:true});native.directoryChain(dir);
  // COPYFILE_EXCL semantics for each bounded in-memory source snapshot.
  // Unexpected existing assets fail rather than being overwritten or deleted.
  fs.writeFileSync(path.join(dir,'readonly-source.exe'),pair.bytes,{flag:'wx'});
  fs.writeFileSync(path.join(dir,'readonly-source.json'),pair.manifestBytes,{flag:'wx'});
  const saved=native.inspectNative(app);
  if(JSON.stringify(saved.nativeResources)!==JSON.stringify(pair.nativeResources))throw Error('Native stage copy mismatch');
 }
 for(const [name,sha256] of Object.entries(require('../lib/host-image-inputs.cjs').pins)){
  const file=path.join(writerDir,name);
  const st=fs.lstatSync(file);
  if(!st.isFile()||st.nlink!==1||st.size>1024*1024)throw Error('Invalid runtime helper');
  const bytes=fs.readFileSync(file);
  if(require('node:crypto').createHash('sha256').update(bytes).digest('hex')!==sha256)throw Error('Runtime helper mismatch '+name);
  fs.writeFileSync(path.join(app,'lib',name),bytes,{flag:'wx'});
 }
 if(process.argv.includes('--release')){
  const revision=require('./release-inputs.cjs').checkInputs(root,ignore);
  const identity=require('../lib/release-base.cjs'),expected=identity.create(root,revision);
  if(JSON.stringify(expected)!==JSON.stringify(identity.create(app,revision)))throw Error('Release runtime mismatch');
  fs.writeFileSync(path.join(app,'release-base.json'),JSON.stringify(expected),{flag:'wx'});
 }
 const report=await native.inspectCandidate({profile});
 if(!pair)fs.writeFileSync(native.imageRecordPath(),native.imageRecord(report),{flag:'wx'});
 console.log(JSON.stringify({profile,readerEnabled:false,nativeResources:report.nativeResources,imageHash:report.imageHash}));
 return result;
}
async function main(args){
 const native=require('./smoke-readonly-source.cjs');
 if(args[0]==='--work17-native-pack')return native.stageNative(args);
 return pack({profile:native.profileArg(args.filter(arg=>arg!=='--release'))});
}
if(require.main===module)main(process.argv.slice(2)).catch(error=>{console.error(error);process.exitCode=1;});
module.exports={ignore,pack};
