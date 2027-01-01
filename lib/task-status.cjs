const labels={planned:'Запланировано',queued:'В очереди',starting:'Запускается',running:'Выполняется',waiting:'Ожидает продолжения',paused:'На паузе',blocked:'Заблокировано',failed:'Ошибка',done:'Готово',cancelling:'Проверяется отмена',cancelled:'Отменено',superseded:'Заменено'};
function projectTasks(project,tasks,queue,{matches=new Map(),runs=[],now=Date.now(),activity=()=>null}={}){
 const byId=new Map(tasks.map(t=>[t.id,t])),latest=new Map(queue.jobs.map(j=>[j.taskId,j])),reviewByWorker=new Map(runs.map(r=>[r.workerId,r]));
 return tasks.map(task=>{
  const job=latest.get(task.id),run=job&&reviewByWorker.get(job.id);
  let status=task.status,reason='',nextAction='Открыть задачу и назначить исполнителя';
  if(job?.status==='cancelling'){status='cancelling';reason=job.reason||'Ожидается подтверждение завершения процессов';nextAction='Сверить результат исходного запроса отмены';}
  else if(run?.status==='superseded'||task.status==='superseded'&&task.type?.startsWith('review:')){status='superseded';reason='Проверка заменена новым раундом';nextAction='Открыть актуальное ревью';}
  else if(task.status==='superseded'){reason=job?.cancellation?.reason||'Назначение заменено';nextAction='Открыть задачу и историю решения';}
  else if(task.status==='cancelled'||job?.status==='cancelled'&&(task.status!=='done'||run||job.followUp)){status='cancelled';reason=job?.reason||'Выполнение отменено';nextAction='Для новой работы создайте задачу или явно откройте эту заново';}
  else if(job&&!(task.status==='done'&&!job.followUp)){
   status=job.status;reason=job.reason||'';
   if(status==='queued'&&!queue.enabled&&!job.explicitResume){status='paused';reason='Очередь остановлена';}
   else if(status==='queued'&&reason)status='blocked';
   if(['paused','waiting','failed'].includes(status))nextAction='Открыть исполнителя и явно продолжить';
   else if(status==='blocked')nextAction='Устранить указанную причину ожидания';
   else if(['running','starting'].includes(status))nextAction='Дождаться результата или остановить исполнителя';
   else if(status==='queued')nextAction='Дождаться свободного исполнителя';
  }else if(task.status==='active'){status='paused';reason='Нет работающего исполнителя';nextAction='Проверить сохранённый результат и явно продолжить';}
  else if(task.status==='waiting'){reason='Задача ожидает продолжения';nextAction='Открыть задачу и уточнить причину';}
  if(task.status==='planned'&&job?.status==='done'&&!job.followUp&&!run){
   status='planned';
   reason=matches.has(task.id)?'Есть приёмка с теми же требованиями · '+matches.get(task.id).slice(0,10):'Предыдущее выполнение завершено, задача открыта';
   nextAction=matches.has(task.id)?'Сверить актуальность результата до повторного запуска':'Сверить требования и результат';
  }
  if(status==='planned'){
   const missing=(task.dependsOn||[]).filter(id=>byId.get(id)?.status!=='done');
   if(missing.length){status='blocked';reason='Зависимости: '+missing.map(id=>byId.get(id)?.title||id).join(', ');nextAction='Завершить зависимости';}
  }
  if(status==='done'){reason='Результат сохранён';nextAction='Открыть результат';}
  const heartbeat=job&&activity(job.id),updatedAt=job?.updatedAt||task.updatedAt||job?.createdAt||null;
  const quiet=['running','starting'].includes(status)&&now-(heartbeat||Date.parse(updatedAt)||now)>120000;
  return {id:task.id,title:task.title,projectId:project.id,project:project.name,root:project.root,closed:!!project.closedAt,workId:task.workId||null,workerId:job?.id||null,declaredStatus:task.status,status,label:labels[status]||status,reason,nextAction,updatedAt,quiet};
 });
}
function page(rows,{query='',projectId='',status='',offset=0,limit=100}={}){
 if(typeof query!=='string'||query.length>200||typeof projectId!=='string'||typeof status!=='string'||status&&!labels[status]||!Number.isInteger(offset)||offset<0||!Number.isInteger(limit)||limit<1||limit>100)throw Error('Некорректный фильтр задач');
 const q=query.toLocaleLowerCase('ru'),scope=rows.filter(r=>(!projectId||r.projectId===projectId)&&(!q||(r.title+' '+r.project+' '+r.reason).toLocaleLowerCase('ru').includes(q)));
 const counts={};for(const r of scope)counts[r.status]=(counts[r.status]||0)+1;
 const filtered=scope.filter(r=>!status||r.status===status).sort((a,b)=>a.project.localeCompare(b.project)||a.title.localeCompare(b.title));
 return {sampledAt:new Date().toISOString(),total:filtered.length,counts,labels,offset,limit,rows:filtered.slice(offset,offset+limit)};
}
module.exports={labels,projectTasks,page};
