const {Worker}=require('node:worker_threads'),path=require('node:path');
class SearchService{
  constructor(onProgress=()=>{}){this.jobs=new Map();this.onProgress=onProgress;}
  run(root,query,rebuild=false){
    this.jobs.get(root)?.cancel();if(this.jobs.size>=4)return Promise.reject(Error('Поиск уже работает в четырёх проектах. Дождитесь завершения.'));
    const worker=new Worker(path.join(__dirname,'search-worker.cjs'),{workerData:{root,query,rebuild}});
    return new Promise((resolve,reject)=>{let settled=false;
      const finish=(error,result)=>{if(settled)return;settled=true;clearTimeout(timer);if(this.jobs.get(root)?.worker===worker)this.jobs.delete(root);worker.terminate();if(error)reject(error);else resolve(result);};
      const timer=setTimeout(()=>finish(Error('Поиск занял больше двух минут. Повторите запрос или уменьшите проект.')),120000);
      this.jobs.set(root,{worker,cancel:()=>finish(Error('Поиск отменён'))});
      worker.on('message',m=>{if(m.progress)this.onProgress(root,query,m.progress);else finish(m.error?Error(m.error):null,m.result);});
      worker.on('error',e=>finish(e));worker.on('exit',code=>{if(!settled)finish(Error('Поток поиска завершился без результата: '+code));});
    });
  }
  close(){for(const job of [...this.jobs.values()])job.cancel();}
}
module.exports={SearchService};
