'use strict';
// A work-specific manual launch is narrower than a normal recipe. No user paths
// or command text come from the renderer. The worktree and plan are authoritative.
const report='scripts/w17-retention-report.cjs';
const test='tests/build-evidence-retention.test.cjs';
function retentionReport(r){
 return r.source==='files/work17-readonly-source/checkout'&&r.output==='dist'&&r.agentAllowed===false&&
  r.args.length===1&&r.args[0]===report;
}
function nativeReport(r){
 return r.source==='files/work17-readonly-source/checkout'&&r.output==='.work/work17-report'&&
  r.command==='$node'&&!r.local&&!r.network&&r.metricStage==='test'&&r.agentAllowed===false&&
  r.args.length===4&&r.args[0]==='scripts/w17-native-report.cjs'&&
  r.args.slice(1).every(v=>/^[a-f0-9]{64}$/.test(v))&&r.outputMB===512&&r.workspaceMB===640;
}
function nativePack(r){
 return r.source==='files/work17-readonly-source/checkout'&&r.output==='.work/work17-release'&&
  r.command==='$node'&&!r.local&&!r.network&&r.agentAllowed===false&&r.args.length===3&&
  r.args[0]==='scripts/pack.cjs'&&r.args[1]==='--work17-native-pack';
}
function targeted(recipe){
 return recipe.command==='$node'&&!recipe.local&&!recipe.network&&recipe.metricStage==='test'&&
   (nativeReport(recipe)||retentionReport(recipe)||recipe.args.length>=2&&recipe.args[0]==='--test'&&recipe.args.slice(1).every(p=>/^tests\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.test\.(?:cjs|mjs)$/.test(p)));
}
function validate(recipe,scope,manifest){
 if(!targeted(recipe)&&!nativePack(recipe))throw Error('Для рабочей копии нужен изолированный тест Node без сети');
 if(retentionReport(recipe)&&(!manifest.some(f=>f.path===report&&f.sha256==='e2d14f68b452293ece684bd9ccbc667fb7452fe043811d091684619f5005ca0e')||
   !manifest.some(f=>f.path===test)))throw Error('Не подтверждён тестовый отчёт Work17');
 const files=new Set(manifest.map(f=>f.path));
 if(nativePack(recipe)){
  require('./native-pack-evidence.cjs').policy(recipe);
  if(!files.has('scripts/pack.cjs'))throw Error('Work17 pack script missing');
 }else if(nativeReport(recipe)){
  if(require('./runner-receipts.cjs').hash(manifest)!==recipe.args[3])throw Error('Work17 source pin');
  const needed=[recipe.args[0],'scripts/build-readonly-source.cjs','scripts/smoke-readonly-source.cjs',
   ...Object.values(require('./native-pack-evidence.cjs').requiredCases()).map(t=>t.path)];
  if(needed.some(n=>!files.has(n)))throw Error('Неполный набор тестов Work17');
 }else if(recipe.args.slice(1).some(p=>!files.has(p)))throw Error('Тест отсутствует в рабочей копии');
 for(const {path} of manifest){
   const relative=recipe.source+'/'+path;
   if(!scope.some(p=>relative===p||relative.startsWith(p+'/')))throw Error('Вход вне области ревью: '+relative);
 }
 return true;
}
function assertDecision(workId,projectId,d,a){
 if(workId!==a.workId||projectId!==a.projectId||d?.workId!==workId||d.kind!=='plan'||
    d.id!=='cf023937-ee99-4098-a6ac-5ea79723b1af'||d.status!=='answered'||
    d.response?.action!=='approve'||d.revokedAt||d.specHash!==a.combinedHash||
    !['sent','manually-reconciled'].includes(d.answerDelivery?.status))throw Error('Work17 approval required');
}
module.exports={assertDecision,nativePack,nativeReport,targeted,validate};
