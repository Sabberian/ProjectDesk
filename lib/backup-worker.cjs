const {parentPort,workerData}=require('node:worker_threads');
const backups=require('./backups.cjs');
const {Store}=require('./store.cjs');
let lastProgress=0,phase;const progress=value=>{const now=Date.now();if(value.phase===phase&&now-lastProgress<200&&!(Number.isFinite(value.total)&&value.done===value.total))return;phase=value.phase;lastProgress=now;parentPort.postMessage({progress:value});};
try{
 if(['create','storage','cleanup','cleanupPlan'].includes(workerData.action))
   require('./backup-volume.cjs').guard(workerData.parent || workerData.plan.parent);
 let result;if(workerData.action==='create')result=new Store(workerData.root).createBackup(workerData.parent,workerData.reason,progress,workerData.options);else if(workerData.action==='verify')result=backups.verify(workerData.path,progress);else if(workerData.action==='restore')result=backups.restore(workerData.path,workerData.parent,progress,workerData.options);else if(workerData.action==='storage')result=require('./backup-storage.cjs').optimize(workerData.parent,workerData.projectId,workerData.stamp,progress);else if(workerData.action==='cleanupPlan')result=require('./backup-cleanup.cjs').plan(workerData.parent,workerData.projectId,workerData.keep);else if(workerData.action==='cleanup')result=require('./backup-cleanup.cjs').cleanup(workerData.plan,workerData.root,progress);else throw Error('Неизвестная операция');parentPort.postMessage({result:workerData.action==='verify'?{...result,manifest:undefined}:result});}catch(e){parentPort.postMessage({error:e.message,code:e.code});}
