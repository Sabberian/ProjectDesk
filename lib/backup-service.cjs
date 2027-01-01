const fs=require('node:fs'),path=require('node:path');
const {Worker}=require('node:worker_threads');
const backups=require('./backups.cjs');
const {randomUUID}=require('node:crypto');
class BackupService{
  constructor({settings,save,defaultRoot,onChange=()=>{}}){this.settings=settings;this.save=save;this.defaultRoot=defaultRoot;this.onChange=onChange;this.jobs=new Map();this.failures=new Map();this.retryAfter=new Map();this.cleanupPlans=new Map();this.storagePlans=new Map();}
  root(){return this.settings().backupRoot||this.defaultRoot;}
  state(store){const settings=this.settings();return {policy:settings.storagePolicies?.[store.root]||{limit:0,rotate:false},folder:this.root(),enabled:settings.backupEnabled!==false,last:settings.backupLast?.[store.root]||null,error:this.failures.get(store.root)||settings.backupHalt||null,job:this.jobs.get(store.root)?.view||null,copies:backups.listForDisplay(this.root(),store.project().id)};}
  assertWritable(root){if(this.jobs.get(root)?.view.action==='create')throw Error('Сейчас создаётся резервная копия. Изменения можно сохранить после её завершения.');}
  async waitForCopy(root,timeout=30000){
    const job=this.jobs.get(root);
    if(job?.view.action!=='create')return;
    if(!job.promise)throw Error('Копирование ещё не началось');
    let timer;
    try{
      await Promise.race([job.promise,new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Error('Копирование ещё идёт. Изменения не внесены. Сохраните после завершения.')),timeout);
      })]);
    }finally{clearTimeout(timer);}
    this.assertWritable(root);
  }
  run(root,action,data){
    if((action==='storage'&&this.jobs.size)||[...this.jobs.values()].some(e=>e.view.action==='storage'))throw Error('Дождитесь окончания операции с хранилищем');
    if(this.jobs.has(root))throw Error('В этом проекте уже выполняется операция с копией');this.failures.delete(root);
    const view={action,phase:action==='create'?'copy':action,done:0,total:0};
    const worker=new Worker(path.join(__dirname,'backup-worker.cjs'),{workerData:{action,...data}});const entry={view,worker,promise:null};this.jobs.set(root,entry);this.onChange(root,view);
    entry.promise=new Promise((resolve,reject)=>{let settled=false;const finish=(error,result)=>{if(settled)return;settled=true;this.jobs.delete(root);
      if(!error&&action==='create'){try{this.retryAfter.delete(root);this.settings().backupLast??={};this.settings().backupLast[root]={...result,completedAt:new Date().toISOString()};this.save();}catch(e){error=Error('Копия создана, но настройки не сохранены: '+e.message);}}
      if(error){
        if(['create','storage','cleanup','cleanupPlan'].includes(action) && require('./backup-volume.cjs').serious(error)){
          const settings=this.settings();
          settings.backupEnabled=false;
          settings.backupHalt='Автокопирование отключено после ошибки хранилища. Проверьте том перед включением. '+error.message;
          error.message=settings.backupHalt;
          try{this.save();}catch{error.message+=' Не удалось сохранить отключение после перезапуска.';}
        }
        this.failures.set(root,error.message);if(action==='create'){const lock=path.join(root,'.history','write.lock');try{if(fs.readFileSync(lock,'utf8').trim()===String(process.pid))fs.unlinkSync(lock);}catch{}}reject(error);}else{this.failures.delete(root);resolve(result);}
      this.onChange(root,null);
    };worker.on('message',m=>{if(m.progress){Object.assign(view,m.progress);this.onChange(root,view);}else if(m.error)finish(Object.assign(Error(m.error),{code:m.code}));else if(m.result)finish(null,m.result);});worker.on('error',e=>finish(e));worker.on('exit',code=>{if(!settled)finish(Error('Процесс резервного копирования завершился: '+code));});});return entry.promise;
  }
  create(store,reason='manual',options={}){const current=this.jobs.get(store.root);if(current){if(current.view.action==='create')return current.promise;throw Error('Дождитесь завершения операции с копиями');}return this.run(store.root,'create',{root:store.root,parent:this.root(),reason,options});}
  policy(store,policy){
    if(!Number.isInteger(policy?.limit)||policy.limit<0||policy.limit>65536||typeof policy.rotate!=='boolean')throw Error('Укажите лимит от 0 до 65536 ГиБ');
    const all=this.settings().storagePolicies??={};
    all[store.root]={limit:policy.limit,rotate:policy.rotate,work:policy.work===true};this.save();return all[store.root];
  }
  async storage(store,token){
    const root=store.root,projectId=store.project().id,parent=this.root(),saved=this.storagePlans.get(root);
    this.storagePlans.delete(root);
    if(token!=null){
      if(!saved||saved.token!==token||saved.expires<Date.now()||saved.parent!==parent||saved.projectId!==projectId)throw Error('Повторите анализ хранилища');
      return this.run(root,'storage',{parent,projectId,stamp:saved.stamp});
    }
    const result=await this.run(root,'storage',{parent,projectId});
    const plan={parent,projectId,stamp:result.stamp,token:randomUUID(),expires:Date.now()+1800000};
    this.storagePlans.set(root,plan);
    return {...result,token:plan.token};
  }
  async previewCleanup(store,keep){const root=store.root,parent=this.root(),projectId=store.project().id;this.cleanupPlans.delete(root);const plan=await this.run(root,'cleanupPlan',{parent,projectId,keep});const token=randomUUID(),expiresAt=Date.now()+10*60*1000;this.cleanupPlans.set(root,{token,expiresAt,plan});return {...plan,token,expiresAt};}
  cleanup(store,token){const root=store.root,saved=this.cleanupPlans.get(root);if(!saved||saved.token!==token||Date.now()>saved.expiresAt||path.resolve(this.root())!==saved.plan.parent||store.project().id!==saved.plan.projectId)throw Error('Предпросмотр устарел. Подготовьте очистку заново.');this.cleanupPlans.delete(root);return this.run(root,'cleanup',{root,plan:saved.plan});}
  async daily(store){if(this.settings().backupEnabled===false)return null;const last=this.settings().backupLast?.[store.root]?.completedAt;if(last&&Date.now()-Date.parse(last)<86400000)return null;if(Date.now()<(this.retryAfter.get(store.root)||0))return null;try{
    const policy=this.settings().storagePolicies?.[store.root];
    const copy=await this.create(store,'automatic',{incremental:true,reserveBytes:dailyReserve(this.settings(),store.root),limitGiB:policy?.limit});
    if(policy?.rotate&&this.settings().storagePolicies?.[store.root]?.rotate){
      const plan=await this.previewCleanup(store,'calendar');
      if(plan.copies.length&&this.settings().storagePolicies?.[store.root]?.rotate)await this.cleanup(store,plan.token);
    }
    return copy;}catch(error){this.failures.set(store.root,error.message);this.retryAfter.set(store.root,Date.now()+600000);return null;}}
  close(){for(const {worker}of this.jobs.values())worker.terminate();}
}
function dailyReserve(settings,root,now=Date.now()){
 const pending=(settings.projects||[]).filter(p=>p.root!==root).map(p=>settings.backupLast?.[p.root])
  .filter(last=>last&&now-Date.parse(last.completedAt)>=86400000&&Number.isSafeInteger(last.bytes)&&last.bytes>0);
 return 4*1024**3+pending.reduce((n,x)=>n+Math.min(x.bytes,8*1024**3),0);
}
module.exports={BackupService,dailyReserve};
