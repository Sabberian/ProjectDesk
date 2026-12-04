const fs=require('node:fs');
// A supervisor or desktop operator pins the exact immutable manifest before delivery.
function register(pipeline,reviews,root,workId,ref){
  const work=pipeline.work(root,workId);
  const plan=reviews.plan(root,workId);
  require('./review-scope-manifest.cjs').relative(ref.path);
  if(!/^[a-f0-9]{64}$/.test(ref.sha256)||['done','superseded'].includes(work.status))throw Error('Недопустимое ожидание области ревью');
  if(!plan.roles.some(r=>r.selected&&reviews.latest(root,workId,r.role)?.verdict==='blocked'))throw Error('Нет заблокированного ревью');
  const decisions=pipeline.state(root).decisions.filter(d=>d.workId===workId&&d.status==='open');
  if(decisions.some(d=>!d.recovery||!d.id.startsWith('stalled-')))throw Error('Сначала разрешите открытое решение направления');
  if(work.scopeWait&&(work.scopeWait.path!==ref.path||work.scopeWait.sha256!==ref.sha256))throw Error('Уже закреплён другой манифест');
  for(const d of decisions){d.status='expired';d.reason='Зарегистрировано ожидание области ревью';}
  work.scopeWait??={path:ref.path,sha256:ref.sha256};
  work.status='active';work.waitReason='Ожидает проверенного манифеста '+ref.path;
  pipeline.save(root);
  return work.scopeWait;
}
function reconcile(pipeline,reviews,root){
    const state=pipeline.state(root);
    if(state.suspended)return;
    for(const work of state.works){
      const wait=work.scopeWait;
      if(!wait||work.status!=='active'||state.decisions.some(d=>d.status==='open'&&(!d.workId||d.workId===work.id)))continue;
      try{
        const plan=reviews.plan(root,work.id);
        if(!plan.scopeManifest){
          if(!fs.existsSync(pipeline.store(root).resolve(wait.path)))continue;
          reviews.configure(root,{...plan,paths:plan.basePaths||plan.paths,scopeManifest:wait,roles:plan.roles.filter(r=>r.selected).map(r=>r.role),reasons:Object.fromEntries(plan.roles.map(r=>[r.role,r.reason]))});
        }
        if(plan.scopeManifest&&plan.scopeManifest.sha256!==wait.sha256)throw Error('Область ревью изменилась');
        const current=reviews.plan(root,work.id),baseline=reviews.fingerprint(root,current);
        const launched=current.roles.filter(r=>r.selected).every(r=>reviews.latest(root,work.id,r.role)?.baseline===baseline);
        if(!launched){const result=reviews.launch(root,work.id);if(result.waitingUser)continue;}
        delete work.scopeWait;delete work.waitReason;delete work.lastStallAnswer;
        work.continuationAttempts=0;pipeline.save(root);
      }catch(error){if(work.waitReason!==error.message){work.waitReason=error.message;pipeline.save(root);}}
    }
}
module.exports={register,reconcile};
