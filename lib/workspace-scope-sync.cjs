// Current assignments are authoritative. Snapshots are caches, never grants.
const fs=require('node:fs'),path=require('node:path'),{createHash}=require('node:crypto');
const {executionPlan}=require('./task-plan.cjs');
const reserved=new Set(['project.json','tasks','notes','knowledge','instructions','skills','chats','checkpoints','.requests','.history','.orchestrator','.reviews','.builds','.tools','.git','node_modules','library','temp','logs','dist','.work']);
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function safeScope(value){
 if(typeof value!=='string'||!value||/[\\:<>"|?*\x00-\x1f]/.test(value)||path.posix.isAbsolute(value)||path.posix.normalize(value)!==value||value==='..'||value.startsWith('../'))throw Error('Некорректная область worktree');
 if(value!=='.'&&value.split('/').some(part=>!part||/[. ]$/.test(part)||/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(part)))throw Error('Некорректный компонент области worktree');
 const lower=value.toLowerCase();
 if(reserved.has(lower.split('/')[0])||lower.startsWith('files/imported-chat')||lower.startsWith('files/.reviews'))throw Error('Служебные пути не предоставляют право записи');
 return value;
}
const covers=(scope,file)=>scope==='.'||file===scope||file.startsWith(scope+'/');
function assertPaths(paths,grants){
 for(const file of paths){safeScope(file);if(file==='.'||!grants.some(p=>covers(p,file)))throw Error('Исполнитель изменил файл вне writePaths: '+file);}
}
function sameBinding(a,b){
 return ['id','taskId','workId','workspacePath','workspaceBase','resolutionId'].every(k=>(a[k]||null)===(b[k]||null));
}
function validate({project,task,job,registered,work,goal,approvalHash,expectedToken}){
 if(!project?.id||!job?.id||!registered||!sameBinding(job,registered))throw Error('Назначение worker/worktree изменилось');
 if((job.projectId&&job.projectId!==project.id)||(registered.projectId&&registered.projectId!==project.id))throw Error('Назначение относится к другому проекту');
 if(!task||task.id!==job.taskId||task.workId!==job.workId||work?.id!==job.workId||goal?.workId!==job.workId)throw Error('Несовпадение project/work/task/worker');
 if(!Number.isSafeInteger(task.revision)||task.revision<1)throw Error('Нет актуальной revision назначения');
 if([job,registered].some(j=>j.reviewId||j.followUp||j.cancellation||['cancelling','cancelled'].includes(j.status)))throw Error('Назначение не разрешает сбор результата');
 if(['cancelled','superseded'].includes(task.status)||['paused','done','superseded','cancelled'].includes(work.status))throw Error('Назначение отозвано или направление остановлено');
 if(work.kind!=='code'||goal.archivedAt||!job.workspacePath||!job.workspaceBase)throw Error('Нет действующего изолированного назначения');
 if(task.execution?.authority==='documentary')throw Error('Документальные полномочия не разрешают сбор кода');
 if(work.workflowMode!=='light'&&(!work.approvedHash||work.approvedHash!==approvalHash))throw Error('Для реализации нужно утверждение актуальных spec.md и plan.md');
 if(!Array.isArray(task.execution?.writePaths)||!Array.isArray(goal.paths))throw Error('Нет явных write grants');
 const expectedBase=path.join(project.root,'.history/workspaces',work.id.replaceAll('-','').slice(0,20));
 if(path.resolve(goal.repo)!==path.join(expectedBase,'r')||path.resolve(goal.path)!==path.join(expectedBase,'s'))throw Error('Worktree относится к другому проекту или направлению');
 const expectedWorkspace=job.resolutionId?goal.resolution?.path:path.join(expectedBase,'w',job.id.replaceAll('-','').slice(0,20));
 if(!expectedWorkspace||path.resolve(job.workspacePath)!==path.resolve(expectedWorkspace))throw Error('Worktree не принадлежит назначенному worker');
 if(job.resolutionId&&(goal.resolution?.id!==job.resolutionId||goal.resolution?.taskId!==task.id))throw Error('Назначение разрешения конфликта изменилось');
 const plan=executionPlan(task.execution),writePaths=[...new Set(plan.writePaths.map(safeScope))].sort();
 const ceiling=goal.paths.map(safeScope);
 if(writePaths.some(p=>!ceiling.some(g=>covers(g,p))))throw Error('Назначение вне утверждённой области worktree');
 // Scope paths, including missing targets, must not pass through a symlink.
 for(const base of [goal.repo,goal.path,job.workspacePath]){
  if(typeof base!=='string'||!path.isAbsolute(base))throw Error('Некорректный путь worktree');
  for(const relative of ['.',...writePaths]){
   let at=path.resolve(base,relative);
   if(at!==base&&!at.startsWith(base+path.sep))throw Error('Путь вне worktree');
   while(at!==path.dirname(at)){try{if(fs.lstatSync(at).isSymbolicLink())throw Error('Ссылки в worktree запрещены');}catch(e){if(e.code!=='ENOENT')throw e;}at=path.dirname(at);}
  }
 }
 const binding={projectId:project.id,workId:work.id,taskId:task.id,workerId:job.id,taskRevision:task.revision,
  authority:plan.authority||'implementation',...(plan.environment?{environment:plan.environment}:{}),approvalHash:work.approvedHash||null,workflowMode:work.workflowMode||'standard',
  workspacePath:job.workspacePath,workspaceBase:job.workspaceBase,resolutionId:job.resolutionId||null,
  goalPath:goal.path,goalPaths:[...ceiling].sort(),writePaths,taskStatus:task.status,workStatus:work.status||null};
 const token=digest(binding);
 if(expectedToken!==undefined&&expectedToken!==token)throw Error('Scope revision изменился. Обновите проверку назначения');
 return {...binding,token,plan};
}
function readAssignmentFile(store,relative,fallback){
 return require('./store.cjs').json(store.resolve(relative),fallback);
}
function readCurrent(store,job,{expectedToken,registered}={},read=readAssignmentFile.bind(null,store)){
 const queue=read('.orchestrator/state.json',{jobs:[]});
 const matches=queue.jobs.filter(j=>j.id===job.id);
 if(!registered&&matches.length!==1)throw Error('Worker отсутствует или неоднозначен');
 const saved=registered||matches[0];
 const assignments=queue.jobs.filter(j=>j.taskId===job.taskId&&!j.reviewId);
 if(assignments.length&&assignments[assignments.length-1].id!==job.id)throw Error('У задачи уже другое назначение worker');
 const pipeline=read('.orchestrator/pipeline.json',{works:[],decisions:[]});
 const work=pipeline.works.find(w=>w.id===job.workId);
 if(pipeline.decisions?.some(d=>d.workId===job.workId&&d.answerDelivery?.status==='unknown'))throw Error('Сначала сверьте доставку сохранённого ответа');
 const goal=read('.orchestrator/workspaces.json',{goals:[]}).goals.find(g=>g.workId===job.workId);
 const task=store.task(job.taskId);
 const approvalHash=work&&require('./spec-kit.cjs').SpecKit.prototype.hash(store,work);
 return validate({project:store.project(),task,job,registered:saved,work,goal,approvalHash,expectedToken});
}
function assign(job,snapshot){
 job.projectId=snapshot.projectId;
 job.plan=snapshot.plan;
 job.workspaceWritePaths=[...snapshot.writePaths];
 const {plan,...binding}=snapshot;job.workspaceScope=binding;
 delete job.workspaceScopeError;
}
function revoke(job,error){
 job.workspaceWritePaths=[];job.workspaceScope=null;
 job.workspaceScopeError=String(error.message||error);
 if(job.plan)job.plan={...job.plan,writePaths:[]};
}
// Called inside Store's task transaction, including task comments (revision changes).
function taskChanged(store,task){
 const {json,atomic}=require('./store.cjs'),file=store.resolve('.orchestrator/state.json');
 const state=json(file,null);if(!state)return;
 let changed=false;
 for(const job of state.jobs||[]){
  if(job.taskId!==task.id||!job.workspacePath||job.reviewId||job.followUp)continue;
  try{assign(job,readCurrent(store,job));}catch(error){revoke(job,error);}
  changed=true;
 }
 if(changed)atomic(file,state);
}
// Orchestrator caches cannot resurrect grants replaced by a task transaction.
function refreshJobs(store,jobs){
 // This batch runs in one synchronous Store transaction and saves the queue
 // after validation. Each file is read again for the next transaction.
 const files=new Map();
 function read(relative,fallback){
  if(!files.has(relative))files.set(relative,readAssignmentFile(store,relative,fallback));
  return files.get(relative);
 }
 for(const job of jobs){
  if(!job.workspacePath||job.reviewId||job.followUp)continue;
  try{
   const work=read('.orchestrator/pipeline.json',{works:[]}).works.find(w=>w.id===job.workId);
   if(work&&['done','paused','superseded','cancelled'].includes(work.status)){
    revoke(job,'Назначение отозвано или направление остановлено');
    continue;
   }
   const saved=read('.orchestrator/state.json',{jobs:[]}).jobs.find(j=>j.id===job.id);
   // prepare() may bind a previously queued job to its first workspace.
   const registered=saved?.workspacePath?saved:job;
   assign(job,readCurrent(store,job,{registered},read));
  }catch(error){revoke(job,error);}
 }
}
module.exports={safeScope,covers,assertPaths,sameBinding,validate,readCurrent,assign,revoke,taskChanged,refreshJobs,digest};
