const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const {Store,atomic,json}=require('./store.cjs'),{pathsOverlap}=require('./task-plan.cjs');
const reserved=new Set(['project.json','tasks','notes','knowledge','instructions','skills','chats','checkpoints','.requests','.history','.orchestrator','.reviews','.builds','.tools','.git','node_modules','Library','Temp','Logs','dist','.work']);
const sha=p=>fs.existsSync(p)?createHash('sha256').update(fs.readFileSync(p)).digest('hex'):null;
function checkedFile(base,relative){const target=path.resolve(base,relative);if(target!==base&&!target.startsWith(base+path.sep))throw Error('Путь вне worktree');let at=target;while(at!==path.dirname(base)){try{if(fs.lstatSync(at).isSymbolicLink())throw Error('Ссылки в worktree запрещены');}catch(e){if(e.code!=='ENOENT')throw e;}if(at===base)break;at=path.dirname(at);}return target;}
function git(cwd,args){const runner=require('./codebase-git.cjs').git;if(fs.existsSync(path.join(cwd,'.git'))&&!['config','init'].includes(args[0])){const config=runner(cwd,['config','--list']);if(/^(?:filter\.|merge\..*\.driver=)/m.test(config))throw Error('Пользовательские Git-фильтры и merge drivers запрещены в изолированных рабочих копиях');}const command=args[0]==='diff'?['diff','--no-ext-diff','--no-textconv',...args.slice(1)]:args;const result=runner(cwd,['-c','core.longpaths=true',...command],{env:{GIT_OPTIONAL_LOCKS:'0'}});return args.includes('-z')?result:result.trim();}
function safe(relative){if(typeof relative!=='string'||!relative||relative.includes('\\')||relative.includes(':')||path.posix.isAbsolute(relative)||path.posix.normalize(relative)!==relative||relative==='..'||relative.startsWith('../')||reserved.has(relative.split('/')[0])||relative.startsWith('files/imported-chat')||relative.startsWith('files/.reviews'))throw Error('Область worktree должна содержать только рабочие файлы');return relative;}
function mapStore(store,info){if(!info)return store;const original=store.resolve.bind(store);store=Object.assign(Object.create(Object.getPrototypeOf(store)),store);store.resolve=function(relative='.'){
 const first=relative.split('/')[0];if(relative!=='.'&&reserved.has(first)||relative.startsWith('files/.reviews/')||relative.startsWith('files/imported-chat/'))return original(relative);
 if(info.paths.some(p=>p==='.'||relative===p||relative.startsWith(p+'/'))){original(relative);const result=path.resolve(info.path,relative);if(result!==info.path&&!result.startsWith(info.path+path.sep))throw Error('Путь вне worktree');let at=result;while(at!==path.dirname(at)){try{if(fs.lstatSync(at).isSymbolicLink())throw Error('Ссылки не поддерживаются');}catch(e){if(e.code!=='ENOENT')throw e;}at=path.dirname(at);}return result;}return original(relative);
 };return store;}
class Workspaces{
 constructor({store,work,jobs,saveJobs,changed,enabled}){Object.assign(this,{store,work,jobs,saveJobs,changed,enabled});}
 state(root){return json(this.store(root).resolve('.orchestrator/workspaces.json'),{version:1,goals:[],proposals:[]});}
 save(root,state){atomic(this.store(root).resolve('.orchestrator/workspaces.json'),state);this.changed(root);}
 goal(root,workId){return this.state(root).goals.find(g=>g.workId===workId);}
 info(root,job){const goal=this.goal(root,job.workId);if(!goal||goal.archivedAt)return null;return {path:job.reviewId?goal.path:job.workspacePath||goal.path,paths:goal.paths};}
 goalStore(root,workId){const g=this.goal(root,workId);return mapStore(this.store(root),g&&!g.archivedAt?{path:g.path,paths:g.paths}:null);}
 snapshotFiles(root,paths){const result=[],s=this.store(root);let bytes=0;const walk=relative=>{if(relative!=='.'&&(reserved.has(relative.split('/')[0])||relative.startsWith('files/imported-chat')||relative.startsWith('files/.reviews')))return;const file=s.resolve(relative);if(!fs.existsSync(file))return;const stat=fs.lstatSync(file);if(stat.isSymbolicLink())throw Error('Worktree не копирует ссылки');if(stat.isDirectory()){for(const n of fs.readdirSync(file)){if(['node_modules','.git','Library','Temp','Logs','__pycache__'].includes(n))continue;walk(relative==='.'?n:relative+'/'+n);}}else{if(result.length>=10000||(bytes+=stat.size)>512*1024*1024)throw Error('Уточните writePaths/readPaths: снимок worktree превышает 512 MiB или 10000 файлов');result.push({path:relative,hash:sha(file)});}};for(const p of paths)walk(p);return [...new Map(result.map(f=>[f.path,f])).values()];}
 prepare(root,job,task){if(require('./task-authority.cjs').documentary(task))return null;if(task.type==='conflict-resolution')return this.prepareResolution(root,job,task);if(!job.workId||job.reviewId||!this.enabled(root)||this.work(root,job.workId).kind!=='code'||job.followUp)return null;const state=this.state(root);let goal=state.goals.find(g=>g.workId===job.workId);const wasArchived=!!goal?.archivedAt;if(wasArchived){state.goals=state.goals.filter(g=>g!==goal);state.proposals=state.proposals.filter(p=>p.workId!==job.workId);goal=null;}const related=this.store(root).list('tasks').filter(t=>t.workId===job.workId&&!t.type.startsWith('review:')&&!require('./task-authority.cjs').documentary(t));const requested=[...new Set(related.flatMap(t=>[...(t.execution.writePaths||[]),...(t.execution.readPaths||[])]))].map(safe);if(!requested.length)throw Error('Укажите область записи и чтения');
  if(!goal){const base=this.store(root).resolve('.history/workspaces/'+job.workId.replaceAll('-','').slice(0,20)),repo=path.join(base,'r'),stage=path.join(base,'s');if(fs.existsSync(repo))throw Error('Существует незарегистрированная рабочая копия. Сохраните её и проверьте восстановление.');fs.mkdirSync(repo,{recursive:true});const files=this.snapshotFiles(root,requested);for(const f of files){const target=path.join(repo,f.path);fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(this.store(root).resolve(f.path),target);}git(repo,['init','-b','staging']);git(repo,['config','core.autocrlf','false']);fs.appendFileSync(path.join(repo,'.git/info/exclude'),'\n**/node_modules/\n**/Library/\n**/Temp/\n**/__pycache__/\n');git(repo,['config','user.name','Project Desk']);git(repo,['config','user.email','project-desk@localhost']);git(repo,['add','--force','--all']);git(repo,['commit','--allow-empty','-m','Task baseline']);git(repo,['worktree','add','-b','goal',stage,'HEAD']);goal={workId:job.workId,repo,path:stage,paths:requested,baseline:files,status:'staging',createdAt:new Date().toISOString()};state.goals.push(goal);this.save(root,state);
  }else if(requested.some(p=>!goal.paths.some(allowed=>allowed==='.'||p===allowed||p.startsWith(allowed+'/'))))throw Error('Новая область вне worktree направления. Расширьте её через workspace_extend до запуска задачи');
  if(job.workspacePath)return this.info(root,job);
  const dir=path.join(path.dirname(goal.repo),'w',job.id.replaceAll('-','').slice(0,20));fs.mkdirSync(path.dirname(dir),{recursive:true});git(goal.repo,['worktree','add','-b','w-'+job.id.replaceAll('-','').slice(0,20),dir,'goal']);job.workspacePath=dir;job.workspaceBase=git(dir,['rev-parse','HEAD']);job.workspaceWritePaths=task.execution.writePaths;this.saveJobs(root);return this.info(root,job);
 }
 extend(root,workId,paths){const state=this.state(root),g=state.goals.find(g=>g.workId===workId);if(!g)throw Error('Worktree не создан');if(this.jobs(root).some(j=>j.workId===workId&&['running','starting','queued','cancelling'].includes(j.status)))throw Error('Сначала дождитесь исполнителей');for(const p of paths.map(safe)){if(g.paths.includes(p))continue;const files=this.snapshotFiles(root,[p]);for(const f of files){const target=path.join(g.path,f.path);if(fs.existsSync(target))continue;fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(this.store(root).resolve(f.path),target);g.baseline.push(f);}g.paths.push(p);}git(g.path,['add','--force','--all']);git(g.path,['commit','--allow-empty','-m','Extend task baseline']);this.save(root,state);return g;}
 finish(root,job){if(job.resolutionId)return this.finishResolution(root,job);if(!job.workspacePath||job.reviewId||job.followUp)return;const state=this.state(root),goal=state.goals.find(g=>g.workId===job.workId);if(!goal)throw Error('Worktree направления отсутствует');const existing=state.proposals.find(p=>p.workerId===job.id&&p.status==='staged');if(existing&&existing.commit===git(job.workspacePath,['rev-parse','HEAD'])&&git(job.workspacePath,['status','--porcelain'])==='')return existing;
 git(job.workspacePath,['add','--all']);const changed=git(job.workspacePath,['diff','--cached','--name-only','-z']).split('\0').filter(Boolean);for(const f of changed){checkedFile(job.workspacePath,f);if(!job.workspaceWritePaths.some(p=>p==='.'||f===p||f.startsWith(p+'/')))throw Error('Исполнитель изменил файл вне writePaths: '+f);}
 git(job.workspacePath,['commit','--allow-empty','-m','Worker result '+job.id]);const commit=git(job.workspacePath,['rev-parse','HEAD']),proposal={workerId:job.id,workId:job.workId,commit,paths:changed,status:'staged',createdAt:new Date().toISOString()};
 try{git(goal.path,['merge','--no-edit',commit]);}catch(error){try{git(goal.path,['merge','--abort']);}catch{}proposal.status='conflict';proposal.error='Конфликт независимых изменений. Рабочие файлы проекта не затронуты.';}
 state.proposals.push(proposal);goal.status=proposal.status==='conflict'?'conflict':'review';this.save(root,state);if(proposal.status==='conflict')throw Error(proposal.error);return proposal;
 }
 diff(root,workId){const g=this.goal(root,workId);if(!g||g.archivedAt)throw Error('Рабочая копия перенесена в резервную копию или отсутствует');return {workId,status:g.status,text:git(g.path,['diff','--stat','staging..goal']),patch:git(g.path,['diff','--binary','staging..goal']).slice(0,100000)};}
 transferPreview(root,workId){
  const g=this.goal(root,workId);
  if(!g||g.archivedAt)throw Error('Нет активной рабочей копии');
  const commit=git(g.path,['rev-parse','HEAD']);
  const names=git(g.path,['diff','--name-only','-z',(g.integratedCommit||'staging')+'..goal']).split('\0').filter(Boolean);
  const files=names.map(relative=>{
   safe(relative);
   if(!g.paths.some(p=>p==='.'||relative===p||relative.startsWith(p+'/')))throw Error('Изменение вне принятой области');
   const baseline=g.baseline.find(f=>f.path===relative)?.hash||null;
   const source=sha(checkedFile(g.path,relative)),current=sha(this.store(root).resolve(relative));
   return {path:relative,baseline,source,current,conflict:current!==baseline&&current!==source};
  });
  const token=createHash('sha256').update(JSON.stringify({workId,commit,files})).digest('hex');
  return {workId,commit,token,files};
 }
 selectedTransfer(root,workId,paths,token){
  const preview=this.transferPreview(root,workId);
  if(preview.token!==token)throw Error('Файлы изменились. Обновите просмотр');
  if(!Array.isArray(paths)||!paths.length||new Set(paths).size!==paths.length)throw Error('Выберите неповторяющиеся пути');
  const selected=new Set(paths),files=preview.files.filter(f=>selected.has(f.path));
  if(files.length!==paths.length||files.some(f=>f.conflict||!f.source))throw Error('Выбран конфликтующий, удалённый или неизвестный файл');
  return preview;
 }
 integrate(root,workId,{allowDeletes=false,selection}={}){const state=this.state(root),g=state.goals.find(g=>g.workId===workId);if(!g)return {integrated:true,isolated:false};if(g.archivedAt)return {integrated:true,commit:g.integratedCommit,archived:true};if(g.status==='conflict'||state.proposals.some(p=>p.workId===workId&&p.status==='conflict'))throw Error('Сначала разрешите конфликт worktree');const head=git(g.path,['rev-parse','HEAD']);if(g.integratedCommit===head)return {integrated:true,commit:head};
 const preview=selection?this.selectedTransfer(root,workId,selection.paths,selection.token):null;
 const names=preview?selection.paths:git(g.path,['diff','--name-only','-z',(g.integratedCommit||'staging')+'..goal']).split('\0').filter(Boolean),changes=names.map(relative=>{safe(relative);if(!g.paths.some(p=>p==='.'||relative===p||relative.startsWith(p+'/')))throw Error('Изменение вне принятой области');const target=this.store(root).resolve(relative),before=g.baseline.find(f=>f.path===relative)?.hash||null,after=sha(checkedFile(g.path,relative));const current=sha(target);if(current!==before&&!(selection&&current===after))throw Error('Рабочий файл изменён после создания worktree: '+relative);return {relative,target,after,before,current};});if(!allowDeletes&&changes.some(c=>!c.after))return {requiresDeletionApproval:true,workId,commit:head,paths:changes.filter(c=>!c.after).map(c=>c.relative)};
 const written=[];
  try{
   for(const c of changes){
    if(sha(c.target)!==c.current||sha(checkedFile(g.path,c.relative))!==c.after)throw Error('Файл изменился во время переноса: '+c.relative);
    if(c.current!==c.after){
     const bytes=c.current?fs.readFileSync(c.target):null;
     fs.mkdirSync(path.dirname(c.target),{recursive:true});
     if(c.after)fs.copyFileSync(path.join(g.path,c.relative),c.target,c.current?0:fs.constants.COPYFILE_EXCL);
     else fs.unlinkSync(c.target);
     written.push({...c,bytes});
    }
    g.baseline=g.baseline.filter(f=>f.path!==c.relative);if(c.after)g.baseline.push({path:c.relative,hash:c.after});
   }
   const excluded=new Set(g.excludedTransfers||[]);
   for(const name of names)excluded.delete(name);
   if(preview){
    const retained=preview.files.filter(f=>!names.includes(f.path)).map(f=>f.path);
    for(const name of retained)excluded.add(name);
    g.lastTransfer={token:preview.token,commit:head,paths:[...names],retained};
   }
   g.excludedTransfers=[...excluded];g.integratedCommit=head;g.status='integrated';g.integratedAt=new Date().toISOString();this.save(root,state);
  }catch(error){
   for(const c of written.reverse()){if(sha(c.target)!==c.after)continue;if(c.bytes!==null)fs.writeFileSync(c.target,c.bytes);else fs.unlinkSync(c.target);}
   throw error;
  }
  return {integrated:true,commit:head,files:changes.length};
 }
 assertIntegrated(root,workId){const g=this.goal(root,workId);if(g&&!g.archivedAt&&g.integratedCommit!==git(g.path,['rev-parse','HEAD']))throw Error('Сначала примите изменения worktree в рабочие файлы проекта');}
 codebaseChanges(root,workId){const g=this.goal(root,workId);if(!g||g.archivedAt)throw Error('Нужна принятая изолированная рабочая копия');this.assertIntegrated(root,workId);const names=git(g.path,['diff','--name-only','-z','staging..goal']).split('\0').filter(p=>p.startsWith('files/codebase/')&&!g.excludedTransfers?.includes(p));return names.map(relative=>{const accepted=sha(checkedFile(g.path,relative)),current=sha(this.store(root).resolve(relative));if(accepted!==current)throw Error('Файл изменился после приёмки: '+relative);return {path:relative.slice('files/codebase/'.length),sha256:accepted};});}
}
require('./workspace-resolution.cjs')(Workspaces,{git,checkedFile});
module.exports={Workspaces,mapStore,git,checkedFile};
