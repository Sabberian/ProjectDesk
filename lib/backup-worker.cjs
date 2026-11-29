const {parentPort,workerData}=require('node:worker_threads');
const backups=require('./backups.cjs');
const {Store}=require('./store.cjs');
const progress=value=>parentPort.postMessage({progress:value});
try{let result;if(workerData.action==='create')result=new Store(workerData.root).createBackup(workerData.parent,workerData.reason,progress);else if(workerData.action==='verify')result=backups.verify(workerData.path,progress);else if(workerData.action==='restore')result=backups.restore(workerData.path,workerData.parent,progress);else if(workerData.action==='cleanupPlan')result=require('./backup-cleanup.cjs').plan(workerData.parent,workerData.projectId,workerData.keep);else if(workerData.action==='cleanup')result=require('./backup-cleanup.cjs').cleanup(workerData.plan,workerData.root,progress);else throw Error('Неизвестная операция');parentPort.postMessage({result:workerData.action==='verify'?{...result,manifest:undefined}:result});}catch(e){parentPort.postMessage({error:e.message});}
