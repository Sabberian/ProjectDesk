const fs=require('node:fs'),path=require('node:path'),{randomUUID,createHash}=require('node:crypto');
const {atomic,json}=require('./store.cjs'),{safePath,digest,walk,isWithin}=require('./backups.cjs');
const source=require('./codebase-git.cjs'),{withRepositoryLock}=require('./repository-lock.cjs');
const stamp=()=>new Date().toISOString();
function manifest(folder){
 const entries=walk(folder,{maxBytes:source.limits.bytes,maxFiles:source.limits.files}).files;
 return entries.map(f=>{source.filePath(f.path);if(f.size>source.limits.fileBytes)throw Error('Файл превышает 64 МиБ');const file=safePath(folder,f.path);if(path.basename(f.path)==='.gitattributes'&&/\bfilter\s*=/.test(fs.readFileSync(file,'utf8')))throw Error('Git-фильтры пока не поддерживаются');return {path:f.path,size:f.size,sha256:digest(file)};}).sort((a,b)=>a.path.localeCompare(b.path));
}
const signature=files=>createHash('sha256').update(JSON.stringify(files.map(f=>[f.path,f.sha256]).sort((a,b)=>a[0].localeCompare(b[0])))).digest('hex');
class Codebases{
 constructor({store,changed=()=>{}}){Object.assign(this,{store,changed});this.pending=new Set();}
 file(root){return this.store(root).resolve('.orchestrator/codebase.json');}
 readRaw(root){const file=this.file(root);if(fs.existsSync(file)&&fs.statSync(file).size>8*1024**2)throw Error('Слишком большой реестр кодовой базы');return json(file);}
 read(root){this.recover(root);return this.readRaw(root);}
 save(root,value){atomic(this.file(root),value);this.changed(root);}
 journal(root){return this.store(root).resolve('.orchestrator/codebase-transition.json');}
 blocked(root){if(this.pending.has(root))return true;const file=this.journal(root);if(!fs.existsSync(file))return false;if(fs.statSync(file).size>8*1024**2)return true;const change=json(file);return !change?.next?.projectRoot||change.next.projectRoot===root;}
 recover(root){const journal=this.journal(root);if(!fs.existsSync(journal))return;if(fs.statSync(journal).size>8*1024**2)throw Error('Повреждён журнал кодовой базы');const change=json(journal),s=this.store(root);
  if(change?.next?.projectRoot&&change.next.projectRoot!==root)return;
  if(!change||change.next?.projectRoot!==root||!/^\.history\/codebases\/[a-f0-9-]{36}$/.test(change.stage)||!/^\.history\/codebases\/previous-[a-f0-9-]{36}$/.test(change.previous)||!['attach','sync'].includes(change.kind))throw Error('Повреждён журнал кодовой базы');
  if(json(this.file(root))?.transitionId===change.id){fs.unlinkSync(journal);return;}
  const stage=s.resolve(change.stage),previous=s.resolve(change.previous),destination=s.resolve('files/codebase');const check=(folder,expected)=>{if(signature(manifest(folder))!==expected)throw Error('Прерванный переход кодовой базы требует проверки: файлы изменены, все версии сохранены');};
  if(change.kind==='attach'){if(!fs.existsSync(destination)&&fs.existsSync(stage)){check(stage,change.after);fs.mkdirSync(path.dirname(destination),{recursive:true});fs.renameSync(stage,destination);}if(fs.existsSync(destination)&&!fs.existsSync(stage)){check(destination,change.after);this.save(root,change.next);}else throw Error('Неоднозначное состояние подключения; все версии сохранены');}
  else if(fs.existsSync(previous)){check(previous,change.before);if(fs.existsSync(destination)){check(destination,change.after);if(fs.existsSync(stage))throw Error('Неоднозначное состояние синхронизации; все версии сохранены');fs.renameSync(destination,stage);}fs.renameSync(previous,destination);}
  else if(fs.existsSync(destination)&&fs.existsSync(stage))check(destination,change.before);else throw Error('Не удалось восстановить прерванную синхронизацию; все версии сохранены');
  fs.unlinkSync(journal);
 }
 publish(root,next,stage,kind,before=null){const s=this.store(root),id=randomUUID(),previousRelative='.history/codebases/previous-'+id,destination=s.resolve('files/codebase'),previous=s.resolve(previousRelative);next.transitionId=id;const change={id,kind,stage:path.relative(root,stage).replaceAll('\\','/'),previous:previousRelative,before,after:signature(manifest(stage)),next};atomic(this.journal(root),change);
  try{fs.mkdirSync(path.dirname(destination),{recursive:true});if(kind==='sync')fs.renameSync(destination,previous);fs.renameSync(stage,destination);this.save(root,next);fs.unlinkSync(this.journal(root));}catch(e){try{this.recover(root);}catch(recovery){e.message+='; '+recovery.message;}throw e;}
 }
 async exclusive(root,fn){if(this.pending.has(root))throw Error('Операция кодовой базы уже выполняется');this.pending.add(root);try{return await fn();}finally{this.pending.delete(root);}}
 state(root,{inspect=false}={}){const data=this.read(root);if(!data)return null;const result={id:data.repo.id,root:data.repo.root,base:data.repo.head,mirror:'files/codebase',detached:data.projectRoot!==root,busy:this.pending.has(root),proposals:(data.proposals||[]).slice(-20).map(p=>({id:p.id,workId:p.workId,commit:p.commit,status:p.status,transfer:p.transfer,files:p.changes.length,createdAt:p.createdAt}))};if(inspect)try{if(data.releasePlan?.revision===data.repo.head){const steps=data.releasePlan.steps;result.releasePlan={total:steps.length,affected:steps.filter(s=>s.affected).length,steps:steps.slice(0,20)};}result.release=require('./release-base.cjs').assess(this.store(root),data);const current=source.identify(data.repo.root);result.head=current.head;result.stale=current.head!==data.repo.head;result.detached||=current.id!==data.repo.id;}catch(e){result.error=e.message;}return result;}
 context(root){const state=this.state(root,{inspect:true});if(!state)return null;const documents=[];let remaining=6000;for(const relative of ['AGENTS.md','README.md']){const file=this.store(root).resolve('files/codebase/'+relative);if(!fs.existsSync(file))continue;if(fs.statSync(file).size>256*1024){documents.push({path:'files/codebase/'+relative,status:'too_large'});continue;}const bytes=fs.readFileSync(file),text=bytes.toString('utf8'),excerpt=text.slice(0,Math.min(3000,remaining));remaining-=excerpt.length;documents.push({path:'files/codebase/'+relative,sha256:createHash('sha256').update(bytes).digest('hex'),text:excerpt,truncated:excerpt.length<text.length});}return {...state,documents,hint:'Edit only the assigned isolated project files. This is a local mirror, not permission to write the external repository. Read complete applicable AGENTS.md instructions before edits. Refresh context before each task; stale or unavailable source must be reconciled before integration.'};}
 async attach(root,repository){return this.exclusive(root,async()=>{
  if(this.read(root))throw Error('Кодовая база уже подключена');const s=this.store(root),repo=source.identify(repository);
  if(isWithin(repo.root,root)||isWithin(root,repo.root))throw Error('Общая кодовая база должна находиться отдельно от папки проекта');
  const destination=s.resolve('files/codebase');if(fs.existsSync(destination))throw Error('Папка files/codebase уже существует; её файлы сохранены');
  const stage=s.resolve('.history/codebases/'+randomUUID());
  return withRepositoryLock(repo.commonDir,async assertHeld=>{source.clean(repo);const files=await source.materialize(repo,source.tree(repo),stage);assertHeld();if(source.identify(repo.root).head!==repo.head)throw Error('Версия репозитория изменилась во время подключения');
   this.publish(root,{version:1,projectRoot:root,repo,files,proposals:[],createdAt:stamp()},stage,'attach');return this.state(root);
  });
 });}
 checked(root){const data=this.read(root);if(!data||data.projectRoot!==root)throw Error('Восстановленная копия не имеет права интегрировать изменения в общий репозиторий');const repo=source.identify(data.repo.root);if(repo.id!==data.repo.id)throw Error('Общий репозиторий был заменён');return {data,repo,folder:this.store(root).resolve('files/codebase')};}
 async sync(root,replacement){return this.exclusive(root,async()=>{
  const checked=this.checked(root),{data,folder}=checked;
  const repo=replacement?source.identify(replacement):checked.repo;
  if(replacement){
   const s=this.store(root),release=require('./release-base.cjs').assess(s,data);
   if(!release?.revision||release.revision!==repo.head||isWithin(root,repo.root)||isWithin(repo.root,root))throw Error('Выберите отдельный репозиторий с точным коммитом установленного Project Desk');
   source.clean(repo);
  }
  if(repo.head===data.repo.head&&repo.id===data.repo.id)return this.state(root);return withRepositoryLock(repo.commonDir,async assertHeld=>{
   const before=manifest(folder),old=new Map(data.files.map(f=>[f.path,f])),local=new Map(before.map(f=>[f.path,f]));
   if(replacement&&signature(before)!==signature(data.files))throw Error('Рабочая копия изменена. Перед сменой базы сохраните или интегрируйте изменения');
   const stage=this.store(root).resolve('.history/codebases/'+randomUUID()),next=await source.materialize(repo,source.tree(repo),stage),remote=new Map(next.map(f=>[f.path,f]));
   for(const name of new Set([...old.keys(),...local.keys()])){const a=old.get(name)?.sha256||null,b=local.get(name)?.sha256||null,c=remote.get(name)?.sha256||null;if(a===b||b===c)continue;if(a!==c)throw Error('Конфликт обновления '+name+'. Исходные файлы и подготовленная копия сохранены');const target=safePath(stage,name);if(b===null){if(fs.existsSync(target))fs.unlinkSync(target);}else{fs.mkdirSync(path.dirname(target),{recursive:true});fs.copyFileSync(safePath(folder,name),target);}}
   assertHeld();if(signature(manifest(folder))!==signature(before)||source.identify(repo.root).head!==repo.head)throw Error('Исходные файлы изменились во время синхронизации');
   if(replacement){
     source.clean(repo);
     data.releasePlan=require('./release-base.cjs').replan(this.store(root).list('tasks'),data.files,next,repo.head);
     data.previousBases=[...(data.previousBases||[]),{head:data.repo.head,repoId:data.repo.id,changedAt:stamp()}];
   }
   data.repo=repo;data.files=next;data.syncedAt=stamp();for(const p of data.proposals)if(p.status==='prepared'&&p.base!==repo.head)p.status='stale';this.publish(root,data,stage,'sync',signature(before));return this.state(root);
  });
 });}
 async propose(root,workId,approved){return this.exclusive(root,async()=>{
  if(!Array.isArray(approved)||!approved.length)throw Error('Нет принятых изменений кодовой базы');
  const {data,repo,folder}=this.checked(root);require('./integration-base.cjs').disjoint(repo,data.repo.head,approved);
  return withRepositoryLock(repo.commonDir,async assertHeld=>{
   const before=manifest(folder),byPath=new Map(before.map(f=>[f.path,f])),base=new Map(data.files.map(f=>[f.path,f]));
   const changes=approved.map(c=>{source.filePath(c.path);const actual=byPath.get(c.path)?.sha256||null;if(actual!==c.sha256)throw Error('Принятый файл изменён: '+c.path);if((base.get(c.path)?.sha256||null)===actual)return null;return {path:c.path,sha256:actual};}).filter(Boolean);
   if(!changes.length)throw Error('Принятые изменения уже входят в исходную версию');if(new Set(changes.map(c=>c.path)).size!==changes.length)throw Error('Повторяющиеся пути изменений');
   const existing=data.proposals.find(p=>p.workId===workId&&p.base===data.repo.head&&p.status==='prepared'&&signature(p.changes)===signature(changes));if(existing){if(source.git(repo.root,['rev-parse',existing.ref]).trim()!==existing.commit)throw Error('Ветка предложения была изменена');return existing;}
   const id=randomUUID(),index=this.store(root).resolve('.history/codebases/index-'+id),env={GIT_INDEX_FILE:index};fs.mkdirSync(path.dirname(index),{recursive:true});
   try{source.git(repo.root,['read-tree',data.repo.head],{env});
    for(const c of changes){if(c.sha256===null)source.git(repo.root,['update-index','--force-remove','--',c.path],{env});else{const file=safePath(folder,c.path),bytes=fs.readFileSync(file);if(createHash('sha256').update(bytes).digest('hex')!==c.sha256)throw Error('Файл изменён при подготовке');const blob=source.oid(source.git(repo.root,['hash-object','-w','--stdin'],{input:bytes}).trim());source.git(repo.root,['update-index','--add','--cacheinfo',base.get(c.path)?.mode||'100644',blob,c.path],{env});}}
    const tree=source.oid(source.git(repo.root,['write-tree'],{env}).trim()),commit=source.oid(source.git(repo.root,['commit-tree',tree,'-p',data.repo.head],{input:'ProjectDesk accepted work '+workId+'\n'}).trim());
    if(signature(manifest(folder))!==signature(before))throw Error('Рабочая копия изменилась при подготовке');assertHeld();const ref='refs/heads/projectdesk/'+id;
    source.git(repo.root,['update-ref',ref,commit,'0'.repeat(commit.length)]);const proposal={id,workId,commit,ref,base:data.repo.head,changes,status:'prepared',createdAt:stamp()};data.proposals.push(proposal);this.save(root,data);return proposal;
   }finally{if(fs.existsSync(index))fs.unlinkSync(index);}
  });
 });}
 async integrate(root,proposalId,assertAccepted){return this.exclusive(root,async()=>{
  const {data,repo,folder}=this.checked(root),proposal=data.proposals.find(p=>p.id===proposalId);if(!proposal)throw Error('Предложение не найдено');if(proposal.status==='integrated')return proposal;
  return withRepositoryLock(repo.commonDir,async assertHeld=>{
   const current=source.identify(repo.root);if((current.head===proposal.commit||current.head===proposal.transfer?.commit)&&source.git(repo.root,['rev-parse',proposal.ref]).trim()===proposal.commit){proposal.status='integrated';proposal.integratedAt=stamp();proposal.reconciled=true;this.save(root,data);return proposal;}
   await assertAccepted(proposal.workId);source.clean(current);
   const files=new Map(manifest(folder).map(f=>[f.path,f]));for(const c of proposal.changes)if((files.get(c.path)?.sha256||null)!==c.sha256)throw Error('Принятые изменения устарели: '+c.path);
   if(source.git(repo.root,['rev-parse',proposal.ref]).trim()!==proposal.commit)throw Error('Ветка предложения была изменена');
   let target=proposal.commit;
   if(current.head!==proposal.base){
    proposal.transfer=await require('./integration-base.cjs').replay(current,proposal,this.store(root).resolve('.history/codebases'));
    target=proposal.transfer.commit;
    assertHeld();this.save(root,data);
    await assertAccepted(proposal.workId);
    if(signature(manifest(folder))!==signature([...files.values()]))throw Error('Рабочая копия изменилась');
    if(source.identify(repo.root).head!==current.head||source.git(repo.root,['rev-parse',proposal.ref]).trim()!==proposal.commit)throw Error('Общая база изменилась во время повторной проверки');
    source.clean(current);
   }
   assertHeld();source.git(repo.root,['merge','--ff-only','--no-edit','--no-overwrite-ignore',target]);proposal.status='integrated';proposal.integratedAt=stamp();
   // Keep the original mirror baseline: other work may still depend on it.
   // A later synchronization must preserve outstanding local changes.
   this.save(root,data);return proposal;
  },true);
 });}
}
module.exports={Codebases,manifest,signature};
