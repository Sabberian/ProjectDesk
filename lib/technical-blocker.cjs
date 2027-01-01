'use strict';
const {createHash}=require('node:crypto');
function ensure(store,work,reason,key){
 if(!key&&!/(нет (?:инструмент|доступ|маршрут)|недоступ|блокер|не подтвержд[её]н.{0,25}(канал|контракт)|missing capability|host-контракт|EACCES|EPERM|managed_code_work_required)/iu.test(reason))return;
 if(key&&!/^[a-z0-9][a-z0-9._-]{1,79}$/i.test(key))throw Error('Некорректный код технического блокера');
 // A handoff may contain unrelated failures. Only an explicit key groups different wording.
 const tag=key?key.toLowerCase():'reason:'+reason.toLowerCase().replace(/\s+/g,' ').trim();
 const commit=()=>{
 const id=createHash('sha256').update(work.id+'\0'+tag).digest('hex').slice(0,24);
 const marker='[infra-'+id+']';
 const matches=store.list('tasks').filter(t=>t.workId===work.id&&t.description?.startsWith(marker));
 const note='Уточнено условие разблокировки — '+reason;
 const seen=t=>t.description.startsWith(marker+'\n'+reason+'\n')||t.comments?.some(c=>c.text===note);
 // Replays stay attached to history. A different condition after closure is a new occurrence.
 const prior=matches.find(t=>!['done','cancelled','superseded'].includes(t.status))||matches.find(seen);
 if(prior){
   if(!seen(prior))
     store.comment(prior.id,note,'agent');
   return prior.id;
 }
 const task=store.saveTask({workId:work.id,title:'Устранить технический блокер — '+(key||work.title).slice(0,100),
   description:marker+'\n'+reason+'\nПроверить доступные средства, подготовить исправление и подтвердить результат на исходной задаче. Изменение прав и запуск за пределами плана требуют отдельного согласования.',
   status:'planned',priority:'high',execution:{authority:'documentary'}},'agent');
 return task.id;
 };
 return store.transaction?store.transaction(commit):commit();
}
module.exports={ensure};

