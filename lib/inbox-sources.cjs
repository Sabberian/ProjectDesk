// Native consent is checked separately, including during worker shutdown.
function sources(root,jobs,keyFor,agents){
  const keys=[root],finished=new Set();
  for(const job of jobs){
    const key=keyFor(root,job.id);
    if(['done','cancelled'].includes(job.status)){
      const agent=agents.get(key);
      if(!agent?.question&&!agent?.consent&&!agent?.busy&&!agent?.starting){
        finished.add(job.id);
        continue;
      }
    }
    keys.push(key);
  }
  return {keys,finished};
}
function retireText(decisions,finished){
  let changed=false;
  for(const d of decisions){
    if(d.status!=='open'||d.kind!=='question'||d.native||d.recovery||d.answerDelivery||!finished.has(d.workerId)||!d.taskId||!d.id.startsWith('text-'+d.taskId+'-'))continue;
    d.status='expired';
    d.reason='Исполнитель завершил работу или отменён. Вопрос из его чата сохранён в истории.';
    changed=true;
  }
  return changed;
}
module.exports={sources,retireText};
