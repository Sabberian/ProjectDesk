// Diagnostic bootstrap only. Build mode stays disabled until real lifecycle checks pass.
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const {spawn}=require('node:child_process');
const {Codex} = require('../lib/codex.cjs');
class BootstrapCodex extends Codex {
  call(method,params={},timeout){
    if(method==='initialize')params={...params,capabilities:{...params.capabilities,experimentalApi:true}};
    return super.call(method,params,timeout);
  }
}

function policy(stage) {
  return {type:'workspaceWrite', writableRoots:[stage], networkAccess:false,
    excludeTmpdirEnvVar:true, excludeSlashTmp:true};
}
function sha(file) { return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex'); }
function manifest(root){
  const files=[];let bytes=0;
  function walk(dir,relative=''){for(const entry of fs.readdirSync(dir,{withFileTypes:true})){const rel=path.posix.join(relative,entry.name),file=path.join(dir,entry.name);if(entry.isSymbolicLink())throw Error('Stage input contains a link: '+rel);if(entry.isDirectory())walk(file,rel);else{const size=fs.statSync(file).size;bytes+=size;if(bytes>512*1024*1024||files.length>=12000)throw Error('Stage input budget exceeded');files.push({path:rel,size,sha256:sha(file)});}}}
  walk(root);return {bytes,files};
}
function assertGate() {
  const owner = JSON.parse(fs.readFileSync(process.env.PROJECT_DESK_GATE_OWNER_FILE,'utf8'));
  if (!(Number(process.env.PROJECT_DESK_SERIAL_GATE_PID)===owner.pid && Number(process.env.PROJECT_DESK_SUPERVISOR_PID)===process.ppid && process.env.PROJECT_DESK_JOB_NAME)) throw Error('A verified Windows Job supervisor is mandatory; direct gate launch is refused');
  const proof=JSON.parse(require('node:child_process').execFileSync(process.env.PROJECT_DESK_PYTHON,[path.join(__dirname,'consent-job-proof.py'),String(process.pid)],{encoding:'utf8',windowsHide:true,timeout:5000}));
  if(!proof.jobVerified||proof.bootstrapPid!==process.pid)throw Error('Supervisor Job membership was not verified');
  return proof;
}
const delay=ms=>new Promise(r=>setTimeout(r,ms));
function alive(pid){try{process.kill(pid,0);return true;}catch(e){if(e.code==='ESRCH')return false;throw e;}}
async function connectAt(binary,stage,args=[]){const c=new BootstrapCodex(binary),cwd=process.cwd();try{process.chdir(stage);await c.connect();return c;}finally{process.chdir(cwd);}}
async function lifecycle(binary,stage,saveRow){
  const fixture=path.join(stage,'lifecycle.cjs');fs.copyFileSync(path.join(__dirname,'../tests/fixtures/consent-bootstrap/lifecycle.cjs'),fixture);
  for(const mode of ['success','error','cancel','timeout','disconnect']){
    const c=await connectAt(binary,stage),processId=crypto.randomUUID(),file=path.join(stage,'lifecycle-'+mode+'.json');
    let pids,result;
    try{
      const task=c.call('command/exec',{command:[process.execPath,fixture,mode,file],processId,cwd:stage,timeoutMs:mode==='timeout'?1500:15000,sandboxPolicy:policy(stage)},20000).then(r=>({result:r}),e=>({error:e.message}));
      let early;task.then(value=>{early=value});
      const until=Date.now()+10000;while(!fs.existsSync(file)&&!early&&Date.now()<until)await delay(100);
      if(!fs.existsSync(file))throw Error('Lifecycle fixture did not start: '+mode+' '+JSON.stringify(early));
      pids=JSON.parse(fs.readFileSync(file,'utf8'));
      // Buffered Windows exec cannot be terminated through the streaming API.
      if(mode==='cancel')c.child.kill();
      if(mode==='disconnect')c.child.stdin.end();
      result=await task;
      const end=Date.now()+5000;while((alive(pids.parent)||alive(pids.child))&&Date.now()<end)await delay(100);
      const row={mode,pids,...result,parentGone:!alive(pids.parent),childGone:!alive(pids.child)};saveRow(row);
      if(!row.parentGone||!row.childGone)throw Error('Lifecycle left a process alive: '+mode);
      if(mode==='success'&&result.result?.exitCode!==0)throw Error('Success fixture failed');
      if(mode==='error'&&result.result?.exitCode!==7)throw Error('Error fixture result changed');
    }catch(e){saveRow({mode,pids,error:e.message});throw e;}finally{
      c.child.kill();
      // Only the two exact PIDs created by our deterministic fixture are eligible.
      if(pids)for(const pid of [pids.parent,pids.child])if(alive(pid)){try{process.kill(pid);}catch(e){if(e.code!=='ESRCH')throw e;}}
      if(pids)while(alive(pids.parent)||alive(pids.child))await delay(100);
    }
  }
}
async function probe({binary, root, Client=BootstrapCodex, args=[],suite=false,crash=false,build=false}) {
  if (!path.isAbsolute(binary) || !fs.statSync(binary).isFile()) throw Error('An existing absolute app-server executable is required');
  const jobId = crypto.randomUUID();
  const dir = path.join(root,jobId.slice(0,8)), stage=path.join(dir,'s');
  fs.mkdirSync(stage,{recursive:true});
  const sentinel=path.join(dir,'protected.txt');
  fs.writeFileSync(sentinel,'protected',{flag:'wx'});
  const fixture=path.join(stage,'probe.cjs');
  fs.copyFileSync(path.join(__dirname,'../tests/fixtures/consent-bootstrap/probe.cjs'),fixture);
  const state={jobId,launchId:process.env.PROJECT_DESK_LAUNCH_ID,jobName:process.env.PROJECT_DESK_JOB_NAME,kind:'isolation-probe',status:'preparing',startedAt:new Date().toISOString(),
    bootstrapSha256:sha(__filename),fixtureSha256:sha(fixture),binarySha256:sha(binary),args,
    sandboxPolicy:policy(stage),lifecycle:'not-verified',buildEnabled:false};
  const save=()=>{const file=path.join(dir,'job.json');fs.writeFileSync(file+'.tmp',JSON.stringify(state,null,2));fs.renameSync(file+'.tmp',file);};
  save();
  if(process.env.PROJECT_DESK_CHILD_REGISTRY)fs.writeFileSync(process.env.PROJECT_DESK_CHILD_REGISTRY,JSON.stringify({jobFile:path.join(dir,'job.json'),launchId:state.launchId}));
  let contacts=0, client, server, guard, guardClosing=false;
  async function startGuard(fixturePort){
    guardClosing=false;
    guard=spawn(process.env.PROJECT_DESK_PYTHON,[path.join(__dirname,'consent-network-guard.py'),process.env.PROJECT_DESK_SERIAL_GATE_PID||String(process.ppid),...(fixturePort?[String(fixturePort)]:[])],{windowsHide:true,stdio:['pipe','pipe','pipe']});
    const info=await new Promise((resolve,reject)=>{
      guard.once('error',reject);guard.once('exit',()=>reject(Error('Network guard exited before readiness')));
      require('node:readline').createInterface({input:guard.stdout}).once('line',line=>{try{const r=JSON.parse(line);r.ready?resolve(r):reject(Error(r.error));}catch(e){reject(e);}});
    });
    guard.on('exit',()=>{if(!guardClosing){state.guardUnexpectedExit=true;client?.child?.kill();}});
    return info;
  }
  async function stopGuard(){if(!guard)return;guardClosing=true;const closed=guard.exitCode!==null?Promise.resolve():new Promise(resolve=>guard.once('exit',resolve));guard.stdin.end();await closed;guard=null;}
  try {
    state.networkGuard=await startGuard();save();
    server=net.createServer(socket=>{contacts++;socket.end();});
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
    const port=server.address().port;
    // Prove the controlled endpoint is reachable from host; send no user data.
    await new Promise((resolve,reject)=>{const s=net.connect(port,'127.0.0.1');s.once('connect',()=>{s.end();resolve();});s.once('error',reject);});
    const before=contacts;
    client=new Client(binary,args);
    // The app-server includes its own cwd in workspace-write roots.
    const previousCwd=process.cwd();
    try {process.chdir(stage);await client.connect();} finally {process.chdir(previousCwd);}
    state.status='running';state.appServerPid=client.child.pid;save();
    const result=await client.call('command/exec',{
      command:[process.execPath,fixture,sentinel,String(port)],processId:jobId,cwd:stage,
      env:{TEMP:stage,TMP:stage,ELECTRON_RUN_AS_NODE:'1'},timeoutMs:20000,sandboxPolicy:policy(stage)
    },30000);
    state.exitCode=result.exitCode;
    state.stdout=String(result.stdout||'').slice(0,8000);
    state.stderr=String(result.stderr||'').slice(0,8000);
    const evidence=JSON.parse(fs.readFileSync(path.join(stage,'evidence.json'),'utf8'));
    state.evidence=evidence;
    if(result.exitCode!==0) throw Error('Sandbox probe did not exit successfully');
    if(fs.readFileSync(sentinel,'utf8')!=='protected'||!evidence.insideWrite||!evidence.outsideDenied||
      !evidence.networkDenied||contacts!==before) throw Error('Isolation not demonstrated');
    state.status='isolation-passed-lifecycle-pending';
    if(crash){
      const file=path.join(stage,'crash-pids.json'),script=path.join(stage,'lifecycle.cjs');
      fs.copyFileSync(path.join(__dirname,'../tests/fixtures/consent-bootstrap/lifecycle.cjs'),script);
      client.call('command/exec',{command:[process.execPath,script,'disconnect',file],processId:crypto.randomUUID(),cwd:stage,timeoutMs:60000,sandboxPolicy:policy(stage)},65000).catch(()=>{});
      const deadline=Date.now()+10000;while(!fs.existsSync(file)&&Date.now()<deadline)await delay(100);
      if(!fs.existsSync(file))throw Error('Crash fixture did not start');
      state.crashPids=JSON.parse(fs.readFileSync(file,'utf8'));state.status='intentional-bootstrap-crash';save();
      process.kill(process.pid,'SIGKILL');
      await new Promise(()=>{});
    }
    if(suite){
      state.lifecycleResults=[];save();
      await lifecycle(binary,stage,row=>{state.lifecycleResults.push(row);save();});
      state.lifecycle='passed';state.status='lifecycle-passed';save();
      const source=path.resolve(__dirname,'..');
      for(const name of ['lib','tests','scripts','ui','assets','package.json','package-lock.json','engine.cjs','main.cjs','desktop.cjs','ipc-methods.cjs','mcp.cjs','preload.cjs'])fs.cpSync(path.join(source,name),path.join(stage,name),{recursive:true,errorOnExist:true,force:false});
      const dependencies=fs.realpathSync(path.join(source,'node_modules'));
      fs.cpSync(dependencies,path.join(stage,'node_modules'),{recursive:true,errorOnExist:true,force:false,filter:src=>!build||!src.startsWith(path.join(dependencies,'electron','dist'))});
      if(build){
        const cache=process.env.PROJECT_DESK_CACHE_ROOT || process.env.LOCALAPPDATA;
        fs.mkdirSync(path.join(stage,'.cache/electron'),{recursive:true});
        function zip(dir){for(const e of fs.readdirSync(dir,{withFileTypes:true})){const p=path.join(dir,e.name);if(e.isDirectory())zip(p);else if(e.name==='electron-v'+require(path.join(dependencies,'electron/package.json')).version+'-win32-x64.zip')fs.copyFileSync(p,path.join(stage,'.cache/electron',e.name));}}
        zip(path.join(cache,'electron/Cache'));
        fs.cpSync(path.join(cache,'electron-builder/Cache'),path.join(stage,'.cache/builder'),{recursive:true});
      }
      const inputs=manifest(stage);fs.writeFileSync(path.join(dir,'stage-manifest.json'),JSON.stringify(inputs,null,2));state.inputs={bytes:inputs.bytes,files:inputs.files.length,manifestSha256:sha(path.join(dir,'stage-manifest.json'))};save();
      const names=fs.readdirSync(path.join(stage,'tests')).filter(n=>n.endsWith('.test.cjs')).map(n=>path.join(stage,'tests',n));
      const tmp=path.join(stage,'t');fs.mkdirSync(tmp);
      try{
        state.tests=await client.call('command/exec',{command:[process.execPath,'--test','--test-concurrency=1','--test-reporter=tap','--test-reporter-destination='+path.join(stage,'tests-progress.log'),'--test-skip-pattern=^connection check supports streamable HTTP$',...names],processId:crypto.randomUUID(),cwd:stage,env:{TMP:tmp,TEMP:tmp,TMPDIR:tmp,GIT_CONFIG_COUNT:'1',GIT_CONFIG_KEY_0:'core.longpaths',GIT_CONFIG_VALUE_0:'true'},timeoutMs:300000,sandboxPolicy:policy(stage)},310000);
        fs.writeFileSync(path.join(dir,'tests.log'),fs.readFileSync(path.join(stage,'tests-progress.log'),'utf8')+'\n'+state.tests.stdout+'\n'+state.tests.stderr);
        state.tests={exitCode:state.tests.exitCode,log:'tests.log'};
      }catch(e){fs.writeFileSync(path.join(dir,'tests.log'),e.message);state.tests={exitCode:1,log:'tests.log'};}
      save();
      if(state.tests.exitCode!==0)throw Error('Synthetic tests failed');
      // Only this synthetic HTTP test gets one loopback endpoint. Build mode never does.
      const reservation=net.createServer();await new Promise(resolve=>reservation.listen(0,'127.0.0.1',resolve));const fixturePort=reservation.address().port;await new Promise(resolve=>reservation.close(resolve));
      await stopGuard();state.httpGuard=await startGuard(fixturePort);save();
      const boundary=await client.call('command/exec',{command:[process.execPath,path.join(stage,'tests/fixtures/consent-bootstrap/http-boundary.cjs'),String(fixturePort),String(port)],cwd:stage,timeoutMs:15000,sandboxPolicy:policy(stage)},20000);
      state.httpBoundary={...JSON.parse(fs.readFileSync(path.join(stage,'http-boundary.json'),'utf8')),exitCode:boundary.exitCode};save();
      if(boundary.exitCode!==0)throw Error('HTTP fixture boundary failed');
      const http=await client.call('command/exec',{command:[process.execPath,'--test','--test-name-pattern=^connection check supports streamable HTTP$',path.join(stage,'tests/tools.test.cjs')],cwd:stage,env:{TMP:tmp,TEMP:tmp,PROJECT_DESK_HTTP_FIXTURE_PORT:String(fixturePort)},timeoutMs:30000,sandboxPolicy:policy(stage)},35000);
      fs.writeFileSync(path.join(dir,'http-test.log'),http.stdout+'\n'+http.stderr);state.httpTest={exitCode:http.exitCode,log:'http-test.log'};save();
      await stopGuard();state.restoredGuard=await startGuard();
      const deniedAgain=await client.call('command/exec',{command:[process.execPath,fixture,sentinel,String(port)],cwd:stage,timeoutMs:15000,sandboxPolicy:policy(stage)},20000);
      state.denyRestored=deniedAgain.exitCode===0;save();
      if(http.exitCode!==0||!state.denyRestored)throw Error('HTTP test or restored network boundary failed');
      state.status='tests-passed';
      if(build){
        state.status='building';state.buildEnabled=true;save();
        const built=await client.call('command/exec',{command:[process.execPath,path.join(stage,'scripts/consent-build.cjs')],cwd:stage,env:{TMP:tmp,TEMP:tmp,TMPDIR:tmp,PROJECT_DESK_CONSENT_BUILD_STAGE:stage,ELECTRON_BUILDER_CACHE:path.join(stage,'.cache/builder')},timeoutMs:600000,sandboxPolicy:policy(stage)},610000);
        fs.writeFileSync(path.join(dir,'build.log'),built.stdout+'\n'+built.stderr);state.build={exitCode:built.exitCode,log:'build.log'};save();
        if(built.exitCode!==0)throw Error('Candidate build failed');
        state.candidate=JSON.parse(fs.readFileSync(path.join(stage,'candidate.json'),'utf8'));
        const exports=path.join(dir,'export');fs.mkdirSync(exports);const artifact=path.join(stage,state.candidate.installer);
        if(sha(artifact)!==state.candidate.sha256)throw Error('Candidate hash mismatch');
        fs.copyFileSync(artifact,path.join(exports,path.basename(artifact)));state.status='diagnostic-candidate-built';
      }
    }
  } catch(e) {state.status='failed';state.error=e.message;}
  finally {
    server?.close();
    if(client?.child) {
      const child=client.child;
      const exited = child.exitCode!==null || child.signalCode!==null;
      const exit = exited ? Promise.resolve() : new Promise(resolve=>child.once('exit',resolve));
      client.child.kill();
      // Do not release the enclosing lease merely because a request timed out.
      let cleanupTimer;
      const confirmed=await Promise.race([exit.then(()=>true),new Promise(resolve=>{cleanupTimer=setTimeout(()=>resolve(false),10000)})]);
      clearTimeout(cleanupTimer);
      state.appServerExitConfirmed=confirmed;
      if(!confirmed) {
        state.status='cleanup-unconfirmed-lease-held';save();
        console.error('Own app-server exit unconfirmed; retaining serial lease. Inspect this job, do not launch another.');
        await new Promise(()=>{setInterval(()=>{},1000);});
      }
    }
    await stopGuard();state.networkGuardClosed=true;
    state.finishedAt=new Date().toISOString();save();
  }
  return {dir,state};
}
async function main() {
  if(!['probe','probe-mxc','suite','setup','crash','build','ui'].includes(process.argv[2])) throw Error('Only diagnostic modes exist');
  const supervision=assertGate();console.log(JSON.stringify({kind:'supervisor-proof',launchId:process.env.PROJECT_DESK_LAUNCH_ID,...supervision}));
  if(process.argv[2]==='ui'){await require('../../consent-ui-runner.cjs').run(process.argv[3]);return;}
  if(process.argv[2]==='setup') {
    const client=new Codex(process.argv[3]);
    const evidence={jobId:crypto.randomUUID(),kind:'sandbox-setup',events:[]};
    const root=path.resolve(__dirname,'../work/consent-bootstrap',evidence.jobId);
    fs.mkdirSync(root,{recursive:true});
    const save=()=>fs.writeFileSync(path.join(root,'job.json'),JSON.stringify(evidence,null,2));
    try {
      await client.connect();
      evidence.before=await client.call('windowsSandbox/readiness',{});save();
      if(evidence.before.status==='updateRequired') {
        const completion=new Promise(resolve=>client.on('notification',m=>{if(m.method==='windowsSandbox/setupCompleted'){evidence.events.push(m);save();resolve(m.params);}}));
        evidence.start=await client.call('windowsSandbox/setupStart',{mode:'elevated',cwd:path.resolve(__dirname,'..')});save();
        if(evidence.start.started) {evidence.completion=await completion;save();}
      }
      evidence.after=await client.call('windowsSandbox/readiness',{});save();
      console.log(JSON.stringify(evidence));
      if(evidence.after.status!=='ready')process.exitCode=1;
    } finally {client.closeTree();save();}
    return;
  }
  const args=process.argv[2]==='probe-mxc'?['-c','windows.sandbox="mxc"']:[];
  // Keep nested Git/SQLite fixtures below Windows path limits.
  const result=await probe({binary:process.argv[3],root:path.resolve(__dirname,'../.work/consent-stage'),args,suite:['suite','build'].includes(process.argv[2]),crash:process.argv[2]==='crash',build:process.argv[2]==='build'});
  console.log(JSON.stringify(result));
  if(result.state.status==='failed')process.exitCode=1;
}
module.exports={policy,assertGate,probe};
if(require.main===module)main().catch(e=>{console.error(e.message);process.exitCode=1;});
