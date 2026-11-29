const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {randomUUID}=require('node:crypto');
const {StringDecoder}=require('node:string_decoder');
const {Codex}=require('./codex.cjs');
const {atomic,json}=require('./store.cjs');
const {cleanRecipe}=require('./tools-config.cjs');
function copyTree(source,target,{maxBytes=512*1024*1024,maxFiles=12000,excludeBuilds=false}={}){
  let bytes=0,count=0;
  const walk=(src,dst,depth=0)=>{if(depth>40)throw Error('Слишком глубокая структура папок');const stat=fs.lstatSync(src);if(stat.isSymbolicLink())throw Error('Сборка не копирует ссылки и junction-папки');if(stat.isDirectory()){fs.mkdirSync(dst,{recursive:true});for(const name of fs.readdirSync(src)){if(excludeBuilds&&depth===0&&name==='builds')continue;walk(path.join(src,name),path.join(dst,name),depth+1);}}else if(stat.isFile()){bytes+=stat.size;count++;if(bytes>maxBytes||count>maxFiles)throw Error('Превышен размер рабочей копии или число файлов');fs.mkdirSync(path.dirname(dst),{recursive:true});fs.copyFileSync(src,dst,fs.constants.COPYFILE_EXCL);}};
  walk(source,target);return {bytes,count};
}
class Builds{
  constructor({binary,nodePath,onChange=()=>{}}){this.binary=binary;this.nodePath=nodePath;this.onChange=onChange;this.active=new Map();this.ready=null;}
  list(store){return store.list('.builds/jobs').map(j=>this.active.get(j.root)?.job.id===j.id?j:{...j,...(j.status==='working'||j.status==='preparing'?{status:'interrupted',error:'Приложение было закрыто до завершения сборки'}:{})}).sort((a,b)=>b.createdAt.localeCompare(a.createdAt));}
  persist(s,j){atomic(s.resolve(`.builds/jobs/${j.id}.json`),j);this.onChange(s.root,j);}
  async probe(){
    if(this.ready)return this.ready;
    this.ready=(async()=>{const root=fs.mkdtempSync(path.join(os.tmpdir(),'ProjectDeskSandbox-')),stage=path.join(root,'stage'),outside=path.join(root,'protected.txt');fs.mkdirSync(stage);fs.writeFileSync(outside,'protected');const c=new Codex(this.binary());
      try{await c.connect();const code=`const fs=require('fs');fs.writeFileSync('ok','ok');try{fs.writeFileSync(${JSON.stringify(outside)},'BAD')}catch{}`;const r=await c.call('command/exec',{command:[this.nodePath,'-e',code],env:{ELECTRON_RUN_AS_NODE:'1'},cwd:stage,timeoutMs:20000,sandboxPolicy:{type:'workspaceWrite',writableRoots:[stage],networkAccess:false,excludeTmpdirEnvVar:true,excludeSlashTmp:true}});if(r.exitCode!==0||!fs.existsSync(path.join(stage,'ok'))||fs.readFileSync(outside,'utf8')!=='protected')throw Error('Не подтверждена изоляция команд. Запуск сборок отключён; обычный процесс вместо песочницы не используется.');return true;}finally{c.closeTree();if(path.resolve(root).startsWith(path.resolve(os.tmpdir())+path.sep+'ProjectDeskSandbox-')){try{fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});}catch{}}}
    })();try{return await this.ready;}catch(e){this.ready=null;throw e;}
  }
  start(store,raw){
    if(this.active.has(store.root))throw Error('В этом проекте уже идёт сборка');
    const recipe=cleanRecipe(raw),job={id:randomUUID(),root:store.root,recipeId:recipe.id,name:recipe.name,status:'preparing',createdAt:new Date().toISOString(),log:'',artifacts:null};
    const entry={job,c:null,stage:null,cancelled:false};this.active.set(store.root,entry);this.persist(store,job);
    entry.done=this.execute(store,recipe,entry).catch(e=>{job.status='failed';job.error=e.message;this.onChange(store.root,job);return job;}).finally(()=>{this.active.delete(store.root);});return {job,done:entry.done};
  }
  async execute(store,recipe,entry){
    const j=entry.job;let c;
    try{
      await this.probe();if(entry.cancelled)throw Error('Сборка отменена');
      const source=store.resolve(recipe.source);if(!fs.existsSync(source)||!fs.statSync(source).isDirectory())throw Error('Папка исходников не найдена');
      const stageRoot=path.join(os.tmpdir(),'ProjectDeskBuilds');fs.mkdirSync(stageRoot,{recursive:true});entry.stage=fs.mkdtempSync(path.join(stageRoot,'run-'));
      copyTree(source,entry.stage,{excludeBuilds:recipe.source==='files'});
      if(entry.cancelled)throw Error('Сборка отменена');
      c=entry.c=new Codex(this.binary());await c.connect();
      if(entry.cancelled)throw Error('Сборка отменена');
      j.status='working';j.startedAt=new Date().toISOString();this.persist(store,j);
      const decoders={stdout:new StringDecoder('utf8'),stderr:new StringDecoder('utf8')};
      c.on('notification',m=>{if(m.method!=='command/exec/outputDelta'||m.params.processId!==j.id)return;const p=m.params;const text=decoders[p.stream||'stdout']?.write(Buffer.from(p.deltaBase64||p.data||'','base64'))||'';j.log=(j.log+text).slice(-512000);this.persist(store,j);});
      const command=recipe.command==='$node'?this.nodePath:recipe.command;
      const result=await c.call('command/exec',{command:[command,...recipe.args],processId:j.id,cwd:entry.stage,env:recipe.command==='$node'?{ELECTRON_RUN_AS_NODE:'1'}:{},timeoutMs:recipe.timeoutSec*1000,sandboxPolicy:{type:'workspaceWrite',writableRoots:[entry.stage],networkAccess:recipe.network,excludeTmpdirEnvVar:true,excludeSlashTmp:true}},recipe.timeoutSec*1000+30000);
      j.log=(j.log+decoders.stdout.end()+decoders.stderr.end()+(result.stdout||'')+(result.stderr||'')).slice(-512000);j.exitCode=result.exitCode;
      if(entry.cancelled){j.status='cancelled';return j;}
      j.status=result.exitCode===0?'completed':'failed';
      if(result.exitCode===0){const output=path.resolve(entry.stage,recipe.output);if(output!==entry.stage&&!output.startsWith(entry.stage+path.sep))throw Error('Выходная папка вне рабочей копии');
        if(fs.existsSync(output)){
          const realOutput=fs.realpathSync(output),realStage=fs.realpathSync(entry.stage);if(realOutput!==realStage&&!realOutput.startsWith(realStage+path.sep))throw Error('Результат ссылается за пределы рабочей копии');
          const relative=`files/builds/${j.id}`,target=store.resolve(relative);fs.mkdirSync(target,{recursive:true});copyTree(output,fs.statSync(output).isDirectory()?target:path.join(target,path.basename(output)),{maxBytes:200*1024*1024,maxFiles:2000});j.artifacts=relative;
        }else j.warning='Команда завершена, но указанный путь результата не создан.';
      }
      return j;
    }catch(e){j.status=entry.cancelled?'cancelled':'failed';j.error=e.message;return j;}
    finally{j.finishedAt=new Date().toISOString();c?.closeTree();if(entry.stage){const expected=path.resolve(os.tmpdir(),'ProjectDeskBuilds')+path.sep;if(path.resolve(entry.stage).startsWith(expected)){try{fs.rmSync(entry.stage,{recursive:true,force:true,maxRetries:5,retryDelay:100});}catch{j.cleanupWarning='Временная рабочая копия пока занята Windows: '+entry.stage;}}}this.persist(store,j);}
  }
  async stop(root){const entry=this.active.get(root);if(!entry)return false;entry.cancelled=true;if(entry.c)entry.c.closeTree();return true;}
  close(){for(const e of this.active.values()){e.cancelled=true;e.c?.closeTree();}}
}
module.exports={Builds,copyTree};
