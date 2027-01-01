const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const {Store,atomic,json}=require('./store.cjs'),{pathsOverlap}=require('./task-plan.cjs');
const reserved=new Set(['project.json','tasks','notes','knowledge','instructions','skills','chats','checkpoints','.requests','.history','.orchestrator','.reviews','.builds','.tools','.git','node_modules','Library','Temp','Logs','dist','.work']);
const sha=p=>fs.existsSync(p)?createHash('sha256').update(fs.readFileSync(p)).digest('hex'):null;
function checkedFile(base,relative){const target=path.resolve(base,relative);if(target!==base&&!target.startsWith(base+path.sep))throw Error('Путь вне worktree');let at=target;while(at!==path.dirname(base)){try{if(fs.lstatSync(at).isSymbolicLink())throw Error('Ссылки в worktree запрещены');}catch(e){if(e.code!=='ENOENT')throw e;}if(at===base)break;at=path.dirname(at);}return target;}
// NTFS can give two one-byte files identical timestamps. A fresh index
// compares their contents and never refreshes or rewrites the worker index.
function trackedChanges(cwd,base){
 const tmp=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'pd-index-'));
 const index=path.join(tmp,'index');
 try{
  git(cwd,['read-tree',base],index);
  return git(cwd,['diff','--no-renames','--name-only','-z',base],index).split('\0').filter(Boolean);
 }finally{
  for(const name of [index,index+'.lock'])fs.rmSync(name,{force:true});
  fs.rmdirSync(tmp);
 }
}
function git(cwd,args,indexFile){const runner=require('./codebase-git.cjs').git;if(fs.existsSync(path.join(cwd,'.git'))&&!['config','init'].includes(args[0])){const config=runner(cwd,['config','--list']);if(/^(?:filter\.|merge\..*\.driver=)/m.test(config))throw Error('Пользовательские Git-фильтры и merge drivers запрещены в изолированных рабочих копиях');}const command=args[0]==='diff'?['diff','--no-ext-diff','--no-textconv',...args.slice(1)]:args;const result=runner(cwd,['-c','core.longpaths=true',...command],{env:{GIT_OPTIONAL_LOCKS:'0',GIT_NO_REPLACE_OBJECTS:'1',...(indexFile?{GIT_INDEX_FILE:indexFile}:{})}});return args.includes('-z')?result:result.trim();}
function safe(relative){if(typeof relative!=='string'||!relative||relative.includes('\\')||relative.includes(':')||path.posix.isAbsolute(relative)||path.posix.normalize(relative)!==relative||relative==='..'||relative.startsWith('../')||[...reserved].some(name=>name.toLowerCase()===relative.split("/")[0].toLowerCase())||relative.toLowerCase().startsWith('files/imported-chat')||relative.toLowerCase().startsWith('files/.reviews'))throw Error('Область worktree должна содержать только рабочие файлы');return relative;}
function pending(t){return !['done','cancelled','superseded'].includes(t.status)&&!t.type?.startsWith('review:')&&t.type!=='conflict-resolution'&&!require('./task-authority.cjs').documentary(t);}
const inputPrefix='files/desk-inputs/';
function scopePaths(store,t){
 require('./role-tools.cjs').assignment(t);
 const paths=[];
 for(const field of ['writePaths','readPaths'])for(const p of t.execution[field]||[]){
  try{safe(p);}catch(e){throw Error(t.id+' '+field+' ['+p+'] '+e.message+(field==='readPaths'&&p.startsWith('notes/')?'. Используйте workspace_prepare_input и замените путь чтения по diff.':''));}
  if(p.toLowerCase().startsWith(inputPrefix)){
   if(field!=='readPaths'||!/^files\/desk-inputs\/[a-f0-9]{64}\.txt$/.test(p)||t.execution.writePaths.some(w=>pathsOverlap(w,p)))throw Error(field+' ['+p+'] нужен отдельный путь только для чтения');
   if(sha(store.resolve(p))!==path.posix.basename(p,'.txt'))throw Error('readPaths ['+p+'] SHA-256 копии не совпадает');
  }
  paths.push(p);
 }
 return paths;
}
function prepareInput(s,{taskId,source,sha256,mode}){
 const t=s.task(taskId);
 if(!t.workId||!pending(t)||!['preview','apply'].includes(mode)||!t.execution.readPaths.includes(source)||!/^notes\/.+\.(md|txt)$/i.test(source)||path.posix.normalize(source)!==source||/[\\:\x00-\x1f]/.test(source))throw Error('Нужен существующий readPaths notes/ задачи');
 const file=s.resolve(source),stat=fs.statSync(file);
 if(!stat.isFile()||stat.size>1024*1024)throw Error('Нужна текстовая заметка до 1 MiB');
 const bytes=fs.readFileSync(file),hash=createHash('sha256').update(bytes).digest('hex'),dest=inputPrefix+hash+'.txt';
 if(t.execution.writePaths.some(w=>pathsOverlap(w,dest)))throw Error('Копия пересекается с writePaths');
 const diff={taskId,source,sha256:hash,readPaths:{remove:source,add:dest},writePathsChanged:false};
 if(mode==='preview')return diff;
 if(sha256!==hash)throw Error('SHA-256 заметки изменился');
 const target=s.resolve(dest);
 fs.mkdirSync(path.dirname(target),{recursive:true});
 try{fs.writeFileSync(target,bytes,{flag:'wx'});}catch(e){if(e.code!=='EEXIST')throw e;}
 if(sha(s.resolve(dest))!==hash)throw Error('SHA-256 копии не совпадает');
 const record=s.resolve('.history/input-transfers/'+hash+'-'+t.id+'-'+createHash('sha256').update(source).digest('hex').slice(0,16)+'.json');
 if(!fs.existsSync(record))atomic(record,diff);
 return diff;
}
function mapStore(store,info){if(!info)return store;const original=store.resolve.bind(store);store=Object.assign(Object.create(Object.getPrototypeOf(store)),store);const mapped=relative=>{
 const first=relative.split('/')[0];
 return !(relative!=='.'&&reserved.has(first)||relative.startsWith('files/.reviews/')||relative.startsWith('files/imported-chat/'))&&
  info.paths.some(p=>p==='.'||relative===p||relative.startsWith(p+'/'));
 };
 // Lexical identity for dropping a denied cursor only. Never use to open a file.
 store.snapshotKey=relative=>path.resolve(mapped(relative)?info.path:store.root,relative);
 store.resolve=function(relative='.'){

 if(mapped(relative)){original(relative);const result=path.resolve(info.path,relative);if(result!==info.path&&!result.startsWith(info.path+path.sep))throw Error('Путь вне worktree');let at=result;while(at!==path.dirname(at)){try{if(fs.lstatSync(at).isSymbolicLink())throw Error('Ссылки не поддерживаются');}catch(e){if(e.code!=='ENOENT')throw e;}at=path.dirname(at);}return result;}return original(relative);
 };return store;}
function canRefresh(goal,state,job,paths){
 if(!job.workspacePath||job.reviewId||job.resolutionId||job.followUp||job.replaces||job.cancellation||
    !['review','staging'].includes(goal.status)||!paths.length||paths.includes('.'))return false;
 const prior=state.proposals.filter(p=>p.workerId===job.id);
 if(!prior.length||prior.some(p=>p.status!=='staged')||prior.at(-1).commit!==git(job.workspacePath,['rev-parse','HEAD']))return false;
 if([goal.path,job.workspacePath].some(dir=>git(dir,['status','--porcelain','--untracked-files=all'])))return false;
 const tip=git(goal.path,['rev-parse','HEAD']);
 const names=git(job.workspacePath,['diff','--no-renames','--name-only','-z','HEAD',tip]).split('\0').filter(Boolean);
 return !names.some(f=>paths.some(p=>pathsOverlap(f,p)));
}
class Workspaces{
 constructor({store,work,jobs,saveJobs,changed,enabled,recoveryGuard}){Object.assign(this,{store,work,jobs,saveJobs,changed,enabled,recoveryGuard});}
 state(root){return json(this.store(root).resolve('.orchestrator/workspaces.json'),{version:1,goals:[],proposals:[]});}
 save(root,state){atomic(this.store(root).resolve('.orchestrator/workspaces.json'),state);this.changed(root);}
 goal(root,workId){return this.state(root).goals.find(g=>g.workId===workId);}
 info(root,job){const goal=this.goal(root,job.workId);if(!goal||goal.archivedAt)return null;return {path:job.reviewId?goal.path:job.workspacePath||goal.path,paths:goal.paths};}
 goalStore(root,workId){const g=this.goal(root,workId);if(g&&!g.archivedAt)this.assertPublicationReady(g);return mapStore(this.store(root),g&&!g.archivedAt?{path:g.path,paths:g.paths}:null);}
 snapshotFiles(root,paths){const result=[],s=this.store(root);let bytes=0;const walk=relative=>{if(relative!=='.'&&(reserved.has(relative.split('/')[0])||relative.startsWith('files/imported-chat')||relative.startsWith('files/.reviews')))return;const file=s.resolve(relative);if(!fs.existsSync(file))return;const stat=fs.lstatSync(file);if(stat.isSymbolicLink())throw Error('Worktree не копирует ссылки');if(stat.isDirectory()){for(const n of fs.readdirSync(file)){if(['node_modules','.git','Library','Temp','Logs','__pycache__'].includes(n))continue;walk(relative==='.'?n:relative+'/'+n);}}else{if(result.length>=10000||(bytes+=stat.size)>512*1024*1024)throw Error('Уточните writePaths/readPaths: снимок worktree превышает 512 MiB или 10000 файлов');result.push({path:relative,hash:sha(file)});}};for(const p of paths)walk(p);return [...new Map(result.map(f=>[f.path,f])).values()];}
 preflight(root,work,tasks){
  if(work.kind!=='code'||!this.enabled(root))return;
  const s=this.store(root);
  for(const t of tasks||s.list('tasks'))if(t.workId===work.id&&pending(t))scopePaths(s,t);
 }
 prepare(root,job,task){if(require('./task-authority.cjs').documentary(task))return null;if(task.type==='conflict-resolution')return this.prepareResolution(root,job,task);if(!job.workId||job.reviewId||!this.enabled(root)||this.work(root,job.workId).kind!=='code'||job.followUp)return null;if(job.taskId!==task.id||job.workId!==task.workId)throw Error('Несовпадение назначения worktree');const state=this.state(root);let goal=state.goals.find(g=>g.workId===job.workId);const wasArchived=!!goal?.archivedAt;if(wasArchived){state.goals=state.goals.filter(g=>g!==goal);state.proposals=state.proposals.filter(p=>p.workId!==job.workId);goal=null;}const related=goal?[task]:this.store(root).list('tasks').filter(t=>t.workId===job.workId&&pending(t));const inputs=this.store(root);
  // A later pending assignment cannot block the current one. It gets its own preflight.
  const requested=[...new Set([...scopePaths(inputs,task),...related.filter(t=>t.id!==task.id).flatMap(t=>{
   try{return scopePaths(inputs,t);}catch{return [];}
  })])].map(safe);if(!requested.length)throw Error('Укажите область записи и чтения');
  if(!goal){const base=this.store(root).resolve('.history/workspaces/'+job.workId.replaceAll('-','').slice(0,20)),repo=path.join(base,'r'),stage=path.join(base,'s');if(fs.existsSync(repo))throw Error('Существует незарегистрированная рабочая копия. Сохраните её и проверьте восстановление.');fs.mkdirSync(repo,{recursive:true});const files=this.snapshotFiles(root,requested);for(const f of files){const target=path.join(repo,f.path);fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(this.store(root).resolve(f.path),target);}git(repo,['init','-b','staging']);git(repo,['config','core.autocrlf','false']);fs.appendFileSync(path.join(repo,'.git/info/exclude'),'\n**/node_modules/\n**/Library/\n**/Temp/\n**/__pycache__/\n');git(repo,['config','user.name','Project Desk']);git(repo,['config','user.email','project-desk@localhost']);git(repo,['add','--force','--all']);git(repo,['commit','--allow-empty','-m','Task baseline']);git(repo,['worktree','add','-b','goal',stage,'HEAD']);goal={workId:job.workId,repo,path:stage,paths:requested,baseline:files,status:'staging',createdAt:new Date().toISOString()};state.goals.push(goal);this.save(root,state);
  }else if(requested.some(p=>!goal.paths.some(allowed=>allowed==='.'||p===allowed||p.startsWith(allowed+'/'))))throw Error('Новая область вне worktree направления. Расширьте её через workspace_extend до запуска задачи');
  for(const p of requested.filter(x=>x.startsWith(inputPrefix))){
   const expected=path.posix.basename(p,'.txt');
   if(sha(checkedFile(goal.path,p))!==expected)throw Error('readPaths ['+p+'] SHA-256 worktree не совпадает');
   if(job.workspacePath&&sha(checkedFile(job.workspacePath,p))!==expected){
    this.assertPublicationReady(goal);
    if(!fs.existsSync(checkedFile(job.workspacePath,p))&&canRefresh(goal,state,job,task.execution.writePaths))
     throw Object.assign(Error('В старой копии нет нового входа. Прежняя поставка сохранена.'),{code:'PD_REFRESH_STAGED_INPUT'});
    throw Error('readPaths ['+p+'] SHA-256 worktree не совпадает');
   }
  }
  if(job.workspacePath){this.currentScope(root,job);return this.info(root,job);}
  const dir=path.join(path.dirname(goal.repo),'w',job.id.replaceAll('-','').slice(0,20));fs.mkdirSync(path.dirname(dir),{recursive:true});git(goal.repo,['worktree','add','-b','w-'+job.id.replaceAll('-','').slice(0,20),dir,'goal']);job.workspacePath=dir;job.workspaceBase=git(dir,['rev-parse','HEAD']);job.workspaceWritePaths=[...task.execution.writePaths];job.projectId=this.store(root).project().id;this.saveJobs(root);this.currentScope(root,job);return this.info(root,job);
 }
 extend(root,workId,paths){const state=this.state(root),g=state.goals.find(g=>g.workId===workId);if(!g)throw Error('Worktree не создан');if(this.jobs(root).some(j=>j.workId===workId&&['running','starting','queued','cancelling'].includes(j.status)))throw Error('Сначала дождитесь исполнителей');for(const p of paths.map(safe)){if(g.paths.includes(p))continue;const files=this.snapshotFiles(root,[p]);for(const f of files){const target=path.join(g.path,f.path);if(fs.existsSync(target))continue;fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(this.store(root).resolve(f.path),target);g.baseline.push(f);}g.paths.push(p);}git(g.path,['add','--force','--all']);git(g.path,['commit','--allow-empty','-m','Extend task baseline']);this.save(root,state);return g;}
 // Read from authoritative records, not the long-lived Orchestrator cache.
 currentScope(root,job,options={}){
  return require('./workspace-scope-sync.cjs').readCurrent(this.store(root),job,options);
 }
 publicationFile(goal){return path.join(path.dirname(goal.repo),'scope-publication.json');}
 assertPublicationReady(goal){
  const receipt=json(this.publicationFile(goal),null);
  if(receipt&&receipt.status!=='complete')throw Error('Незавершённая публикация worktree. Требуется проверка/recovery; файлы сохранены');
 }
 // Recovery is a collection operation, never a dispatch/resume or task transition.
 recoveryState(root,workerId){
  if(typeof workerId!=='string'||!/^[a-f0-9-]{36}$/.test(workerId))throw Error('Некорректный ID worker');
  this.recoveryGuard?.(root,workerId);
  const s=this.store(root),queue=json(s.resolve('.orchestrator/state.json'),{jobs:[]});
  const matches=queue.jobs.filter(j=>j.id===workerId);
  if(matches.length!==1)throw Error('Worker отсутствует или неоднозначен');
  const job=matches[0];
  if(!['done','waiting','failed'].includes(job.status)||job.cancellation||job.reviewId||job.followUp||job.resolutionId)
   throw Error('Recovery доступен только остановленному обычному worker; pause/cancellation/resolution требуют отдельного решения');
  if(queue.jobs.some(j=>j.workId===job.workId&&['queued','starting','running','cancelling'].includes(j.status)))
   throw Error('Сначала дождитесь остановки исполнителей направления');
  const pipeline=json(s.resolve('.orchestrator/pipeline.json'),{works:[],decisions:[]});
  if(pipeline.suspended||pipeline.works.find(w=>w.id===job.workId)?.status!=='active')
   throw Error('Направление приостановлено; recovery не снимает паузу');
  if(pipeline.decisions?.some(d=>d.status==='open'&&(d.workId===job.workId||d.taskId===job.taskId||d.workerId===workerId)))
   throw Error('Сначала разрешите ожидающее решение направления');
  const scope=this.currentScope(root,job),state=this.state(root),goal=state.goals.find(g=>g.workId===job.workId);
  return {s,queue,job,scope,state,goal};
 }
 recoveryPreview(root,workerId){
  const {job,scope,state,goal}=this.recoveryState(root,workerId);
  const sync=require('./workspace-scope-sync.cjs');
  const workerHead=git(job.workspacePath,['rev-parse','HEAD']),stagingHead=git(goal.path,['rev-parse','HEAD']);
  const workerStatus=git(job.workspacePath,['status','--porcelain=v1','-z','--untracked-files=all']);
  const stagingStatus=git(goal.path,['status','--porcelain=v1','-z','--untracked-files=all']);
  // --no-renames reports both sides, including removed paths. Include the index
  // separately so staged-only edits and unmerged entries cannot disappear.
  const names=[...new Set([
   ...trackedChanges(job.workspacePath,job.workspaceBase),
   ...git(job.workspacePath,['diff','--cached','--no-renames','--name-only','-z',job.workspaceBase]).split('\0'),
   ...git(job.workspacePath,['ls-files','--others','--exclude-standard','-z']).split('\0')
  ].filter(Boolean))].sort();
  const changes=names.map(relative=>{
   let error=null,hash=null,blob=null;
   // Keep raw bytes in the token/race check, but compare the index with Git's
   // built-in attribute/EOL conversion. The git wrapper still rejects custom filters.
   try{sync.assertPaths([relative],scope.writePaths);const file=checkedFile(job.workspacePath,relative);hash=sha(file);if(hash!==null)blob=git(job.workspacePath,['hash-object','--path='+relative,'--',file]);}
   catch(e){error=e.message;}
   return {path:relative,sha256:hash,blob,...(error?{error}:{})};
  });
  const blocked=changes.filter(c=>c.error).map(c=>c.error);
  if(goal.status==='conflict'||state.proposals.some(p=>p.workId===job.workId&&p.status==='conflict'))
   blocked.push('Сначала разрешите конфликт штатным процессом; recovery не создаёт повторный proposal');
  if(stagingStatus)blocked.push('Staging содержит несохранённые изменения');
  if(git(job.workspacePath,['ls-files','--unmerged','-z']))blocked.push('Worker содержит неразрешённый конфликт');
  const journal=json(this.publicationFile(goal),null);
  const proposals=state.proposals.filter(p=>p.workerId===workerId);
  let reconciliation=null;
  if(journal&&journal.status!=='complete'){
   if(journal.workerId!==workerId||journal.workId!==job.workId||journal.scopeToken!==scope.token)
    blocked.push('Журнал публикации не соответствует текущему назначению');
   else if(!stagingStatus&&workerHead===journal.workerBefore&&stagingHead===journal.stagingBefore&&
      !proposals.some(p=>p.createdAt>=journal.createdAt))
    reconciliation='not-published';
   else {
    const proposal=proposals.find(p=>p.status==='staged'&&p.commit===workerHead&&p.scopeToken===scope.token&&
      p.createdAt>=journal.createdAt&&sync.digest([...p.paths].sort())===sync.digest([...journal.paths].sort()));
    if(proposal&&!workerStatus&&!stagingStatus){
     try{git(goal.path,['merge-base','--is-ancestor',proposal.commit,'HEAD']);reconciliation='published';}
     catch{blocked.push('Commit proposal не подтверждён в staging');}
    }else blocked.push('Неполная публикация неоднозначна; нужны отдельная сверка и сохранение файлов');
   }
  }
  const snapshot={workerId,taskId:job.taskId,workId:job.workId,scopeToken:scope.token,taskRevision:scope.taskRevision,
   jobStatus:job.status,jobUpdatedAt:job.updatedAt||null,attemptId:job.attemptId||null,explicitResume:!!job.explicitResume,
   oldWritePaths:job.workspaceWritePaths||[],oldScopeToken:job.workspaceScope?.token||null,
   writePaths:scope.writePaths,workerHead,stagingHead,workerStatus,stagingStatus,
   index:sync.digest(git(job.workspacePath,['ls-files','--stage','-z'])),changes,journal,proposals,reconciliation,blocked};
  return {...snapshot,mismatch:sync.digest(snapshot.oldWritePaths)!==sync.digest(scope.writePaths)||snapshot.oldScopeToken!==scope.token,
   token:sync.digest(snapshot),canApply:blocked.length===0};
 }
 recoveryApply(root,workerId,token){
  if(typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token))throw Error('Нужен token актуального dry-run');
  const preview=this.recoveryPreview(root,workerId);
  const {job,goal}=this.recoveryState(root,workerId);
  const file=path.join(path.dirname(goal.repo),'recovery-'+workerId+'.json');
  const receipt=json(file,null);
  if(receipt?.token===token&&receipt.afterToken===preview.token&&preview.canApply)
   return {...receipt.result,repeated:true};
  if(preview.token!==token)throw Error('Recovery snapshot изменился; повторите dry-run');
  if(!preview.canApply)throw Error(preview.blocked.join('; '));
  const proposal=this.finish(root,job,{expectedToken:preview.scopeToken,recoveryToken:token});
  const after=this.recoveryPreview(root,workerId);
  const result={workerId,taskId:job.taskId,workId:job.workId,proposal,taskStatus:this.store(root).task(job.taskId).status,
   workerStatus:job.status,resumed:false,integrated:false};
  atomic(file,{version:1,token,afterToken:after.token,result,createdAt:new Date().toISOString()});
  return result;
 }
 finish(root,job,{expectedToken,recoveryToken}={}){
  if(!job.workspacePath||job.reviewId||job.followUp)return;
  const s=this.store(root),scopeSync=require('./workspace-scope-sync.cjs');
  let publication,receipt,result,recoveryPreview;
  try{
   result=s.transaction(()=>{
    const state=this.state(root),goal=state.goals.find(g=>g.workId===job.workId);
    if(!goal)throw Error('Worktree направления отсутствует');
    if(recoveryToken!==undefined){
     const preview=this.recoveryPreview(root,job.id);recoveryPreview=preview;
     if(preview.token!==recoveryToken||!preview.canApply)throw Error('Recovery snapshot изменился или заблокирован; повторите dry-run');
     if(preview.reconciliation){
      // Keep the journal and the evidence; never erase a failed publication.
      atomic(this.publicationFile(goal),{...preview.journal,status:'complete',
       reconciledAt:new Date().toISOString(),reconciliation:preview.reconciliation,recoveryToken});
     }
    }
    this.assertPublicationReady(goal);
    const snapshot=this.currentScope(root,job,{expectedToken});
    // Synchronize the registered snapshot in the same transaction as the result.
    const queue=json(s.resolve('.orchestrator/state.json'),{jobs:[]}),registered=queue.jobs.find(j=>j.id===job.id);
    scopeSync.assign(registered,snapshot);atomic(s.resolve('.orchestrator/state.json'),queue);
    git(job.workspacePath,['add','--all']);
    // Include previous worker commits: retries must not hide a forbidden delta.
    const changed=git(job.workspacePath,['diff','--cached','--no-renames','--name-only','-z',job.workspaceBase]).split('\0').filter(Boolean);
    scopeSync.assertPaths(changed,snapshot.writePaths);
    if(recoveryPreview){
     if(scopeSync.digest([...changed].sort())!==scopeSync.digest(recoveryPreview.changes.map(c=>c.path)))
      throw Error('Набор изменений изменился после dry-run');
     const entries=git(job.workspacePath,['ls-files','--stage','-z']).split('\0').filter(Boolean);
     const index=new Map(entries.map(line=>{const tab=line.indexOf('\t');return [line.slice(tab+1),line.slice(0,tab).split(' ')];}));
     for(const change of recoveryPreview.changes){
      const entry=index.get(change.path);
      if(change.blob===null?!!entry:!entry||!['100644','100755'].includes(entry[0])||entry[1]!==change.blob||entry[2]!=='0')
       throw Error('Содержимое index изменилось после dry-run: '+change.path);
      if(sha(checkedFile(job.workspacePath,change.path))!==change.sha256)
       throw Error('Рабочий файл изменился после dry-run: '+change.path);
     }
     this.recoveryState(root,job.id);
    }
    for(const file of changed)checkedFile(job.workspacePath,file);
    this.currentScope(root,job,{expectedToken:snapshot.token});
    const existing=[...state.proposals].reverse().find(p=>p.workerId===job.id&&p.status==='staged');
    if(existing&&existing.commit===git(job.workspacePath,['rev-parse','HEAD'])&&git(job.workspacePath,['status','--porcelain'])===''){
     scopeSync.assertPaths(existing.paths,snapshot.writePaths);
     git(goal.path,['merge-base','--is-ancestor',existing.commit,'HEAD']);return existing;
    }
    if(git(goal.path,['status','--porcelain']))throw Error('Staging содержит несохранённые изменения');
    // Reject correctable resolution input before opening a publication journal.
    // Once the journal exists, every failure remains fail-closed.
    if(job.resolutionId)this.preflightResolution(root,{...job,workspaceWritePaths:[...snapshot.writePaths]});
    this.currentScope(root,job,{expectedToken:snapshot.token});
    publication=this.publicationFile(goal);
    receipt={version:1,status:'pending',workerId:job.id,workId:job.workId,scopeToken:snapshot.token,
     stagingBefore:git(goal.path,['rev-parse','HEAD']),workerBefore:git(job.workspacePath,['rev-parse','HEAD']),
     paths:changed,createdAt:new Date().toISOString()};
    // A non-transactional journal remains blocking across SQL rollback, crashes,
    // or a failed JSON projection after COMMIT. Never infer success from Git HEAD.
    atomic(publication,receipt);
    if(job.resolutionId){
     const current={...job,workspaceWritePaths:[...snapshot.writePaths]};
     const resolved=this.finishResolution(root,current);
     this.currentScope(root,job,{expectedToken:snapshot.token});
     return resolved;
    }
    git(job.workspacePath,['commit','--allow-empty','-m','Worker result '+job.id]);
    const commit=git(job.workspacePath,['rev-parse','HEAD']);
    const {plan:unusedPlan,token:publicationToken,...publishedScope}=snapshot;
    const proposal={workerId:job.id,workId:job.workId,commit,paths:changed,scopeToken:publicationToken,publishedScope,
     taskRevision:snapshot.taskRevision,status:'staged',createdAt:new Date().toISOString()};
    this.currentScope(root,job,{expectedToken:snapshot.token});
    try{git(goal.path,['merge','--no-edit',commit]);}
    catch(error){
     try{git(goal.path,['merge','--abort']);}catch{}
     proposal.status='conflict';proposal.error='Конфликт независимых изменений. Рабочие файлы проекта не затронуты.';
    }
    this.currentScope(root,job,{expectedToken:snapshot.token});
    state.proposals.push(proposal);goal.status=proposal.status==='conflict'?'conflict':'review';this.save(root,state);
    return proposal;
   });
   if(publication)atomic(publication,{...receipt,status:'complete',commit:result?.commit||null});
  }catch(error){
   if(publication)try{atomic(publication,{...receipt,status:'failed',error:error.message});}catch{}
   throw error;
  }
  if(result?.status==='conflict')throw Error(result.error);
  if(!recoveryToken&&result?.status==='staged'&&require('./role-tools.cjs').assignment(s.task(job.taskId)).includes('workspace_diff')){
   const summary=git(this.goal(root,job.workId).path,['diff','--stat','staging..goal']);
   s.comment(job.taskId,'Супервизор · workspace_diff · '+result.commit+'\nИзменения исполнителя проверены по writePaths ('+result.paths.length+'). Статистика направления до ревью\n'+(summary.length>3200?summary.slice(0,3200)+'\n[сокращено, см. workspace_diff]':summary||'Без изменений'),'agent');
  }
  return result;
 }
 pinReview(root,workId,scope){
  const g=this.goal(root,workId);
  if(!g||g.archivedAt)return null;
  return require('./review-changes.cjs').pin(git,g.path,scope);
 }
 reviewChanges(root,workId,scope,ref,args={}){
  const g=this.goal(root,workId);
  if(!g||g.archivedAt)return null;
  const api=require('./review-changes.cjs');
  if(args.changePath!==undefined)return api.read(git,g.path,scope,ref,args);
  if(ref&&ref.scope!==require('./runner-receipts.cjs').hash(scope))throw Error('Изменилась область чтения');
  return api.changes(git,g.path,scope,ref,args.offset??0);
 }
 diff(root,workId){const g=this.goal(root,workId);if(!g||g.archivedAt)throw Error('Рабочая копия перенесена в резервную копию или отсутствует');// Preview only. Never materialize a Git binary patch for an attachment.
  const text=git(g.path,['diff','--stat','staging..goal']);
  let patch;
  try{patch=git(g.path,['diff','--no-color','staging..goal']);}
  catch(error){
   if(error.code!=='ENOBUFS')throw error;
   return {workId,status:g.status,text,patch:'Объём изменений превышает лимит предпросмотра. Показана только статистика.\n'+text,truncated:true};
  }
  const truncated=patch.length>100000;
  return {workId,status:g.status,text,patch:truncated?patch.slice(0,99940)+'\n… Предпросмотр сокращён.':patch,truncated};}
 transferPreview(root,workId){
  const g=this.goal(root,workId);
  if(!g||g.archivedAt)throw Error('Нет активной рабочей копии');this.assertPublicationReady(g);
  const commit=git(g.path,['rev-parse','HEAD']);
  const names=git(g.path,['diff','--name-only','-z',(g.integratedCommit||'staging')+'..goal']).split('\0').filter(Boolean);
  const files=names.map(relative=>{
   safe(relative);
   if(!g.paths.some(p=>p==='.'||relative===p||relative.startsWith(p+'/')))return {path:relative,outsideWorkspace:true};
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
 integrate(root,workId,{allowDeletes=false,selection}={}){const state=this.state(root),g=state.goals.find(g=>g.workId===workId);if(!g)return {integrated:true,isolated:false};if(g.archivedAt)return {integrated:true,commit:g.integratedCommit,archived:true};this.assertPublicationReady(g);if(g.status==='conflict'||state.proposals.some(p=>p.workId===workId&&p.status==='conflict'))throw Error('Сначала разрешите конфликт worktree');const head=git(g.path,['rev-parse','HEAD']);if(g.integratedCommit===head)return {integrated:true,commit:head};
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
 assertIntegrated(root,workId){const g=this.goal(root,workId);if(g&&!g.archivedAt)this.assertPublicationReady(g);if(g&&!g.archivedAt&&g.integratedCommit!==git(g.path,['rev-parse','HEAD']))throw Error('Сначала примите изменения worktree в рабочие файлы проекта');}
 codebaseChanges(root,workId){const g=this.goal(root,workId);if(!g||g.archivedAt)throw Error('Нужна принятая изолированная рабочая копия');this.assertIntegrated(root,workId);const names=git(g.path,['diff','--name-only','-z','staging..goal']).split('\0').filter(p=>p.startsWith('files/codebase/')&&!g.excludedTransfers?.includes(p));return names.map(relative=>{const accepted=sha(checkedFile(g.path,relative)),current=sha(this.store(root).resolve(relative));if(accepted!==current)throw Error('Файл изменился после приёмки: '+relative);return {path:relative.slice('files/codebase/'.length),sha256:accepted};});}
}
require('./workspace-resolution.cjs')(Workspaces,{git,checkedFile});
module.exports={prepareInput,Workspaces,mapStore,git,checkedFile};
