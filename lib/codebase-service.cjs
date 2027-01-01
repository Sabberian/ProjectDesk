const path=require('node:path'),{Worker}=require('node:worker_threads'),{Codebases}=require('./codebases.cjs');
class CodebaseService extends Codebases{
 constructor(options){super(options);this.workers=new Map();}
 read(root){return this.readRaw(root);}
 recover(root){if(this.blocked(root)&&!this.pending.has(root))throw Error('Есть прерванная операция кодовой базы. Нажмите «Проверить состояние» для восстановления');}
 state(root,options={}){if(!options.inspect||this.pending.has(root)||!this.readRaw(root)&&!this.blocked(root))return super.state(root);return this.run(root,'state',[options]);}
 context(root){if(this.pending.has(root))throw Error('Кодовая база занята; дождитесь завершения операции');if(!this.readRaw(root)&&!this.blocked(root))return null;return this.run(root,'context',[]);}
 attach(root,repository){return this.run(root,'attach',[repository]);}
 sync(root,repository){return this.run(root,'sync',repository?[repository]:[]);}
 propose(root,workId,approved){return this.run(root,'propose',[workId,approved]);}
 integrate(root,id,assertAccepted){return this.run(root,'integrate',[id],assertAccepted);}
 run(root,action,args,assertAccepted){return this.exclusive(root,async()=>{
  const worker=new Worker(path.join(__dirname,'codebase-worker.cjs'),{workerData:{root,action,args}});this.workers.set(root,worker);
  try{return await new Promise((resolve,reject)=>{let settled=false;const finish=(error,result)=>{if(settled)return;settled=true;error?reject(error):resolve(result);};worker.on('message',message=>{if(message.changed){this.changed(root);return;}if(message.checkReview){Promise.resolve().then(()=>{if(!assertAccepted)throw Error('Неожиданный запрос приёмки');return assertAccepted(message.checkReview);}).then(()=>{if(!settled)worker.postMessage({reviewApproved:true});},e=>{if(!settled)worker.postMessage({reviewError:e.message});});return;}finish(message.error?Error(message.error):null,message.result);});worker.once('error',finish);worker.once('exit',code=>{if(!settled)finish(Error('Операция кодовой базы прервана: '+code));});});}
  finally{this.workers.delete(root);await worker.terminate();}
 }).finally(()=>{if(!['state','context'].includes(action))this.changed(root);});}
 close(){for(const worker of this.workers.values())worker.terminate();}
}
module.exports={CodebaseService};
