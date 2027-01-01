const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {randomUUID}=require('node:crypto');
const {StringDecoder}=require('node:string_decoder');
const {Codex}=require('./codex.cjs');
const {atomic,json}=require('./store.cjs');
const {cleanRecipe}=require('./tools-config.cjs');
// Resolve Windows 8.3 TEMP aliases before both sandbox admission and cleanup.
const temporaryRoot=()=>fs.realpathSync.native(os.tmpdir());
const evidence=require('./runner-receipts.cjs');
function copyTree(source,target,{maxBytes=512*1024*1024,maxFiles=12000,excludeBuilds=false}={}){
  let bytes=0,count=0;
  const walk=(src,dst,depth=0)=>{if(depth>40)throw Error('Слишком глубокая структура папок');const stat=fs.lstatSync(src);if(stat.isSymbolicLink())throw Error('Сборка не копирует ссылки и junction-папки');if(stat.isDirectory()){fs.mkdirSync(dst,{recursive:true});for(const name of fs.readdirSync(src)){if(excludeBuilds&&depth===0&&name==='builds')continue;walk(path.join(src,name),path.join(dst,name),depth+1);}}else if(stat.isFile()){bytes+=stat.size;count++;if(bytes>maxBytes||count>maxFiles)throw Error('Превышен размер рабочей копии или число файлов');fs.mkdirSync(path.dirname(dst),{recursive:true});fs.copyFileSync(src,dst,fs.constants.COPYFILE_EXCL);}};
  walk(source,target);return {bytes,count};
}
const nativePack=require('./native-pack-evidence.cjs');
const retention=require('./build-evidence-store.cjs');
function isolatedEnv(stage,isNode){
  // Allocate only after input admission. No user TEMP or extra writable root.
  const temp=fs.mkdtempSync(path.join(stage,'.pd-temp-'));
  return {TMP:temp,TEMP:temp,TMPDIR:temp,...(isNode?{ELECTRON_RUN_AS_NODE:'1'}:{})};
}
function closeRunner(entry){
  if(!entry.c&&!entry.closing)return Promise.resolve();
  if(!entry.closing){
    try{entry.closing=Promise.resolve(entry.c.closeTree());}
    catch(error){entry.closing=Promise.reject(error);}
  }
  return entry.closing;
}
class Builds{
  constructor({binary,nodePath,onChange=()=>{},receipts}){this.receipts=receipts;this.binary=binary;this.nodePath=nodePath;this.onChange=onChange;this.active=new Map();this.ready=null;}
  list(store){return store.list('.builds/jobs').map(j=>{const job=this.active.get(j.root)?.job.id===j.id?j:{...j,...(j.status==='working'||j.status==='preparing'?{status:'interrupted',...(j.diagnostics?{diagnostics:{...j.diagnostics,complete:false},reason:'restart'}:{}),error:'Приложение было закрыто до завершения сборки'}:{})};const m=require('./operation-metrics.cjs');return {...job,timing:m.snapshot({build:m.buildRecord(job)})};}).sort((a,b)=>b.createdAt.localeCompare(a.createdAt));}
  verifyReceipt(store,recipe,id,nativeResolve){
    if(!this.receipts)throw Error('Проверки исполнителя недоступны');
    const receipt=this.receipts.read(id);if(receipt.version!==2)throw Error('Формат квитанции устарел. Повторите проверку встроенным исполнителем.');if(!/^[a-f0-9-]{36}$/.test(receipt.jobId))throw Error('Неверная связь квитанции со сборкой');
    const job=json(store.resolve('.builds/jobs/'+receipt.jobId+'.json'));
    if(!job||job.receiptId!==id||job.status!=='completed'||job.exitCode!==0||(job.artifacts||null)!==(receipt.artifacts?.path||null))throw Error('Результат проверки отсутствует или изменён');
    if(job.id!==receipt.jobId||job.projectId!==receipt.projectId||job.recipeId!==receipt.recipeId||
       recipe.id!==receipt.recipeId||job.artifacts&&job.artifacts!=='files/builds/'+job.id)throw Error('Runner identity mismatch');
    if(recipe.toolPins)require('./recipe-pins.cjs').verify(recipe,this.nodePath);
    if(recipe.testRuntime)require("./test-runtime.cjs").verify(recipe,store.resolve(recipe.source));
    const normalized=cleanRecipe(recipe),retained=retention.applies(normalized,store);
    const artifactRows=job.artifacts?evidence.manifest(store.resolve(job.artifacts)):null;
    const artifacts=job.artifacts?{path:job.artifacts,manifestHash:evidence.hash(artifactRows)}:null;
    const source=evidence.manifest(store.resolve(recipe.source),{excludeBuilds:recipe.source==='files'});
    const environment=evidence.environment(this.binary(),this.nodePath,recipe);
    const verified=this.receipts.verify(id,{projectId:store.project().id,recipe:normalized,source,environment,log:job.log,artifacts});
    if(retained)retention.verify(this.receipts,job,verified);
    if(nativePack.requested(normalized)){
      // Only use the saved review after authenticating the exact E1 rows above.
      const release=nativePack.releaseContext(store,job,verified,artifactRows);
      const pack=nativePack.begin(this,store,recipe,job,source,environment,nativeResolve,release);
      if(!artifacts||pack.verify(store.resolve(job.artifacts))!==artifacts.manifestHash)throw Error('Native evidence mismatch');
    }
    return verified;
  }
  persist(s,j){atomic(s.resolve(`.builds/jobs/${j.id}.json`),j);this.onChange(s.root,j,s);}
  async probe(retained=false){
    if(retained)require('./writer-guard.cjs').preflight();
    const probeIdentity=evidence.hash({binary:evidence.executable(this.binary()),node:evidence.executable(this.nodePath),platform:process.platform});
    if(this.ready&&this.probeIdentity===probeIdentity)return this.ready;this.probeIdentity=probeIdentity;
    this.ready=(async()=>{const root=fs.mkdtempSync(path.join(temporaryRoot(),'ProjectDeskSandbox-')),stage=path.join(root,'stage'),outside=path.join(root,'protected.txt');fs.mkdirSync(stage);fs.writeFileSync(outside,'protected');const c=new Codex(this.binary(),[],{cwd:stage});
      try{await c.connect();const code=`const fs=require('fs'),path=require('path'),tmp=require('os').tmpdir();if(path.dirname(tmp)!==process.cwd())throw Error('Temp outside stage');fs.mkdtempSync(path.join(tmp,'probe-'));fs.writeFileSync('ok','ok');try{fs.writeFileSync(${JSON.stringify(outside)},'BAD')}catch{}`;const r=await c.call('command/exec',{command:[this.nodePath,'-e',code],env:isolatedEnv(stage,true),cwd:stage,timeoutMs:20000,sandboxPolicy:{type:'workspaceWrite',writableRoots:[stage],networkAccess:false,excludeTmpdirEnvVar:true,excludeSlashTmp:true}});if(r.exitCode!==0||!fs.existsSync(path.join(stage,'ok'))||fs.readFileSync(outside,'utf8')!=='protected')throw Error('Не подтверждена изоляция команд: '+JSON.stringify({exitCode:r.exitCode,stageWritable:fs.existsSync(path.join(stage,'ok')),protectedUnchanged:fs.readFileSync(outside,'utf8')==='protected',stderr:String(r.stderr||'').slice(-1000)})+'. Запуск сборок отключён; обычный процесс вместо песочницы не используется.');return true;}finally{c.closeTree();if(path.resolve(root).startsWith(path.resolve(temporaryRoot())+path.sep+'ProjectDeskSandbox-')){try{fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});}catch{}}}
    })();const pending=this.ready;try{return await pending;}catch(e){if(this.ready===pending)this.ready=null;throw e;}
  }
  start(store,raw,context={}){
    if(this.active.has(store.root))throw Error('В этом проекте уже идёт сборка');
    const recipe=cleanRecipe(raw);
    if(raw.local&&retention.applies(recipe,store))throw Error('Work17 isolated checkout required');
    const job={id:randomUUID(),root:store.root,projectId:store.project().id,workId:context.workId||null,metricStage:recipe.metricStage||'build',recipeId:recipe.id,name:recipe.name,status:'preparing',createdAt:new Date().toISOString(),log:'',artifacts:null};
    const entry={job,context,c:null,stage:null,cancelled:false};this.active.set(store.root,entry);this.persist(store,job);
    entry.done=this.execute(store,recipe,entry,context.nativeResolve).catch(e=>{job.status='failed';job.error=e.message;this.onChange(store.root,job);return job;}).finally(()=>{this.active.delete(store.root);});return {job,done:entry.done};
  }
  async execute(store,recipe,entry,nativeResolve){
    const pathToSource=store.resolve(recipe.source);
    if(!fs.existsSync(pathToSource)||!fs.statSync(pathToSource).isDirectory())throw Error('Папка исходников не найдена');
    const special=retention.applies(recipe,store);
    if(require('./work17-volume.cjs').applies(recipe,pathToSource)!==special)throw Error('Work17 source alias');
    if(!special&&!nativePack.requested(recipe)){
      return this.executeOrdinary(store,recipe,entry);
    }
    if(recipe.local||recipe.verifyArchive||recipe.jdkCheck||recipe.packCheck||recipe.testRuntime||recipe.contract?.measurements?.length)
      throw Error('Unsupported Work17 recipe combination');
    entry.job.executionMode='isolated';
    const j=entry.job;let c,admission,diag,stageTimer,launched=false,stopped=false,captureStarted=false,sealStarted=false;const admissionStore=new (require('./native-admission.cjs').NativeAdmission)(store,'build');
    try{
      const pins=require('./recipe-pins.cjs');if(recipe.toolPins)pins.verify(recipe,this.nodePath);
      const retained=retention.applies(recipe,store);
      const volume=retained?retention.requireStageQuota(this.receipts,recipe):null;
      const source=store.resolve(recipe.source);if(!fs.existsSync(source)||!fs.statSync(source).isDirectory())throw Error('Папка исходников не найдена');
      const sourceManifest=evidence.manifest(source,{excludeBuilds:recipe.source==='files'});
      if(entry.context.reviewScope)require('./work-test.cjs').validate(recipe,entry.context.reviewScope,sourceManifest);
      const command=evidence.executable(recipe.command==='$node'?this.nodePath:recipe.command).file;
      const sourceBytes=sourceManifest.reduce((total,file)=>total+file.size,0),workspaceBytes=(recipe.workspaceMB??512)*1024**2,outputBytes=(recipe.outputMB??200)*1024**2;
      const allocations=[{path:retained?volume.stage:temporaryRoot(),bytes:sourceBytes+workspaceBytes+outputBytes,label:'source, working files and output'},{path:store.resolve('files/builds'),bytes:outputBytes,label:'published output'}];
      if(retained){
        if(sourceBytes+16*1024**2>512*1024**2||sourceManifest.length+32>12000)throw Error('Work17 source reserve');
        allocations.push({path:volume.vault,bytes:outputBytes+64*1024**2,label:'Work17 diagnostics'});
      }
      j.preflight={checkedAt:new Date().toISOString(),workspaceBudgetMB:recipe.workspaceMB??512,budgetBasis:recipe.workspaceMB===undefined?'default estimate':'configured estimate',volumes:require('./disk-space.cjs').assertAllocations(allocations,{purpose:'рабочей копии и результата сборки'})};
      const environment=evidence.environment(this.binary(),this.nodePath,recipe);
      await this.probe(retained);if(entry.cancelled)throw Error('Сборка отменена');
      if(retained){
        j.writerProtocol='W1';
        diag=new retention.Diagnostics(this.receipts,recipe,j,sourceManifest,environment,volume);
        this.persist(store,j);
      }
      const stageRoot=retained?diag.root:path.join(temporaryRoot(),'ProjectDeskBuilds');
      if(!retained)fs.mkdirSync(stageRoot,{recursive:true});
      entry.stage=fs.mkdtempSync(path.join(stageRoot,'run-'));
      diag?.stage(entry.stage);
      copyTree(source,entry.stage,{excludeBuilds:recipe.source==='files'});
      if(evidence.hash(sourceManifest)!==evidence.hash(evidence.manifest(entry.stage)))throw Error('Исходники изменились при подготовке проверки');
      require('./disk-space.cjs').assertAllocations([{path:entry.stage,bytes:workspaceBytes+outputBytes,label:'remaining working files and output'},...allocations.slice(1)],{purpose:'оставшейся работы сборки'});
      if(this.receipts&&environment!==evidence.environment(this.binary(),this.nodePath,recipe))throw Error('Окружение изменилось при подготовке проверки');
      if(entry.cancelled)throw Error('Сборка отменена');
      c=entry.c=new Codex(this.binary(),[],{cwd:entry.stage});await c.connect();
      if(entry.cancelled)throw Error('Сборка отменена');
      const {timeoutSec,progressSec,workspaceMB,outputMB,outputFiles,...operation}=recipe;
      try{admission=admissionStore.admit({jobId:j.id,operation,expected:sourceManifest,actual:evidence.manifest(entry.stage),relay:{identity:evidence.environment(this.binary(),this.nodePath,recipe),expectedIdentity:environment,ready:true},timeoutMs:(recipe.timeoutSec??120)*1000,progressMs:(recipe.progressSec??recipe.timeoutSec??120)*1000,hardLimitMs:600000,guards:{disk:j.preflight.checkedAt,sandbox:'native probe completed',permissions:'command workspace policy remains authoritative'}});j.admission=admission;}catch(error){j.admission=error.admission||admission;throw error;}
      // Admission compares S0 first. Controlled inputs are not part of S0.
      const pack=nativePack.requested(recipe)?nativePack.begin(this,store,recipe,j,sourceManifest,environment,nativeResolve):null;
      if(recipe.args[0]==='scripts/w17-native-report.cjs'){
        if(!process.resourcesPath||path.resolve(process.resourcesPath,'app/lib')!==__dirname||
           require('../package.json').version!=='3.0.101'||!retained||!entry.context.reviewScope||
           j.workId!==require('./readonly-source-host.cjs').APPROVED.workId||evidence.hash(sourceManifest)!==recipe.args[3])throw Error('Work17 review scope required');
        nativePack.stageTestImage(this.receipts,entry.stage,recipe,sourceManifest);
      }
      pack?.inject(entry.stage);
      if(entry.cancelled)throw Error('Сборка отменена');
      j.status='working';j.startedAt=new Date().toISOString();this.persist(store,j);
      admissionStore.start(admission,j.startedAt);
      const decoders={stdout:new StringDecoder('utf8'),stderr:new StringDecoder('utf8')};
      let streamError;
      const tail=(name,bytes)=>{
        const text=decoders[name].write(bytes);
        if(text)admissionStore.progress(admission);
        j.log=(j.log+text).slice(-512000);
      };
      c.on('notification',m=>{
        if(m.method!=='command/exec/outputDelta'||m.params?.processId!==j.id||entry.outputClosed)return;
        if(streamError){
          // A decode or volume error can precede the first unverified record.
          if(diag&&!diag.unverified?.truncated&&!diag.unverified?.failed){
            try{diag.delta(m.params,true);}
            catch(error){if(diag.unverified?.failed)entry.streamError=Error(streamError.message+' | '+error.message);}
          }
          return;
        }
        const p=m.params;
        try{
          if(diag)tail(p.stream,diag.delta(p));
          else if(Object.hasOwn(decoders,p.stream||'stdout'))tail(p.stream||'stdout',Buffer.from(p.deltaBase64||p.data||'','base64'));
          this.persist(store,j);
        }catch(error){
          streamError=error;entry.streamError=error;
          closeRunner(entry).catch(()=>{});
        }
      });
      if(diag){
        diag.checkVolume();
        stageTimer=setInterval(()=>{
          if(streamError)return;
          try{diag.checkVolume();}
          catch(error){
            entry.streamError=streamError=error;
            closeRunner(entry).catch(()=>{});
          }
        },250);
      }
      if(recipe.toolPins)j.toolCheck=pins.verify(recipe,this.nodePath);
      launched=true;
      const result=await c.call('command/exec',{command:[command,...recipe.args],processId:j.id,cwd:entry.stage,env:diag?isolatedEnv(entry.stage,recipe.command==='$node'):recipe.command==='$node'?{ELECTRON_RUN_AS_NODE:'1'}:{},timeoutMs:recipe.timeoutSec*1000,
        ...(diag?{streamStdoutStderr:true,outputBytesCap:32*1024**2}:{}),
        sandboxPolicy:{type:'workspaceWrite',writableRoots:[entry.stage],networkAccess:recipe.network,excludeTmpdirEnvVar:true,excludeSlashTmp:true}},recipe.timeoutSec*1000+30000,
        diag?{jobId:j.id,cwd:entry.stage,command,recipe,source:evidence.hash(sourceManifest),environment}:undefined);
      j.commandFinishedAt=new Date().toISOString();j.exitCode=result.exitCode;
      if(diag){
        j.signal=result.signal??null;
        try{
          try{if(result.writer)j.writer=result.writer;diag.exit(j);}
          finally{
            const closed=await closeRunner(entry);
            stopped=closed?.terminal===true&&closed===result.writer&&typeof closed.attempt==='string'&&
              closed.jobId===j.id&&closed.pin===require('./writer-guard.cjs').pin&&
              /^[a-f0-9]{64}$/.test(closed.attempt);
            entry.confirmedWriter=stopped?closed:null;
          }
        }catch(error){diag.preserveFinal(result);throw error;}
        finally{entry.outputClosed=true;}
        j.terminal=Number.isInteger(result.exitCode)&&result.terminal===true&&stopped;
        diag.finishStreams(result,tail,streamError);
        if(result.timedOut||result.timeout)throw Error('Runner timeout');
        if(result.cancelled){entry.cancelled=true;throw Error('Runner cancelled');}
        if(!j.terminal||j.signal!==null)throw Error('Runner nonterminal or signalled');
      }
      j.log=(j.log+decoders.stdout.end()+decoders.stderr.end()+(diag?'':(result.stdout||'')+(result.stderr||''))).slice(-512000);
      if(streamError)throw streamError;
      if(entry.cancelled){j.status='cancelled';return j;}
      if(diag&&result.exitCode!==0){j.status='failed';j.reason='nonzero';return j;}
      if(!diag&&(!pack||result.exitCode!==0))j.status=result.exitCode===0?'completed':'failed';
      let sealed;
      if(diag){
        captureStarted=true;
        diag.capture(entry.stage,j.terminal);
        if(!diag.present)throw Error('Work17 missing output');
      }
      if(pack){
        if(result.exitCode!==0)return j;
        await closeRunner(entry);c=null;entry.c=null;
        if(entry.cancelled)throw Error('Сборка отменена');
        const relative='files/builds/'+j.id,target=store.resolve(relative);
        fs.mkdirSync(path.dirname(target),{recursive:true});
        sealed=pack.publish(entry.stage,target);
        j.artifacts=relative;
      }else if(diag){
        const relative='files/builds/'+j.id,target=store.resolve(relative);
        fs.mkdirSync(path.dirname(target),{recursive:true});fs.mkdirSync(target);
        copyTree(path.join(diag.dir,'output'),target,{maxBytes:outputBytes,maxFiles:recipe.outputFiles??2000});
        sealed=require('./work-test.cjs').nativeReport(recipe)
          ?nativePack.verifyTestOutput(target,recipe,sourceManifest)
          :evidence.hash(nativePack.tree(target));
        j.artifacts=relative;
      }else if(result.exitCode===0){const output=path.resolve(entry.stage,recipe.output);if(output!==entry.stage&&!output.startsWith(entry.stage+path.sep))throw Error('Выходная папка вне рабочей копии');
        if(fs.existsSync(output)){
          const realOutput=fs.realpathSync(output),realStage=fs.realpathSync(entry.stage);if(realOutput!==realStage&&!realOutput.startsWith(realStage+path.sep))throw Error('Результат ссылается за пределы рабочей копии');
          const relative=`files/builds/${j.id}`,target=store.resolve(relative);fs.mkdirSync(target,{recursive:true});copyTree(output,fs.statSync(output).isDirectory()?target:path.join(target,path.basename(output)),{maxBytes:outputBytes,maxFiles:recipe.outputFiles??2000});j.artifacts=relative;
        }else j.warning='Команда завершена, но указанный путь результата не создан.';
      }
      if(recipe.toolPins)pins.verify(recipe,this.nodePath);
      if(this.receipts){
        if(environment!==evidence.environment(this.binary(),this.nodePath,recipe))throw Error('Окружение или исполняемый файл изменились во время проверки');
        if(diag){
          if(entry.cancelled||!j.terminal||sealed!==diag.outputHash||
            evidence.hash(nativePack.tree(store.resolve(j.artifacts)))!==sealed)throw Error('Work17 publish mismatch');
          j.reason='terminal';sealStarted=true;diag.seal(j,true);
        }
        j.receiptId=this.receipts.issue({projectId:store.project().id,recipe,source:sourceManifest,environment,observedStage:require('./receipt-stage.cjs').capture(recipe,sourceManifest,environment,j.workId),jobId:j.id,exitCode:result.exitCode,log:j.log,artifacts:j.artifacts?{path:j.artifacts,manifestHash:sealed??evidence.hash(evidence.manifest(store.resolve(j.artifacts)))}:null}).id;
      }
      if(diag||pack)j.status='completed';
      return j;
    }catch(e){
      if(entry.streamError)e=entry.streamError;
      if(diag)j.diagnostics.complete=false;
      j.status=entry.cancelled?'cancelled':'failed';j.error=e.message;
      if(diag)j.reason=entry.cancelled?'cancelled':/timeout|timed out|таймаут/i.test(e.message)?'timeout':
        /limit|cap|reserve/i.test(e.message)?'limit':launched&&!j.commandFinishedAt?'disconnect':'validation';
      return j;
    }finally{
      clearInterval(stageTimer);
      let cleanup=!diag;
      if(diag){
        const incomplete=error=>{
          j.status=entry.cancelled?'cancelled':'failed';j.diagnostics.complete=false;
          if(j.reason==='terminal')j.reason='validation';
          j.error=[j.error,error.message].filter(Boolean).join(' | ');
          delete j.receiptId;
        };
        try{
          const closed=await closeRunner(entry);
          stopped=(!entry.c&&!launched)||(retention.treeStopped(closed)&&entry.confirmedWriter===closed);
        }catch(error){incomplete(error);}
        finally{entry.outputClosed=true;}
        // A transport loss leaves the original working tree in quarantine,
        // even if closing the client subsequently reports success.
        const canExport=stopped&&(!launched||!!j.commandFinishedAt);
        if(!captureStarted&&canExport){
          try{diag.capture(entry.stage,stopped);}
          catch(error){incomplete(error);}
        }
        if(entry.cancelled){j.reason='cancelled';j.status='cancelled';}
        if(!sealStarted)try{diag.seal(j,false);}catch(error){incomplete(error);}
        j.finishedAt=new Date().toISOString();
        cleanup=canExport&&!diag.exportFailed&&diag.copied&&diag.sealed===true;
        if(!cleanup)j.diagnostics.quarantined=true;
      }else{
        j.finishedAt=new Date().toISOString();
        if(c)closeRunner(entry).catch(()=>{});
      }
      if(admission)try{admissionStore.finish(admission,j.status,j.commandFinishedAt||j.finishedAt);}catch(error){j.timingWarning=error.message;}
      if(cleanup&&entry.stage&&diag){
        try{diag.cleanup();}
        catch(error){j.cleanupWarning='Work17: рабочая копия сохранена в карантине Windows · '+error.message;}
      }else if(cleanup&&entry.stage){
        const expected=path.resolve(temporaryRoot(),'ProjectDeskBuilds')+path.sep;
        if(path.resolve(entry.stage).startsWith(expected)){
          try{fs.rmSync(entry.stage,{recursive:true,force:true,maxRetries:5,retryDelay:100});}
          catch{j.cleanupWarning='Временная рабочая копия пока занята Windows: '+entry.stage;}
        }
      }
      if(diag)try{diag.end(j);}catch(error){
        j.status='failed';j.diagnostics.complete=false;delete j.receiptId;
        j.error=[j.error,error.message].filter(Boolean).join(' | ');
      }
      this.persist(store,j);
    }
  }
  async executeOrdinary(store,recipe,entry){
    const j=entry.job;let c,admission;const admissionStore=new (require('./native-admission.cjs').NativeAdmission)(store,'build');
    try{
      const pins=require('./recipe-pins.cjs');if(recipe.toolPins)pins.verify(recipe,this.nodePath);
      const source=store.resolve(recipe.source);if(!fs.existsSync(source)||!fs.statSync(source).isDirectory())throw Error('Папка исходников не найдена');
      const sourceManifest=evidence.manifest(source,{excludeBuilds:recipe.source==='files'});
      if(entry.context.reviewScope)require('./work-test.cjs').validate(recipe,entry.context.reviewScope,sourceManifest);
      if(recipe.testRuntime&&!entry.context.reviewScope)throw Error("Требуется область ревью");
      const runtime=recipe.testRuntime?require("./test-runtime.cjs").verify(recipe,source):null;
      if(runtime)j.runtime={pin:runtime.pin,files:runtime.rows.length,bytes:runtime.rows.reduce((n,x)=>n+x.size,0)};
      if(recipe.jdkCheck){
        if(!recipe.toolPins)throw Error("Для JDK закрепите программу рецепта");
        require("./jdk-probe.cjs").verify(recipe.jdkCheck,sourceManifest);
      }
      if(recipe.packCheck){
       j.packCheck=require('./pack-check.cjs').scan({resolve:name=>store.resolve(recipe.source+'/'+name)},recipe.packCheck);
       if(!j.packCheck.ready)throw Error('Предварительная проверка модов: '+j.packCheck.issues.slice(0,8).map(x=>(x.id||x.source)+' — '+(x.detail||x.reason)).join(', '));
      }
      const command=evidence.executable(recipe.command==='$node'?this.nodePath:recipe.command).file;
      const sourceBytes=sourceManifest.reduce((total,file)=>total+file.size,0),workspaceBytes=(recipe.workspaceMB??512)*1024**2,outputBytes=(recipe.outputMB??200)*1024**2;
      const allocations=[{path:temporaryRoot(),bytes:sourceBytes+(j.runtime?.bytes||0)+workspaceBytes+outputBytes,label:'source, working files and output'},{path:store.resolve('files/builds'),bytes:outputBytes,label:'published output'}];
      j.preflight={checkedAt:new Date().toISOString(),workspaceBudgetMB:recipe.workspaceMB??512,budgetBasis:recipe.workspaceMB===undefined?'default estimate':'configured estimate',volumes:require('./disk-space.cjs').assertAllocations(allocations,{purpose:'рабочей копии и результата сборки'})};
      const environment=evidence.environment(this.binary(),this.nodePath,recipe);
      j.executionMode=recipe.local?'local':'isolated';
      if(recipe.local){
        if(!entry.context.authorize||!entry.context.validate)throw Error('Нет разрешения локального запуска');
        const grant=await entry.context.authorize(evidence.hash(sourceManifest));
        if(!grant.local||grant.binary.file!==command)throw Error('Программа изменилась');
        j.accessDecision=grant.confirmed?'once':'trusted';
      }else await this.probe();
      if(entry.cancelled)throw Error('Сборка отменена');
      const stageRoot=path.join(temporaryRoot(),'ProjectDeskBuilds');fs.mkdirSync(stageRoot,{recursive:true});if(fs.realpathSync.native(stageRoot)!==stageRoot||fs.lstatSync(stageRoot).isSymbolicLink())throw Error('Недопустимый временный каталог');
      entry.stage=fs.mkdtempSync(path.join(stageRoot,'run-'));
      entry.stageIdentity=fs.lstatSync(entry.stage,{bigint:true});
      copyTree(source,entry.stage,{excludeBuilds:recipe.source==='files'});
      if(evidence.hash(sourceManifest)!==evidence.hash(evidence.manifest(entry.stage)))throw Error('Исходники изменились при подготовке проверки');
      const expected=runtime?require("./test-runtime.cjs").stage(entry.stage,sourceManifest,runtime):sourceManifest;
      require('./disk-space.cjs').assertAllocations([{path:entry.stage,bytes:workspaceBytes+outputBytes,label:'remaining working files and output'},allocations[1]],{purpose:'оставшейся работы сборки'});
      if(this.receipts&&environment!==evidence.environment(this.binary(),this.nodePath,recipe))throw Error('Окружение изменилось при подготовке проверки');
      if(entry.cancelled)throw Error('Сборка отменена');
      if(!recipe.local){
        c=entry.c=new Codex(this.binary(),[],{cwd:entry.stage});await c.connect();
      }
      if(entry.cancelled)throw Error('Сборка отменена');
      if(recipe.jdkCheck){
        pins.verify(recipe,this.nodePath);
        const env=isolatedEnv(entry.stage,false);
        try{j.jdkCheck=await require("./jdk-probe.cjs").probe(c,entry.stage,command,recipe.jdkCheck,env);}
        finally{fs.rmSync(env.TMP,{recursive:true,force:true});}
        if(entry.cancelled)throw Error("Сборка отменена");
      }
      const {timeoutSec,progressSec,workspaceMB,outputMB,outputFiles,...operation}=recipe;
      try{admission=admissionStore.admit({jobId:j.id,operation,expected,actual:evidence.manifest(entry.stage),relay:{identity:evidence.environment(this.binary(),this.nodePath,recipe),expectedIdentity:environment,ready:true},timeoutMs:(recipe.timeoutSec??120)*1000,progressMs:(recipe.progressSec??recipe.timeoutSec??120)*1000,hardLimitMs:600000,guards:{disk:j.preflight.checkedAt,sandbox:recipe.local?'user-authorized local execution':'native probe completed',permissions:'command workspace policy remains authoritative'}});j.admission=admission;}catch(error){j.admission=error.admission||admission;throw error;}
      j.status='working';j.startedAt=new Date().toISOString();this.persist(store,j);
      admissionStore.start(admission,j.startedAt);
      const decoders={stdout:new StringDecoder('utf8'),stderr:new StringDecoder('utf8')};
      if(c)c.on('notification',m=>{if(m.method!=='command/exec/outputDelta'||m.params.processId!==j.id)return;const p=m.params;const text=decoders[p.stream||'stdout']?.write(Buffer.from(p.deltaBase64||p.data||'','base64'))||'';if(text)admissionStore.progress(admission);j.log=(j.log+text).slice(-512000);this.persist(store,j);});
      if(recipe.toolPins)j.toolCheck=pins.verify(recipe,this.nodePath);
      if(recipe.local)entry.context.validate();
      const result=recipe.local?await require('./access-policy.cjs').execute(entry,command,recipe):await c.call('command/exec',{command:[command,...recipe.args],processId:j.id,cwd:entry.stage,env:isolatedEnv(entry.stage,recipe.command==='$node'),timeoutMs:recipe.timeoutSec*1000,sandboxPolicy:{type:'workspaceWrite',writableRoots:[entry.stage],networkAccess:recipe.network,excludeTmpdirEnvVar:true,excludeSlashTmp:true}},recipe.timeoutSec*1000+30000);
      j.commandFinishedAt=new Date().toISOString();j.log=(j.log+decoders.stdout.end()+decoders.stderr.end()+(result.stdout||'')+(result.stderr||'')).slice(-512000);j.exitCode=result.exitCode;
      if(entry.cancelled){j.status='cancelled';return j;}
      if(recipe.toolPins)pins.verify(recipe,this.nodePath);
      if(result.exitCode===0&&recipe.contract?.measurements.length){
        j.measurements=require('./recipe-contract.cjs').assess(recipe.contract,j.log);
        const bad=j.measurements.find(m=>m.status!=='passed');
        if(bad)throw Error('Проверка '+bad.id+' ('+bad.status+'): ожидалось '+bad.expected+' '+bad.unit+', получено '+(bad.actual===null?'нет данных':bad.actual+' '+bad.actualUnit));
      }
      j.status=result.exitCode===0?'completed':'failed';
      if(result.exitCode===0){const output=path.resolve(entry.stage,recipe.output);if(output!==entry.stage&&!output.startsWith(entry.stage+path.sep))throw Error('Выходная папка вне рабочей копии');
        if(fs.existsSync(output)){
          const realOutput=fs.realpathSync(output),realStage=fs.realpathSync(entry.stage);if(realOutput!==realStage&&!realOutput.startsWith(realStage+path.sep))throw Error('Результат ссылается за пределы рабочей копии');
          const relative='files/builds/'+j.id,target=store.resolve(relative);
          const limits={maxBytes:outputBytes,maxFiles:recipe.outputFiles??2000};
          if(recipe.verifyArchive){
            const base=path.dirname(target);fs.mkdirSync(base,{recursive:true});
            const draft=fs.mkdtempSync(path.join(base,'.check-')),identity=fs.statSync(draft,{bigint:true});let published=false;
            try{
              copyTree(output,draft,limits);
              const before=evidence.hash(evidence.manifest(draft));
              j.archiveProof=await require('./archive-proof.cjs').inspect(draft);
              if(before!==evidence.hash(evidence.manifest(draft))||entry.cancelled)throw Error('Проверка ZIP отменена или файлы изменились');
              fs.renameSync(draft,target);published=true;
            }finally{
              if(!published&&fs.existsSync(draft)){
                const now=fs.lstatSync(draft,{bigint:true});
                if(now.isDirectory()&&now.dev===identity.dev&&now.ino===identity.ino)fs.rmSync(draft,{recursive:true,force:true});
              }
            }
          }else{
            fs.mkdirSync(target,{recursive:true});copyTree(output,fs.statSync(output).isDirectory()?target:path.join(target,path.basename(output)),limits);
          }
          j.artifacts=relative;
        }else if(recipe.verifyArchive)throw Error('Нет папки с результатом ZIP');else j.warning='Команда завершена, но указанный путь результата не создан.';
      }
      if(runtime)require("./test-runtime.cjs").verify(recipe,source);
      if(this.receipts&&!recipe.local){if(environment!==evidence.environment(this.binary(),this.nodePath,recipe))throw Error('Окружение или исполняемый файл изменились во время проверки');j.receiptId=this.receipts.issue({projectId:store.project().id,recipe,source:sourceManifest,environment,observedStage:require('./receipt-stage.cjs').capture(recipe,sourceManifest,environment,j.workId),jobId:j.id,exitCode:result.exitCode,log:j.log,artifacts:j.artifacts?{path:j.artifacts,manifestHash:evidence.hash(evidence.manifest(store.resolve(j.artifacts)))}:null}).id;}
      return j;
    }catch(e){j.status=entry.cancelled?'cancelled':'failed';j.error=e.message;return j;}
    finally{j.finishedAt=new Date().toISOString();if(admission)try{admissionStore.finish(admission,j.status,j.commandFinishedAt||j.finishedAt);}catch(error){j.timingWarning=error.message;}c?.closeTree();
      if(entry.stage){const expected=path.resolve(temporaryRoot(),'ProjectDeskBuilds')+path.sep;if(path.resolve(entry.stage).startsWith(expected)){try{await require('./stage-cleanup.cjs').removeStage(entry.stage,entry.stageIdentity);}catch{j.cleanupWarning='Временная рабочая копия пока занята Windows: '+entry.stage;}}}this.persist(store,j);}
  }
  async stop(root){const entry=this.active.get(root);if(!entry||entry.job.receiptId)return false;entry.cancelled=true;if(entry.c)await closeRunner(entry);return true;}
  close(){for(const e of this.active.values()){if(e.job.receiptId)continue;e.cancelled=true;if(e.c)closeRunner(e).catch(()=>{});}}
}
module.exports={Builds,copyTree};
