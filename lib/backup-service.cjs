const fs=require('node:fs'),path=require('node:path');
const {Worker}=require('node:worker_threads');
const backups=require('./backups.cjs');
const {randomUUID}=require('node:crypto');
class BackupService{
  constructor({settings,save,defaultRoot,onChange=()=>{}}){this.settings=settings;this.save=save;this.defaultRoot=defaultRoot;this.onChange=onChange;this.jobs=new Map();this.failures=new Map();this.cleanupPlans=new Map();}
  root(){return this.settings().backupRoot||this.defaultRoot;}
  state(store){const settings=this.settings();return {folder:this.root(),enabled:settings.backupEnabled!==false,last:settings.backupLast?.[store.root]||null,error:this.failures.get(store.root)||null,job:this.jobs.get(store.root)?.view||null,copies:backups.listForDisplay(this.root(),store.project().id)};}
  assertWritable(root){if(this.jobs.get(root)?.view.action==='create')throw Error('Сейчас создаётся резервная копия. Изменения можно сохранить после её завершения.');}
  run(root,action,data){
    if(this.jobs.has(root))throw Error('В этом проекте уже выполняется операция с копией');this.failures.delete(root);
    const view={action,phase:action==='create'?'copy':action,done:0,total:0};
    const worker=new Worker(path.join(__dirname,'backup-worker.cjs'),{workerData:{action,...data}});const entry={view,worker,promise:null};this.jobs.set(root,entry);this.onChange(root,view);
    entry.promise=new Promise((resolve,reject)=>{let settled=false;const finish=(error,result)=>{if(settled)return;settled=true;this.jobs.delete(root);
      if(!error&&action==='create'){try{this.settings().backupLast??={};this.settings().backupLast[root]={...result,completedAt:new Date().toISOString()};this.save();}catch(e){error=Error('Копия создана, но настройки не сохранены: '+e.message);}}
      if(error){this.failures.set(root,error.message);if(action==='create'){const lock=path.join(root,'.history','write.lock');try{if(fs.readFileSync(lock,'utf8').trim()===String(process.pid))fs.unlinkSync(lock);}catch{}}reject(error);}else{this.failures.delete(root);resolve(result);}
      this.onChange(root,null);
    };worker.on('message',m=>{if(m.progress){Object.assign(view,m.progress);this.onChange(root,view);}else if(m.error)finish(Error(m.error));else if(m.result)finish(null,m.result);});worker.on('error',e=>finish(e));worker.on('exit',code=>{if(!settled)finish(Error('Процесс резервного копирования завершился: '+code));});});return entry.promise;
  }
  create(store,reason='manual',options={}){const current=this.jobs.get(store.root);if(current){if(current.view.action==='create')return current.promise;throw Error('Дождитесь завершения операции с копиями');}return this.run(store.root,'create',{root:store.root,parent:this.root(),reason,options});}
  async previewCleanup(store,keep){const root=store.root,parent=this.root(),projectId=store.project().id;this.cleanupPlans.delete(root);const plan=await this.run(root,'cleanupPlan',{parent,projectId,keep});const token=randomUUID(),expiresAt=Date.now()+10*60*1000;this.cleanupPlans.set(root,{token,expiresAt,plan});return {...plan,token,expiresAt};}
  cleanup(store,token){const root=store.root,saved=this.cleanupPlans.get(root);if(!saved||saved.token!==token||Date.now()>saved.expiresAt||path.resolve(this.root())!==saved.plan.parent||store.project().id!==saved.plan.projectId)throw Error('Предпросмотр устарел. Подготовьте очистку заново.');this.cleanupPlans.delete(root);return this.run(root,'cleanup',{root,plan:saved.plan});}
  async daily(store){if(this.settings().backupEnabled===false)return null;const last=this.settings().backupLast?.[store.root]?.completedAt;if(last&&Date.now()-Date.parse(last)<86400000)return null;try{return await this.create(store,'automatic');}catch{return null;}}
  close(){for(const {worker}of this.jobs.values())worker.terminate();}
}
module.exports={BackupService};
