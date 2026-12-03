function summarize(project,pipeline,queue,runtime,activity){
 const open=pipeline.decisions.filter(d=>d.status==='open'),active=pipeline.works.filter(w=>!['done','superseded'].includes(w.status)),jobs=queue.jobs.filter(j=>['running','starting','queued','paused','waiting','failed'].includes(j.status));
 jobs.sort((a,b)=>(['running','starting'].includes(a.status)?0:1)-(['running','starting'].includes(b.status)?0:1));
 return {id:project.id,name:project.name,root:project.root,closedAt:project.closedAt||null,priority:project.priority||2,
  pipeline:{suspended:pipeline.suspended,worksTotal:pipeline.works.length,activeWorks:active.length,works:active.slice(0,20).map(w=>({id:w.id,title:w.title,status:open.some(d=>d.workId===w.id)?'waiting_user':w.status,phase:w.phase,summary:(w.summary||'').slice(0,300)})),decisions:open.map(d=>({id:d.id,workId:d.workId,kind:d.kind}))},
  team:{enabled:queue.enabled,totalJobs:queue.jobs.length,jobs:jobs.slice(0,100).map(j=>({id:j.id,taskId:j.taskId,workId:j.workId,title:j.title,status:j.status,reason:(j.reason||'').slice(0,300)}))},
  runtime:{status:runtime.status,reason:runtime.reason},activity:activity?.slice(0,300)||null,
  hint:'Detailed goals, specifications and conversations remain in the project. Read portfolio_history only for the selected project.'};
}
module.exports={summarize};
