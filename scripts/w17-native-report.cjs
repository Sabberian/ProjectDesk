'use strict';
// Rt only. The installed host supplies an approved host-only image after admission.
// Never sign a receipt here. A successful child exit alone does not accept a build.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {spawn}=require('node:child_process');
const evidence=require('../lib/native-pack-evidence.cjs');
const {hash}=require('../lib/runner-receipts.cjs');
const root=path.resolve(__dirname,'..'),MiB=2**20;
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const digest=file=>sha(fs.readFileSync(file));
function must(ok,reason){if(!ok)throw Error('Work17 Rt: '+reason);}
const vs='C:/Program Files/Microsoft Visual Studio/2022/Community';
const tc='14.43.34808',sdkVersion='10.0.22621.0';
const cmake=vs+'/Common7/IDE/CommonExtensions/Microsoft/CMake/CMake/bin/cmake.exe';
const bin=vs+'/VC/Tools/MSVC/'+tc+'/bin/Hostx64/x64';
const normalized=p=>path.win32.normalize(p).toLowerCase();
function verifyTools(defaultVersion,instance,toolset,compiler,linker){
 must(defaultVersion.trim()===tc,'unexpected default toolset');
 must(normalized(instance)===normalized(vs)&&toolset==='v143,host=x64,version='+tc,'Visual Studio selection');
 must(normalized(compiler)===normalized(bin+'/cl.exe')&&normalized(linker)===normalized(bin+'/link.exe'),'configured compiler/linker');
}
function defaultTools(){
 const read=name=>fs.readFileSync(vs+'/VC/Auxiliary/Build/Microsoft.VCToolsVersion.'+name+'.txt','utf8').trim();
 const current=read('default');
 must(current===tc&&read('v143.default')==='14.36.32532','unexpected default toolset');
 return current;
}
function configured(build){
 const cache=fs.readFileSync(path.join(build,'CMakeCache.txt'),'utf8');
 const file=key=>cache.split(/\r?\n/).find(s=>s.startsWith(key+':'))?.split('=').slice(1).join('=')||'';
 const dirs=fs.readdirSync(path.join(build,'CMakeFiles')).filter(n=>/^\d+\.\d+\.\d+/.test(n));
 must(dirs.length===1&&file('CMAKE_GENERATOR_PLATFORM')==='x64'&&file('CMAKE_SYSTEM_VERSION')===sdkVersion,'configured platform');
 const metadata=fs.readFileSync(path.join(build,'CMakeFiles',dirs[0],'CMakeCXXCompiler.cmake'),'utf8');
 const compiler=metadata.match(/set\(CMAKE_CXX_COMPILER "([^"]+)"\)/)?.[1];
 const linker=metadata.match(/set\(CMAKE_LINKER "([^"]+)"\)/)?.[1];
 verifyTools(defaultTools(),file('CMAKE_GENERATOR_INSTANCE'),file('CMAKE_GENERATOR_TOOLSET'),compiler,linker);
}
// Restrict MSBuild SDK discovery to the installed system SDKs. The isolated
// build must not enumerate the desktop user's LocalApplicationData.
const sdkRoot='C:\\Program Files (x86)\\Microsoft SDKs';
function buildEnvironment(env){
 const clean=Object.fromEntries(Object.entries(env).filter(([k])=>!/^MSBUILD(?:MULTIPLATFORM)?SDKREFERENCEDIRECTORY$/i.test(k)));
 return {...clean,VCToolsVersion:tc,CMAKE_BUILD_PARALLEL_LEVEL:'1',
  MSBUILDSDKREFERENCEDIRECTORY:sdkRoot,MSBUILDMULTIPLATFORMSDKREFERENCEDIRECTORY:sdkRoot};
}
const csc='C:/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe';
function inventory(){
 defaultTools();
 const sdk='C:/Program Files (x86)/Windows Kits/10/';
 return {childEnv:hash([process.platform,process.arch,process.version,digest(process.execPath),vs,tc,sdkVersion,'v143,host=x64,version='+tc,'offline','native','serial',sdkRoot,'nested-compiler-v1',digest(csc),digest(path.join(root,'scripts/Work17Compiler.cs'))]),
  cmake:digest(cmake),compiler:digest(bin+'/cl.exe'),linker:digest(bin+'/link.exe'),
  sdk:hash([digest(sdk+'Lib/'+sdkVersion+'/um/x64/ntdll.lib'),digest(sdk+'Include/'+sdkVersion+'/um/Windows.h')])};
}
function run(file,args,env,timeout,budget,signal,output=process,capture=false){
 return new Promise((resolve,reject)=>{
  const child=spawn(file,args,{cwd:root,env,windowsHide:true,stdio:['ignore','pipe','pipe'],timeout,signal});
  let error;const chunks=[];
  child.once('error',e=>{error=e});
  for(const name of ['stdout','stderr']){
   const stream=child[name],dest=output[name];
   stream.on('data',bytes=>{
    if(budget.exceeded)return;
    const take=Math.min(budget.left,bytes.length);
    budget.left-=take;
    if(take){
     const piece=bytes.subarray(0,take);
     if(capture&&name==='stdout')chunks.push(piece);
     if(!dest.write(piece)){stream.pause();dest.once('drain',()=>stream.resume());}
    }
    if(take<bytes.length){
     budget.exceeded=true;
     output.stderr.write('\nWork17 incomplete output: diagnostics quota exceeded\n');
     child.kill();
    }
   });
   stream.on('error',e=>{error=e;child.kill()});
  }
  child.once('close',(code,reason)=>{
   if(error||budget.exceeded||signal.aborted||reason||code!==0)
    reject(error||Error('Work17 incomplete child output or failure: '+code+' '+reason));
   else resolve(Buffer.concat(chunks));
  });
 });
}
function summarize(transcript,source,groups){
 const passed=new Set(),required=new Set(Object.values(groups).flatMap(g=>g.cases));
 for(const part of transcript.toString('utf8').split(/\r?\n/)){
  const line=part.trim();
  must(!/^(not ok\b|Bail out!|ok \d+ .* # (SKIP|TODO)\b)/i.test(line),'unsuccessful TAP event');
  const match=/^ok \d+ - (.+)$/.exec(line);
  if(match&&required.has(match[1])){
   must(!passed.has(match[1]),'duplicate TAP event '+match[1]);
   passed.add(match[1]);
  }
 }
 const tests=Object.entries(groups).map(([id,spec])=>{
  const file=source.find(r=>r.path===spec.path);
  must(file,'missing test file '+spec.path);
  const cases=spec.cases.map(name=>{
   must(passed.has(name),'missing TAP event '+name);
   return {name,status:'passed'};
  });
  return {id,path:file.path,sha256:file.sha256,status:'passed',exitCode:0,cases};
 });
 return {tests,counts:{passed:tests.length,failed:0,cancelled:0,skipped:0,todo:0}};
}
async function compile(toolPin,signal){
 must(process.cwd()===root&&hash(inventory())===toolPin,'compiler inputs');
 const build=path.join(root,'.work/work17-readonly-source/build');
 const budget={left:32*MiB-8192},env=process.env;
 const buildEnv=buildEnvironment(env);
 const toolset='v143,host=x64,version='+tc;
 await run(cmake,['-S',path.join(root,'native/readonly-source'),'-B',build,'-G','Visual Studio 17 2022',
  '-A','x64','-T',toolset,'-DCMAKE_GENERATOR_INSTANCE='+vs,'-DCMAKE_SYSTEM_VERSION='+sdkVersion,
  '-DPD_BUILD_READER_FIXTURES=ON'],buildEnv,60000,budget,signal);
 configured(build);
 must(hash(inventory())===toolPin,'tool inventory changed before build');
 await run(process.execPath,['scripts/build-readonly-source.cjs'],buildEnv,300000,budget,signal);
 configured(build);
}
async function main([imagePin,toolPin,sourcePin,...other],signal){
 must(/^[a-f0-9]{64}$/.test(sourcePin)&&!other.length&&process.platform==='win32'&&process.arch==='x64'&&process.cwd()===root,'isolated Windows stage required');
 const tools=inventory();
 must(hash(tools)===toolPin,'tool inventory');
 const smoke=require('./smoke-readonly-source.cjs'),image=smoke.candidatePath();
 const clean=await smoke.inspectCandidate({profile:'host-only'});
 must(clean.imageHash===imagePin,'unexpected offline image');
 const groups=evidence.requiredCases(),files=[...new Set(Object.values(groups).map(g=>g.path))];
 const inputs=files.map(file=>({path:file,sha256:digest(path.join(root,file))}));
 const env={...process.env,ELECTRON_RUN_AS_NODE:'1',PD_NATIVE_READER_TESTS:'1'};
 const build=path.join(root,'.work/work17-readonly-source/build');
 const out=path.join(root,'.work/work17-report');
 must(!fs.existsSync(build)&&!fs.existsSync(out)&&!fs.existsSync(path.join(root,'node_modules')),'stage is not clean');
 const budget={left:32*MiB-8192};
 must(fs.statSync(sdkRoot).isDirectory(),'system SDK root unavailable');
 const launcher=path.join(root,'.work/Work17Compiler.exe');
 fs.mkdirSync(path.dirname(launcher),{recursive:true});
 must(!fs.existsSync(launcher),'unexpected compiler launcher');
 await run(csc,['/nologo','/platform:x64','/out:'+launcher,path.join(root,'scripts','Work17Compiler.cs')],env,30000,budget,signal);
 await run(launcher,[toolPin],env,370000,budget,signal);
 configured(build);
 must(hash(inventory())===toolPin,'tool inventory changed after build');
 const app=path.join(image,'resources/app'),native=path.join(app,smoke.nativeRelative);
 fs.mkdirSync(native,{recursive:true});
 for(const name of ['Release/readonly-source.exe','readonly-source.json']){
  fs.copyFileSync(path.join(build,name),path.join(native,path.basename(name)),fs.constants.COPYFILE_EXCL);
 }
 fs.cpSync(path.join(app,'node_modules'),path.join(root,'node_modules'),{recursive:true,force:false,errorOnExist:true});
 const pair=()=>({helper:digest(path.join(native,'readonly-source.exe')),manifest:digest(path.join(native,'readonly-source.json'))});
 const before=pair(),pending=await smoke.inspectCandidate({profile:'pending-candidate'});
 const log=await run(process.execPath,['--test','--test-concurrency=1','--test-reporter=tap',...files],env,210000,budget,signal,process,true);
 require('./work17-tap.cjs').completeTap(log);
 const summary=summarize(log,inputs,groups);
 must(hash(inventory())===toolPin&&inputs.every(f=>digest(path.join(root,f.path))===f.sha256),'inputs changed');
 const after=pair();
 must(hash(before)===hash(after)&&hash(evidence.tree(image))===pending.imageHash,'candidate changed');
 fs.mkdirSync(out);
 fs.renameSync(image,path.join(out,'image'));
 fs.writeFileSync(path.join(out,'native.log'),log,{flag:'wx'});
 const rows=evidence.tree(out);
 const result={schema:1,before,after,inventory:tools,...summary,logSha256:sha(log),imageHash:hash(rows.filter(r=>r.path.startsWith('image/')))};
 fs.writeFileSync(path.join(out,'results.json'),JSON.stringify(result),{flag:'wx'});
 console.log(JSON.stringify({counts:result.counts,log:result.logSha256}));
}
if(require.main===module){
 const controller=new AbortController();
 for(const sig of ['SIGINT','SIGTERM'])process.once(sig,()=>controller.abort());
 const args=process.argv.slice(2);
 (args.length===2&&args[0]==='--compiler'?compile(args[1],controller.signal):main(args,controller.signal)).catch(e=>{console.error(e.message);process.exitCode=1;});
}
module.exports={buildEnvironment,inventory,summarize,verifyTools,run};
