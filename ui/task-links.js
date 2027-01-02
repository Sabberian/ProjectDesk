// Use only IDs obtained from the local project. Never trust a link supplied by Markdown.
function deskMessage(value){
 const text=String(value??'');
 return text.replace(/(?:thread\s+\S+\s+is not materialized yet[; ]*\s*)?thread\/turns\/list is unavailable before first user message/gi,
  'История пока недоступна. Codex ещё не получил первое сообщение в этом чате.');
}
function taskReference(id,title,projectId=state.project?.id){
 if(!id||!projectId)return esc(title);
 return '<a href="#" class="task-reference" data-ref-project="'+esc(projectId)+'" data-ref-task="'+esc(id)+'" title="Открыть задачу">'+esc(title)+'</a>';
}
let portfolioTasks=[],taskCache;
function linkTaskNames(fragment){
 const tasks=state.snapshot?.tasks,project=state.project;
 if(!tasks||!project)return;
 const extra=project.root===state.coordinator?.root?portfolioTasks:null;
 if(taskCache?.tasks!==tasks||taskCache.project!==project||taskCache.extra!==extra){
  const names=new Map(),index=new Map();
  function add(id,title,projectId){
   const key=title?.trim().toLowerCase();
   if(!id||!projectId||!key||key.length<3||key.length>500)return;
   const prev=names.get(key);
   names.set(key,prev===null||prev&&(prev.id!==id||prev.projectId!==projectId)?null:{id,projectId,key});
  }
  for(const t of tasks)add(t.id,t.title,project.id);
  for(const t of extra||[])add(t.taskId,t.title,t.projectId);
  for(const row of names.values())if(row){
   const token=row.key.match(/^[\p{L}\p{N}_]+|^\S/u)?.[0];
   if(!index.has(token))index.set(token,[]);
   index.get(token).push(row);
  }
  for(const rows of index.values())rows.sort((a,b)=>b.key.length-a.key.length);
  taskCache={tasks,project,extra,index};
 }
 if(!taskCache.index.size)return;
 const walker=document.createTreeWalker(fragment,NodeFilter.SHOW_TEXT),nodes=[];
 while(walker.nextNode())if(!walker.currentNode.parentElement?.closest('pre,code,a,button,textarea,select'))nodes.push(walker.currentNode);
 for(const node of nodes){
  const text=node.data,lower=text.toLowerCase(),out=document.createDocumentFragment();
  if(text.length!==lower.length)continue;
  let start=0;
  for(const match of lower.matchAll(/[\p{L}\p{N}_]+|\S/gu)){
   const i=match.index;if(i<start)continue;
   const rows=taskCache.index.get(match[0]);if(!rows)continue;
   const row=rows.find(r=>lower.startsWith(r.key,i)&&!/[\p{L}\p{N}_]/u.test(lower[i+r.key.length]||''));
   if(!row)continue;
   const a=document.createElement('a');a.href='#';a.className='task-reference';a.title='Открыть задачу';
   a.dataset.refProject=row.projectId;a.dataset.refTask=row.id;
   a.textContent=text.slice(i,i+row.key.length);
   out.append(text.slice(start,i),a);start=i+row.key.length;
  }
  if(start){out.append(text.slice(start));node.replaceWith(out);}
 }
}
document.addEventListener('click',async e=>{
 const link=e.target.closest('a.task-reference[data-ref-task]');if(!link)return;
 e.preventDefault();
 const project=state.projects.find(p=>p.id===link.dataset.refProject);
 if(!project)return toast('Проект недоступен');
 try{
  if(project.id!==state.project?.id)await navigate('board',project);
  if(state.project?.id!==project.id)return;
  const task=state.snapshot?.tasks?.find(t=>t.id===link.dataset.refTask);
  if(!task)return toast('Задача больше не доступна. Обновите список задач.');
  taskDialog(task);
 }catch(err){error(err);}
});
