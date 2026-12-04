// Run as a trusted recipe inside the runner's disposable source copy.
// External toolchain reads are explicit; this is not a hermetic build.
const fs=require('node:fs'),path=require('node:path'),{createRequire}=require('node:module'),{pathToFileURL}=require('node:url');
const {manifest,hash}=require('../lib/runner-receipts.cjs'),{copyTree}=require('../lib/builds.cjs');
const {digest}=require('../lib/backups.cjs');
function directory(value){if(typeof value!=='string'||!path.isAbsolute(value))throw Error('Explicit absolute input directory required');const real=fs.realpathSync(value);if(!fs.statSync(real).isDirectory())throw Error('Input is not a directory');return real;}
function copyInput(source,target){if(target===source||target.startsWith(source+path.sep))throw Error('Overlapping input and scratch');const before=manifest(source);copyTree(source,target);if(hash(before)!==hash(manifest(target)))throw Error('Input changed during copy');return hash(before);}
function dependencyIdentity(lock){const value=structuredClone(lock);delete value.version;if(value.packages?.[''])delete value.packages[''].version;return hash(value);}
async function buildCandidate(config){
 const root=fs.realpathSync.native(path.resolve(__dirname,'..'));if(root!==fs.realpathSync.native(process.cwd()))throw Error('Run only from the disposable source root');
 // Windows PowerShell cannot reliably enter an 8.3 cwd under the restricted executor.
 process.chdir(root);
 const version=require('../package.json').version;if(!/^\d+\.\d+\.\d+$/.test(version))throw Error('Explicit release version required');
 for(const name of ['node_modules','dist','.candidate-cache','.candidate-temp','candidate'])if(fs.existsSync(path.join(root,name)))throw Error('Candidate requires a fresh stage: '+name);
 const runtime=directory(config.runtimeModules),cache=directory(config.builderCache),electron=directory(config.electronRoot),toolchain=directory(config.toolchainRoot);
 if(digest(path.join(root,'package-lock.json'))!==config.lockSha256)throw Error('Source lock identity changed');
 const runtimeLock=path.join(path.dirname(runtime),'package-lock.json');
 if(digest(runtimeLock)!==config.runtimeLockSha256)throw Error('Runtime provenance lock changed');
 if(dependencyIdentity(JSON.parse(fs.readFileSync(runtimeLock,'utf8')))!==dependencyIdentity(require('../package-lock.json')))throw Error('Dependencies changed: prepare and verify a matching runtime module tree before packaging');
 require('../lib/disk-space.cjs').assertAllocations([{path:root,bytes:4*1024**3,label:'candidate packaging scratch'}],{purpose:'сборки кандидата'});
 const tools=createRequire(path.join(toolchain,'package.json')),packager=tools.resolve('@electron/packager'),builder=tools.resolve('electron-builder');
 const toolIdentity={packager:digest(packager),builder:digest(builder),lock:digest(path.join(toolchain,'package-lock.json'))};
 if(hash(toolIdentity)!==config.toolIdentity)throw Error('Declared toolchain identity changed');
 console.log('CANDIDATE_PHASE inputs');
 const inputs={runtime:copyInput(runtime,path.join(root,'node_modules')),cache:copyInput(cache,path.join(root,'.candidate-cache'))};
 if(inputs.runtime!==config.runtimeIdentity||inputs.cache!==config.cacheIdentity)throw Error('Declared input tree changed');
 const temp=path.join(root,'.candidate-temp');fs.mkdirSync(temp);
 const names=['TEMP','TMP','TMPDIR','ELECTRON_BUILDER_CACHE','PD_OFFLINE_ELECTRON_ROOT'],previous=Object.fromEntries(names.map(k=>[k,process.env[k]]));
 const previousNoAsar=process.noAsar;process.noAsar=true;
 Object.assign(process.env,{TEMP:temp,TMP:temp,TMPDIR:temp,ELECTRON_BUILDER_CACHE:path.join(root,'.candidate-cache'),PD_OFFLINE_ELECTRON_ROOT:electron});
 try{
  console.log('CANDIDATE_PHASE pack');
  // The verified runtime tree has already been pruned. Do not ask packager to
  // discover absent development modules in that production-only tree.
  const packageFile=path.join(root,'package.json'),packageBytes=fs.readFileSync(packageFile),runtimePackage=JSON.parse(packageBytes);delete runtimePackage.devDependencies;
  try{fs.writeFileSync(packageFile,JSON.stringify(runtimePackage,null,2));await require('./pack.cjs').pack({loadPackager:()=>import(pathToFileURL(packager).href)});}finally{fs.writeFileSync(packageFile,packageBytes);}
  console.log('CANDIDATE_PHASE installer');const installer=await require('./installer.cjs').installer({builder:tools('electron-builder'),electronVersion:require('./offline-electron.cjs').PIN.version});
  if(hash({packager:digest(packager),builder:digest(builder),lock:digest(path.join(toolchain,'package-lock.json'))})!==config.toolIdentity)throw Error('Toolchain changed during build');
  const output=path.join(root,'candidate');fs.mkdirSync(output);fs.copyFileSync(installer,path.join(output,path.basename(installer)),fs.constants.COPYFILE_EXCL);
  const runtimeSource=path.join(root,'dist','v'+version,'ProjectDesk-win32-x64'),runtimeTarget=path.join(output,'runtime');
  if(!runtimeSource.startsWith(root+path.sep)||!runtimeTarget.startsWith(root+path.sep))throw Error('Runtime move outside stage');
  fs.renameSync(runtimeSource,runtimeTarget);
  const result={version:require('../package.json').version,installer:path.basename(installer),installerSha256:digest(installer),inputs,toolIdentity,dependencyCoverage:'unknown',limits:'Direct tool entry files, lock and copied runtime/cache are identified. Transitive external toolchain dependencies and OS libraries are not fully observed.'};
  fs.writeFileSync(path.join(output,'candidate.json'),JSON.stringify(result,null,2));console.log('CANDIDATE_PHASE complete');return result;
 }finally{process.noAsar=previousNoAsar;for(const key of names)if(previous[key]===undefined)delete process.env[key];else process.env[key]=previous[key];}
}
function readInput(args){if(args[0]==='--config-json'){if(typeof args[1]!=='string'||Buffer.byteLength(args[1])>65536)throw Error('Candidate configuration exceeds limit');return JSON.parse(args[1]);}const file=args[0]||'candidate-input.json';if(fs.statSync(file).size>65536)throw Error('Candidate configuration exceeds limit');return JSON.parse(fs.readFileSync(file,'utf8'));}
if(require.main===module)buildCandidate(readInput(process.argv.slice(2))).catch(e=>{console.error(e);process.exitCode=1;});
module.exports={buildCandidate,dependencyIdentity,readInput};
