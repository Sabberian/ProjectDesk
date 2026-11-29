const {parentPort,workerData}=require('node:worker_threads');
const {Store}=require('./store.cjs');
try{const result=new Store(workerData.root).search(workerData.query,60,{rebuild:workerData.rebuild,onProgress:progress=>parentPort.postMessage({progress})});parentPort.postMessage({result});}
catch(e){parentPort.postMessage({error:e.message});}
