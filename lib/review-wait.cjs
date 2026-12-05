const fs=require('node:fs');
// A supervisor or desktop operator pins the exact immutable manifest before delivery.
function register(pipeline,reviews,root,workId,ref){
  const work=pipeline.work(root,workId);
  const plan=reviews.plan(root,workId);
  require('./review-scope-manifest.cjs').relative(ref.path);
  if(!/^[a-f0-9]{64}$/.test(ref.sha256)||['done','superseded'].includes(work.status))throw Error('Недопустимое ожидание области ревью');
  if(!plan.roles.some(r=>r.selected&&reviews.latest(root,workId,r.role)?.verdict==='blocked'))throw Error('Нет заблокированного ревью');
  const all=pipeline.state(root).decisions;
  if(all.some(d=>(!d.workId||d.workId===workId)&&d.answerDelivery?.status==='unknown'))throw Error('Сначала сверьте доставку решения');
  if(all.some(d=>!d.workId&&d.status==='open'))throw Error('Сначала разрешите открытое решение проекта');
  const decisions=all.filter(d=>d.workId===workId&&d.status==='open');
  if(decisions.some(d=>!d.recovery||!d.id.startsWith('stalled-')))throw Error('Сначала разрешите открытое решение направления');
  if(work.scopeWait&&(work.scopeWait.path!==ref.path||work.scopeWait.sha256!==ref.sha256))throw Error('Уже закреплён другой манифест');
  for(const d of decisions){d.status='expired';d.reason='Зарегистрировано ожидание области ревью';}
  const previousRuns=Object.fromEntries(plan.roles.filter(r=>r.selected).map(r=>[r.role,reviews.latest(root,workId,r.role)?.id||null]));
  work.scopeWait??={path:ref.path,sha256:ref.sha256,previousRuns};
  work.status='active';work.waitReason='Ожидает проверенного манифеста '+ref.path;
  pipeline.save(root);
  return work.scopeWait;
}
function reconcile(pipeline,reviews,root){
    const state=pipeline.state(root);
    if(state.suspended)return;
    for(const work of state.works){
      const wait=work.scopeWait;
      if(!wait||work.status!=='active'||state.decisions.some(d=>(d.status==='open'||d.answerDelivery?.status==='unknown')&&(!d.workId||d.workId===work.id)))continue;
      try{
        const plan=reviews.plan(root,work.id);
        if(!plan.scopeManifest||plan.scopeManifest.sha256!==wait.sha256){
          if(!fs.existsSync(pipeline.store(root).resolve(wait.path)))continue;
          reviews.configure(root,{...plan,paths:undefined,scopeManifest:wait,roles:plan.roles.filter(r=>r.selected).map(r=>r.role),reasons:Object.fromEntries(plan.roles.map(r=>[r.role,r.reason]))});
        }
        const current=reviews.plan(root,work.id),baseline=reviews.fingerprint(root,current);
        const launched=current.roles.filter(r=>r.selected).every(({role})=>{
          const run=reviews.latest(root,work.id,role);
          if(run?.baseline!==baseline)return false;
          if(run.status==='submitted'&&run.verdict==='pass')return reviews.executionCurrent(root,run);
          return run.id!==wait.previousRuns?.[role]&&(run.status==='queued'&&reviews.jobActive(root,run)||Boolean(wait.previousRuns)&&run.status==='submitted');
        });
        if(!launched){const result=reviews.launch(root,work.id);if(result.waitingUser)continue;}
        delete work.scopeWait;delete work.waitReason;delete work.lastStallAnswer;
        work.continuationAttempts=0;pipeline.save(root);
      }catch(error){if(work.waitReason!==error.message){work.waitReason=error.message;pipeline.save(root);}}
    }
}
module.exports={register,reconcile};
