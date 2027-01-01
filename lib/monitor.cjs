'use strict';
const path=require('node:path'),fs=require('node:fs'),{createHash,randomUUID}=require('node:crypto');
const {atomic}=require('./store.cjs');
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0,24);
const modes={local:[0,0],economy:[60,2],balanced:[30,3],enhanced:[15,4]};
const labels={claim:'Заявлен успех после ошибки',repeat:'Повтор одной ошибки',scope:'Отказ на границе задачи',loop:'Повтор без нового результата',silent:'Нет сигналов',slow:'Нет новых результатов',overlap:'Совпало назначение',report:'Повтор отчёта супервизора',periodic:'Плановая сверка'};
const minute=60000;
// Bound work even for multi-megabyte tool output. Never persist free-form strings.
function sample(value,depth=0){
 if(typeof value==='string')return value.length>400?[value.length,value.slice(0,200),value.slice(-200)]:value;
 if(!value||typeof value!=='object')return value;
 if(depth===3)return '…';
 if(Array.isArray(value))return value.slice(0,4).map(x=>sample(x,depth+1));
 return Object.keys(value).slice(0,8).map(k=>[k.slice(0,60),sample(value[k],depth+1)]);
}
function contract(t){
 return 'Контракт '+t.id+': следуй цели и критериям актуальной задачи. Зависимостей '+(t.dependsOn||[]).length+
 '. Запись только в согласованной области. Не меняй чужие задачи. При двух одинаковых отказах без новых условий сохрани результат, сообщи причину и зависимость супервизору. При длительном исследовании каждые 10 минут сверяй новые факты с целью. Не повторяй пройденные проверки без изменения входов.';
}
function fresh(){return {mode:'balanced',day:'',total:0,spent:0,turns:{},history:[],useful:0,falseAlarms:0,last:0,strategic:0};}
class Monitor {
 constructor(home,id,clock=Date.now){
  this.project=hash(id);this.file=path.join(home,'monitor',hash(id)+'.json');this.now=clock;
  this.rows=new Map();this.data=fresh();
  if(fs.existsSync(this.file))Object.assign(this.data,JSON.parse(fs.readFileSync(this.file,'utf8')));
  require('./live-audit.cjs').interrupt(this);
 }
 save(){atomic(this.file,this.data);}
 configure(mode){if(!Object.hasOwn(modes,mode))throw Error('Неизвестный режим наблюдения');this.data.mode=mode;this.save();}
 feedback(id,vote){
  const h=this.data.history.find(x=>x.id===id);
  if(!h||h.vote===vote||!['useful','falseAlarms'].includes(vote))throw Error('Оценка устарела');
  if(h.vote)this.data[h.vote]--;
  h.vote=vote;this.data[vote]++;this.save();
 }
 day(){
  const d=this.data,key=new Date(this.now()).toISOString().slice(0,10);
  if(d.day!==key){Object.assign(d,{day:key,total:0,spent:0,turns:{}});if(d.live?.hold&&!d.live.active)d.live.hold=null;}
 }
 usage(p){
  const n=p.tokenUsage?.total?.totalTokens;
  if(!p.threadId||!Number.isSafeInteger(n)||n<0)return;
  this.day();
  const d=this.data,k=hash(p.threadId),prev=d.turns[k];
  // The first sample can include an entire resumed session.
  if(prev!==undefined&&n>prev)d.total+=n-prev;
  if(prev===undefined||n>prev){d.turns[k]=n;d.turns=Object.fromEntries(Object.entries(d.turns).slice(-100));this.dirty=true;}
 }
 event(key,job,method,p){
  if(method==='thread/tokenUsage/updated'){this.usage(p);return;}
  const now=this.now(),attempt=job?.attemptId||p.turn?.id;
  let r=this.rows.get(key);
  if(method==='turn/started'||!r){
   if(method!=='turn/started'&&method!=='item/completed')return;
   const earlier=r;
   r={key,attempt,task:job?.taskId||'supervisor',review:!!job?.reviewId,complex:job?.complexity==='complex',at:now,progress:now,started:now,actions:0,failures:0,results:0,repeats:0,seen:new Set(),reported:0};
   if(!job&&earlier){r.lastReport=earlier.lastReport;r.sameReports=earlier.sameReports;if(earlier.reported==='report')r.reported='report';}
   this.rows.set(key,r);
  }
  if(job&&r.attempt!==job.attemptId)return;
  r.at=now;
  if(method==='turn/completed'){r.end=now;r.busy=false;return;}
  const i=p.item;
  if(method==='item/started'&&['commandExecution','mcpToolCall'].includes(i?.type)){r.busy=true;return;}
  if(method!=='item/completed'||!i)return;
  if(i.type==='agentMessage'&&job&&r.failedAction&&/^(?:готово|всё готово|успешно|все тесты прошли|done|success)[.!\s]/iu.test(String(i.text||'').trim())){
   r.issue='claim';return;
  }
  if(i.type==='agentMessage'&&!job){
   const sig=hash(String(i.text||'').trim().slice(0,2000));
   r.sameReports=r.lastReport===sig?(r.sameReports||1)+1:1;r.lastReport=sig;
   if(r.sameReports>=3)r.issue='report';else if(r.reported==='report')r.reported=0;
   return;
  }
  if(!['mcpToolCall','commandExecution','fileChange'].includes(i.type))return;
  r.busy=false;
  if(i.id&&r.seen.has(i.id))return;
  if(i.id){r.seen.add(i.id);if(r.seen.size>48)r.seen.delete(r.seen.values().next().value);}
  r.actions++;
  const tool=i.tool||i.type;
  // Only fingerprints and category counters survive the callback.
  const failed=i.status==='failed'||i.status==='declined'||i.error||i.result?.isError||Number.isInteger(i.exitCode)&&i.exitCode!==0;
  const category=({file_read:'чтение',file_list:'поиск',task_read:'задача',task_save:'карточка',fileChange:'изменение',commandExecution:'команда',document_write:'документ',artifact_write:'файл',review_submit:'ревью',checkpoint_save:'сводка',task_comment:'комментарий'})[tool];
  const outcome=failed?'−':i.status==='completed'?'＋':'?';
  r.trace=[...(r.trace||[]), (typeof category==='string'?category:'инструмент')+outcome].slice(-5);
  const message=failed?JSON.stringify(sample(i.error||i.result?.content||i.aggregatedOutput||i.exitCode||'')).slice(0,1200):'';
  const action=hash([tool,sample(i.arguments||i.command||i.changes)]);
  const sig=hash([action,message]);
  if(job&&!job.reviewId&&['task_save','task_comment'].includes(tool)){
   const target=i.arguments?.taskId||i.arguments?.id;
   if(target&&target!==job.taskId)r.issue='scope';
  }
  if(failed){
   r.failedAction=action;r.failures++;r.strikes=r.failure===sig?r.strikes+1:1;r.failure=sig;
   if(/writePaths|outside.*scope|вне (области|разреш)|чужой задач/i.test(message))r.issue='scope';
   else if(r.strikes>=2)r.issue='repeat';
   return;
  }
  if(i.status!=='completed'&&i.status!=='success')return;
  if(['checkpoint_save','task_comment','project_context'].includes(tool)){r.repeats++;return;}
  const result=hash([sig,i.exitCode,sample(i.result?.content||i.aggregatedOutput||'')]);
  if(r.lastResult===result){r.repeats++;return;}
  r.lastResult=result;
  if(!r.outputs)r.outputs=new Set();
  if(r.outputs.has(result)){r.repeats++;return;}
  r.outputs.add(result);if(r.outputs.size>64)r.outputs.delete(r.outputs.values().next().value);
  r.progress=now;r.results++;r.repeats=0;
  if(r.issue!=='scope'&&action===r.failedAction){
   r.issue=null;r.failure=null;r.failedAction=null;r.strikes=0;r.reported=0;
   for(const h of this.data.history)if(h.attemptKey===hash([key,r.attempt])&&['repeat','claim'].includes(h.issue)){h.resolved=true;this.dirty=true;}
  }
 }
 check(active){
  const now=this.now(),d=this.data,seen=new Set();
  for(const [key,r] of this.rows){
   const current=active.get(key);
   if(!current&&!r.end)r.end=now;
   if(r.end&&now-r.end>30*minute){this.rows.delete(key);continue;}
   r.waiting=!!current?.waiting;
   if(!r.end&&r.reported&&['loop','silent','slow'].includes(r.reported)&&r.progress>r.lastAlert){
    for(const h of d.history)if(h.attemptKey===hash([key,r.attempt])&&h.issue===r.reported)h.resolved=true;
    r.reported=0;this.dirty=true;
   }
   if(r.waiting||r.busy&&!r.end||r.end&&!r.issue)continue;
   let issue=r.issue;
   if(!issue&&!r.end){
    if(!r.review&&seen.has(r.task))issue='overlap';
    else if(r.repeats>=4)issue='loop';
    else if(now-r.at>=5*minute)issue='silent';
    else if(now-r.progress>=(r.review?30:15)*minute)issue='slow';
    if(!r.review)seen.add(r.task);
   }
   if(!issue||r.reported===issue)continue;
   r.reported=issue;r.lastAlert=now;
   const fingerprint=hash([key,r.attempt,issue,r.results]);
   if(d.history.some(h=>h.fingerprint===fingerprint))continue;
   d.history.push({id:randomUUID(),at:now,task:r.task,project:this.project,issue,trace:r.trace,attemptKey:hash([key,r.attempt]),fingerprint,actions:r.actions,failures:r.failures,results:r.results});
   d.history=d.history.slice(-40);this.dirty=true;
  }
  if(this.dirty){this.save();this.dirty=false;}
 }
 summary(strategic=false,reviewTask=null,projectId=''){
  this.day();const d=this.data,now=this.now(),[minutes,target]=modes[d.mode];
  if(!minutes||!d.total)return null;
  const interval=minute*minutes*(d.falseAlarms>=3&&d.falseAlarms>d.useful?2:1);
  const last=strategic?d.strategic:d.last;
  const pending=d.history.filter(h=>!h.resolved&&!(reviewTask?h.reviewed:h.sent)&&(!reviewTask||h.task===reviewTask)&&now-h.at<30*minute&&(h.task==='supervisor')===strategic&&!h.vote);
  const active=reviewTask?[]:[...this.rows.values()].filter(r=>!r.end&&!r.busy&&!r.waiting&&r.task!=='supervisor'&&now-r.started>=interval&&r.actions!==r.sentActions);
  if(!pending.length&&(strategic||!active.length||now-last<interval))return null;
  const items=pending.slice(0,5),group=strategic?[]:active.slice(0,4);
  const lines=items.map(h=>[h.task,labels[h.issue],h.actions,h.failures,h.results,h.trace||[]]);
  for(const r of group)if(!lines.some(l=>l[0]===r.task))lines.push([r.task,labels.periodic,r.actions-(r.sentActions||0),r.failures-(r.sentFailures||0),r.results-(r.sentResults||0),r.trace||[]]);
  const audit=require('./live-audit.cjs'),opinion=audit.current(this);
  const hint=opinion&&!opinion.sent&&lines.some(l=>l[0]===opinion.task)?audit.notes[opinion.action]:'';
  const text=(hint?'\nНезависимая сверка: '+hint:'')+(strategic?'\nПроект '+projectId:'')+'\nСверка (задача, сигнал, действий, ошибок, разных результатов, последние действия): '+JSON.stringify(lines)+
   (reviewTask?'. Сверь риски независимо только по доступным материалам ревью. Сигнал не доказывает ошибку и не меняет критерии.':'. Это гипотезы. Сверь цель с отчётом и при необходимости только относящимся к нему фрагментом журнала. Найди дубли, отклонения, лишние проверки и возможность распараллелить. При подтверждении верни работу в границы, выдели зависимость и распредели доступные задачи в рамках плана. Не запускай повтор без новых данных. Не меняй права или паузы. Не пиши отдельный статус.');
  const cost=Buffer.byteLength(text)+128;
  if(d.spent+cost>Math.floor(d.total*(pending.length?5:target)/100))return null;
  let claimed=false;
  return {text,cost,commit:()=>{
   if(claimed||this.data.spent+cost>Math.floor(this.data.total*0.05))throw Error('Сводка устарела');
   claimed=true;if(hint)opinion.sent=true;
   for(const h of items)h[reviewTask?'reviewed':'sent']=true;
   for(const r of group){r.sentActions=r.actions;r.sentFailures=r.failures;r.sentResults=r.results;}
   if(!reviewTask)d[strategic?'strategic':'last']=now;d.spent+=cost;this.save();
  }};
 }
 guidance(){
  if(this.data.mode==='local')return '';
  if(this.data.batch?.rule)return require('./reflection.cjs').rules[this.data.batch.rule]||'';
  const notes={repeat:'После повторного отказа сначала проверь изменение условий.',scope:'Перед записью сверяй идентификатор поручения и область прав.',loop:'Не перечитывай неизменные данные без новой цели.'};
  for(const [issue,text] of Object.entries(notes)){
   const records=this.data.history.filter(h=>h.task!=='supervisor'&&h.issue===issue&&h.vote==='useful');
   if(new Set(records.map(h=>h.attemptKey)).size>=2)return text;
  }
  return '';
 }
 view(){
  this.day();const d=this.data;
  return {live:{tokens:d.live?.tokens||0,count:d.live?.count||0,hold:!!d.live?.hold},batch:require('./reflection.cjs').view(this),mode:d.mode,total:d.total,spent:d.spent,useful:d.useful,falseAlarms:d.falseAlarms,
   recent:d.history.filter(h=>!h.resolved).slice(-4).reverse().map(h=>({id:h.id,task:h.task,reason:labels[h.issue],trace:h.trace||[],at:h.at,vote:h.vote}))};
 }
}
module.exports={Monitor,contract};
