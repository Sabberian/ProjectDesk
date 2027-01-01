function summarize(project,pipeline,queue,runtime,activity){
 const open=pipeline.decisions.filter(d=>d.status==='open'),active=pipeline.works.filter(w=>!['done','superseded'].includes(w.status)),jobs=queue.jobs.filter(j=>['running','starting','queued','paused','waiting','failed'].includes(j.status));
 jobs.sort((a,b)=>(['running','starting'].includes(a.status)?0:1)-(['running','starting'].includes(b.status)?0:1));
 return {id:project.id,name:project.name,root:project.root,closedAt:project.closedAt||null,priority:project.priority||2,
  pipeline:{suspended:pipeline.suspended,worksTotal:pipeline.works.length,activeWorks:active.length,works:active.slice(0,20).map(w=>({id:w.id,title:w.title,status:open.some(d=>d.workId===w.id)?'waiting_user':w.status,phase:w.phase,remediationTaskId:w.waitForReply?w.remediationTaskId:undefined,waitReason:(w.waitReason||'').slice(0,320),running:jobs.filter(j=>j.workId===w.id&&j.status==='running').length,needsDecision:open.some(d=>d.workId===w.id),summary:(w.summary||'').slice(0,300)})),decisions:open.map(d=>({id:d.id,workId:d.workId,kind:d.kind}))},
  team:{enabled:queue.enabled,totalJobs:queue.jobs.length,jobs:jobs.slice(0,100).map(j=>({id:j.id,taskId:j.taskId,workId:j.workId,title:j.title,status:j.status,reason:(j.reason||'').slice(0,300)}))},
  runtime:{status:runtime.status,reason:runtime.reason},activity:activity?.slice(0,300)||null,
  hint:'Detailed goals, specifications and conversations remain in the project. Read portfolio_history only for the selected project.'};
}
module.exports={summarize};

module.exports.dependency=function(flow){
 const waits=flow.works.filter(w=>w.status==='active'&&w.waitForReply&&w.remediationTaskId);
 if(!waits.length)return null;
 const w=waits[0],raw=String(w.waitReason||'').replace(/^Ожидание ответа\s*—\s*/,'').replace(/\s+/g,' ').trim();
 return {count:waits.length,task:String(w.remediationTaskId).slice(0,8),title:String(w.title||'').slice(0,90),reason:raw.length>240?raw.slice(0,239)+'…':raw};
};

module.exports.waiting=function(flow){
 const waits=flow.works.filter(w=>w.status==='active'&&(
  w.waitForReply||w.scopeWait||w.resultWaits?.length||w.waitBuildId||w.waitReason));
 if(!waits.length)return null;
 const w=waits[0],result=w.resultWaits?.[0];
 const type=w.waitBuildId?'Проверка':result?'Зависимость':w.scopeWait?'Область ревью':'Ожидание';
 const raw=String(w.waitReason||w.waitForReply||result?.condition||w.waitBuildId||'').replace(/^Ожидание ответа\s*—\s*/,'').replace(/\s+/g,' ').trim();
 return {count:waits.length,type,title:String(w.title||'').slice(0,90),reason:raw.length>240?raw.slice(0,239)+'…':raw};
};
