'use strict';
const {createHash}=require('node:crypto');
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const policies={
 reviewLoop:{title:'Повторные ревью без сверки версии',rule:'До повторной проверки сравни роль, версию входов и критерии приёмки. Не отменяй обязательные ревью.'},
 monitor:{title:'Повтор работы без результата',rule:'После повторного одинакового отказа сохрани проверенные факты и передай конкретную зависимость супервизору. Без изменения условий не повторяй попытку. Продолжай только разрешённую независимую часть.'},
 input:{title:'Нерабочий путь в копии исполнителя',rule:'До назначения подготовь через workspace_prepare_input неизменяемые документы за пределами рабочего дерева. Сверь SHA и пути. Не расширяй writePaths.'},
 core:{title:'Core отклонил запуск до создания процесса',rule:'Проверь доступность согласованного рецепта в build_recipes. Если Core отказал до запуска, не повторяй тот же вызов до изменения условий. Не меняй права.'},
 connection:{title:'Обрыв подключения до подтверждения результата',rule:'После разрыва сверь предыдущую попытку, журнал и staging. Не отправляй задание снова при неизвестном результате.'},
 revision:{title:'Устаревшая ревизия карточки',rule:'Сверь requirementsVersion и текущую revision через task_read. Обновляй только актуальную ревизию после проверки изменений.'}
};
function classify(job){
 if(!['failed','paused','waiting'].includes(job.status)||job.cancellation)return null;
 const h=job.turnHealth;
 if(h?.attemptId===job.attemptId&&h?.interruption?.reason==='requested')return null;
 const msg=String(job.reason||'').slice(0,2000);
 if(/workspace_prepare_input/.test(msg))return 'input';
 if(/registered Core owns these sandbox accounts|helper provisioning is not permitted/.test(msg))return 'core';
 if(/Задача изменена\. Обновите её перед сохранением/.test(msg))return 'revision';
 if(h?.attemptId===job.attemptId&&h?.interruption?.reason==='transport'||/^Соединение Codex закрыто/.test(msg))return 'connection';
 return null;
}
function collect(streams,signals=[]){
 const groups=new Map();
 for(const h of signals){
  if(h.vote!=='useful'||!['repeat','loop','scope','review'].includes(h.issue)||!h.attemptKey||!h.fingerprint)continue;
  const slot='monitor-'+h.issue+'-worker';
  if(!groups.has(slot))groups.set(slot,new Map());
  groups.get(slot).set(h.attemptKey,{project:h.project,id:h.attemptKey,key:h.issue==='review'?'reviewLoop':'monitor',kind:'worker',at:h.at});
 }
 for(const jobs of streams)for(const job of jobs){
  const key=classify(job);
  if(!key||!job.id||!job.taskId||!job.projectId||!job.attemptId)continue;
  const slot=key+'-'+(job.reviewId?'review':'worker');
  if(!groups.has(slot))groups.set(slot,new Map());
  const id=hash([job.projectId,job.id,job.attemptId]).slice(0,24);
  groups.get(slot).set(id,{key,id,kind:job.reviewId?'review':'worker',at:Date.parse(job.updatedAt||job.createdAt)||0});
 }
 return groups;
}
function sync(store,groups){
 if(![...groups.values()].some(g=>g.size>=2))return [];
 return store.transaction(()=>{
  const tasks=store.taskSummaries({context:true}),changes=[];
  for(const [slot,events] of groups){
   if(events.size<2)continue;
   const {key,kind}=events.values().next().value;
   const tag='[auto-incident:'+slot+']';
   const records=tasks.filter(t=>t.type==='incident'&&t.title.startsWith(tag)||slot==='connection-worker'&&t.title==='Диагностировать повторное подключение исполнителя после раннего закрытия Codex').map(t=>store.task(t.id));
   const known=new Set(records.flatMap(t=>t.comments.flatMap(c=>c.text.match(/[0-9a-f]{24}/g)||[])));
   const fresh=[...events.keys()].filter(id=>!known.has(id));
   if(!fresh.length)continue;
   let t=records.find(t=>['planned','waiting','active'].includes(t.status));
   if(!t)t=store.saveTask({type:'incident',priority:'high',title:tag+' '+policies[key].title,description:tag+'\nРоль — '+(kind==='review'?'ревьюер':'исполнитель')+'. Проверь причину и воспроизведи сбой на стенде. Добавь регрессионный тест и сверь правило. '+policies[key].rule+(records.length?' Предыдущая карточка '+records.at(-1).id:''),execution:{authority:'documentary'}},'agent');
   for(let i=0;i<fresh.length;i+=200){const batch=fresh.slice(i,i+200);store.comment(t.id,'Подтверждённые попытки (без текста и путей), новых '+batch.length+' · '+batch.join(', '),'agent');}
   changes.push(t.id);
  }
  return changes;
 });
}
function guidance(role,registry={}){
 if(registry?.format!==1||!Array.isArray(registry.approved))return '';
 return Object.entries(policies).filter(([id])=>registry.approved.includes(id)&&
  (role==='review'?['connection','revision','reviewLoop']:role==='worker'?['input','core','connection','monitor']:['core','input','monitor','reviewLoop']).includes(id))
 .map(([,p])=>p.rule).join(' ');
}
module.exports={sync,collect,classify,guidance};