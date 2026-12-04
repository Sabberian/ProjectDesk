const {randomUUID}=require('node:crypto');

const priorities={urgent:4,high:3,normal:2,low:1};
const pendingJobs=new Set(['queued','starting','running','waiting','paused','cancelling']);

function localDay(now=new Date()){
  return [now.getFullYear(),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('-');
}

function suggestions(projects,max=12){
  const ready=[],blocked=[];
  for(const project of projects){
    if(project.closedAt)continue;
    const tasks=new Map(project.tasks.map(task=>[task.id,task]));
    const jobs=new Set(project.jobs.filter(job=>pendingJobs.has(job.status)).map(job=>job.taskId));
    for(const task of tasks.values()){
      if(task.status!=='planned'||jobs.has(task.id)||task.type?.startsWith('review:'))continue;
      const unmet=(task.dependsOn||[]).map(id=>tasks.get(id)).filter(dependency=>dependency?.status!=='done');
      const row={projectId:project.id,project:project.name,taskId:task.id,title:task.title,revision:task.revision,
        priority:task.priority,score:4*(priorities[task.priority]||2)+project.priority,workId:task.workId||null};
      if(project.paused||unmet.length||project.unapproved.has(task.workId)){
        row.reason=project.paused?'Проект на паузе':unmet.length?'Ждёт: '+unmet.map(t=>t?.title||'удалённую задачу').join(', '):'Нужно утверждение плана';
        blocked.push(row);
      }else ready.push(row);
    }
  }
  ready.sort((a,b)=>b.score-a.score||a.project.localeCompare(b.project,'ru')||a.title.localeCompare(b.title,'ru')||a.taskId.localeCompare(b.taskId));
  return {ready:ready.slice(0,max),readyCount:ready.length,blocked:blocked.slice(0,12),blockedCount:blocked.length};
}

class DailyDesk{
  constructor({read,write,projects,decisions,quota,deliver,clock=()=>new Date()}){
    Object.assign(this,{read,write,projects,decisions,quota,deliver,clock});
    this.applying=false;
  }

  view(){
    const date=localDay(this.clock()),state=this.read(),projects=this.projects();
    const {ready,blocked,blockedCount}=suggestions(projects,Infinity);
    const applied=state.days[date]||[];
    const sent=new Set(applied.map(item=>item.projectId+':'+item.taskId));
    const available=ready.filter(item=>!sent.has(item.projectId+':'+item.taskId));
    const requests=this.decisions().filter(d=>d.kind!=='sourceError');
    const results=projects.flatMap(project=>project.results.filter(r=>localDay(new Date(r.acceptedAt))===date)
      .map(r=>({...r,projectId:project.id,project:project.name})));
    const completed=projects.flatMap(project=>project.tasks.filter(t=>t.status==='done'&&t.updatedAt&&localDay(new Date(t.updatedAt))===date)
      .map(t=>({projectId:project.id,project:project.name,taskId:t.id,title:t.title})));
    return {date,quota:this.quota(),suggestions:available.slice(0,12),
      readyCount:available.length,blocked,blockedCount,
      requests:requests.map(d=>({id:d.id,project:d.projectName,question:d.questions[0]?.question,createdAt:d.createdAt})),
      applied,results,completed,options:state.options};
  }

  async approve({date,items}){
    if(this.applying)throw Error('План уже отправляется');
    if(date!==localDay(this.clock())||!Array.isArray(items)||!items.length||items.length>12)throw Error('Обновите план на сегодня и выберите задачи');
    const quota=this.quota();
    if(quota.enabled&&!quota.available)throw Error('Лимиты Codex не подтверждены. Проверьте подключение.');
    if(quota.enabled&&quota.low)throw Error('Остановлено по лимиту Codex');
    const state=this.read();
    const recorded=state.days[date]||[];
    const ready=new Map(suggestions(this.projects(),Infinity).ready.map(item=>[item.projectId+':'+item.taskId,item]));
    const selected=new Map();
    for(const item of items){
      if(!item||typeof item.projectId!=='string'||typeof item.taskId!=='string')throw Error('Некорректная задача');
      const key=item.projectId+':'+item.taskId;
      const previous=recorded.find(row=>row.projectId+':'+row.taskId===key);
      if(previous?.status==='sent')continue;
      const row=ready.get(key);
      if(!row||row.revision!==item.revision)throw Error('Задача изменилась или больше не готова. Обновите план.');
      selected.set(key,previous||{...row,assignmentId:'daily-'+randomUUID(),status:'pending'});
    }
    this.applying=true;
    try{
      const batch=[...selected.values()];
      state.days[date]=[...recorded,...batch.filter(item=>!recorded.includes(item))];
      state.days=Object.fromEntries(Object.entries(state.days).sort().slice(-31));
      this.write(state);
      for(const item of batch){
        await this.deliver(item);
        item.status='sent';
        this.write(state);
      }
      return this.view();
    }finally{this.applying=false;}
  }
}

module.exports={DailyDesk,suggestions,localDay};
