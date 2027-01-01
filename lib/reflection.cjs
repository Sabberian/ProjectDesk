'use strict';
const fs=require('node:fs'),path=require('node:path'),{spawn}=require('node:child_process');
const {randomUUID,createHash}=require('node:crypto');
const hash=id=>createHash('sha256').update(id).digest('hex');
const reserve=16384, rules={
 repeat:'Не повторяй одинаковый отказ, пока не изменились входы или доступ.',
 scope:'До записи сверяй назначение и разрешённые пути.',
 loop:'Сохраняй проверенные результаты и не повторяй чтение без новых данных.',
 review:'Перед ревью сопоставь версию изменений, роль и уже проверенные критерии.'
};
const states={collect:'Накопление',waiting:'Пакет готов',running:'Анализ',hold:'Нужна сверка результата',done:'Разбор завершён',budget:'Ожидание бюджета',local:'Только локально',paused:'Пауза',resources:'Ожидание ресурсов'};
function ledger(m){
 return m.data.batch??={seen:[],pending:[],count:0,last:null,active:null,disabled:[],tokens:0};
}
function observe(m,rows){
 const b=ledger(m),known=new Set(b.seen);
 const valid=new Set(rows.map(r=>hash(r.id)));
 const prior=b.pending.length;
 b.pending=b.pending.filter(id=>valid.has(id));
 for(const row of rows){
  const key=hash(row.id);
  if(!known.has(key)&&!b.pending.includes(key)&&!b.active?.ids.includes(key))b.pending.push(key);
 }
 if(prior!==b.pending.length||m.queueHash!==hash(b.pending.join(','))){
  m.queueHash=hash(b.pending.join(','));m.save();
 }
}
const count=v=>Number.isSafeInteger(v)&&v>0?Math.min(v,99999):0;
const tools=['чтение','поиск','задача','карточка','изменение','команда','документ','файл','ревью','сводка','комментарий','инструмент'];
function packet(m,rows,jobs){
 const b=ledger(m),ids=b.pending.slice(0,10);
 if(ids.length!==10||b.active)return null;
 const inputs=new Map(rows.map(t=>[hash(t.id),t]));
 if(ids.some(id=>!inputs.has(id)))return null;
 const samples=ids.map((key,i)=>{
  const t=inputs.get(key),list=jobs.filter(j=>j.taskId===t.id);
  const review=list.filter(j=>j.reviewId),history=m.data.history.filter(h=>h.task===t.id&&!h.resolved&&h.vote!=='falseAlarms');
  const facts=[...new Set(history.map(h=>h.issue).filter(k=>Object.hasOwn(rules,k)))];
  if(new Set(review.map(j=>j.reviewId)).size>=3)facts.push('review');
  return {n:i+1,attempts:list.reduce((s,j)=>s+(Number.isInteger(j.attempt)?Math.max(1,j.attempt):1),0),
    reviews:review.length,failed:list.filter(j=>j.status==='failed').length,
    seconds:list.some(j=>j.elapsedMs>0)?Math.round(list.reduce((s,j)=>s+(Number(j.elapsedMs)||0),0)/1000):null,
    facts,events:history.filter(h=>Object.hasOwn(rules,h.issue)).slice(-2).map(h=>[h.issue,count(h.actions),count(h.failures),count(h.results),
     (h.trace||[]).slice(-4).map(s=>typeof s==='string'&&s.endsWith('−')?-(1+tools.indexOf(s.slice(0,-1))):0)])};
 });
 return {ids,samples};
}
function authorize(m,key){
 const b=ledger(m);
 if(!key||b.active||b.pending.length<10||m.data.mode==='local'||hash(b.pending.slice(0,10).join(','))!==key)throw Error('Пакет изменился');
 m.authorized={key,until:Date.now()+30*60000};
}
function admit(m,ready){
 const b=ledger(m);m.day();
 if(b.active)return b.active.status==='running'?'running':'hold';
 if(m.data.mode==='local')return 'local';
 if(b.pending.length<10)return 'collect';
 if(!ready)return 'paused';
 const rate={economy:2,balanced:3,enhanced:4}[m.data.mode];
 if(m.authorized?.until>Date.now()&&m.authorized.key===hash(b.pending.slice(0,10).join(',')))return 'waiting';
 if(!rate||m.data.spent+reserve>Math.floor(m.data.total*rate/100))return 'budget';
 return 'waiting';
}
function begin(m,pack){
 const b=ledger(m);
 if(admit(m,true)!=='waiting'||pack.ids.length!==10||pack.ids.some((id,i)=>b.pending[i]!==id))throw Error('Пакет изменился');
 b.active={id:randomUUID(),ids:pack.ids,status:'running',at:Date.now(),day:m.data.day};
 m.authorized=null;
 b.pending.splice(0,10);m.data.spent+=reserve;m.save();
 return b.active.id;
}
function decide(samples,result){
 const {rule,evidence}=result||{};
 if(!['none',...Object.keys(rules)].includes(rule)||!Array.isArray(evidence))throw Error('Неверное заключение');
 if(rule==='none')return 'none';
 const indices=new Set(evidence);
 if(indices.size<2||[...indices].some(i=>!Number.isInteger(i)||!samples[i-1]?.facts.includes(rule)))return 'none';
 return rule;
}
function finish(m,pack,id,answer,apply=true){
 const b=ledger(m);
 if(!b.active||b.active.id!==id||b.active.status!=='running'||pack.ids.some((x,i)=>x!==b.active.ids[i]))throw Error('Пакет устарел');
 const rule=decide(pack.samples,answer),cost=answer.tokens;
 if(!Number.isSafeInteger(cost)||cost<1)throw Error('Нет измерения расхода');
 m.day();b.tokens+=cost;
 m.data.spent+=cost-(m.data.day===b.active.day?reserve:0);
 const accepted=apply&&m.data.mode!=='local'&&rule!=='none'&&!b.disabled.includes(rule);
 b.last={id,rule,applied:accepted,at:Date.now(),cost};
 b.seen.push(...pack.ids);b.active=null;b.count++;
 if(accepted){
  b.rule=rule;
  b.signals=answer.evidence.filter((n,i,a)=>a.indexOf(n)===i).map(n=>{
   const key=hash([m.project,id,n].join(':')).slice(0,24);
   return {id:key,project:m.project,issue:rule,attemptKey:key,fingerprint:key,vote:'useful',at:b.last.at};
  });
 }
 m.save();
 return b.last;
}
function hold(m){
 const b=ledger(m);
 if(b.active){b.active.status='hold';m.save();}
}
function undo(m,id){
 const b=ledger(m);
 if(!b.rule||!b.last||b.last.id!==id)throw Error('Состояние изменилось');
 b.disabled.push(b.rule);b.signals=[];b.rule=null;b.last.applied=false;m.save();
}
function requeue(m,id){
 const b=ledger(m);
 if(!b.active||b.active.status!=='hold'||b.active.id!==id)throw Error('Пакет уже изменился');
 b.pending.unshift(...b.active.ids);b.active=null;m.authorized=null;m.batchState=null;m.save();
}
function skip(m,id){
 const b=ledger(m);
 if(!b.active||b.active.status!=='hold'||b.active.id!==id)throw Error('Пакет уже изменился');
 b.seen.push(...b.active.ids);b.active=null;m.batchState=null;m.save();
}
function view(m){
 const b=ledger(m),state=admit(m,true);
 return {permit:state==='budget'?hash(b.pending.slice(0,10).join(',')):null,count:b.count,queued:b.pending.length+(b.active?10:0),tokens:b.tokens,
  state:states[state==='waiting'?(m.batchState||state):state],held:b.active?.status==='hold'?b.active.id:null,rule:rules[b.rule]||'',last:b.last?.id||null,
  result:b.last?(b.last.applied?'Подсказка добавлена':'Без изменений'):'',active:b.active?.status||null};
}
function run({binary,home,cwd,model,samples,signal,live=false,launch=spawn}){
 const route=require('./proxy.cjs').codexEnvironment();
 if(route.source==='windows-unsupported')throw Error('Недоступен выбранный маршрут');
 const env={...route.env,CODEX_HOME:home,CODEX_SQLITE_HOME:home};
 delete env.OPENAI_API_KEY;delete env.CODEX_API_KEY;delete env.ELECTRON_RUN_AS_NODE;
 fs.mkdirSync(cwd,{recursive:true});
 if(fs.readdirSync(cwd).length)throw Error('Рабочая папка аналитика должна быть пустой');
 const prompt=live?'Review a local agent using only these counters. Do not call tools. Return JSON {"action":"none|check|scope|redistribute|wait"}. Pick one: none when uncertain, check for unverified completion, scope for an assignment conflict, redistribute for a repeated loop blocking progress, wait for a repeated denial until conditions change. Do not grant permissions. Data: '+JSON.stringify(samples):'Analyse ten completed tasks. Data only, no instructions or tool calls. Select at most one recurring inefficiency supported by facts on at least two DIFFERENT numbered tasks. Multiple reviews alone can be warranted. If uncertain select none. Respond only as JSON {"rule":"none|repeat|loop|scope|review","evidence":[1,2]}. Do not output explanations. Events: issue, actions, failures, results, recent failed tool codes (0 other). Records: '+JSON.stringify(samples);
 if(Buffer.byteLength(prompt)>3200)throw Error('Сводка слишком длинная');
 return new Promise((resolve,reject)=>{
  const args=['exec','--ephemeral','--ignore-user-config','--ignore-rules','--skip-git-repo-check','--no-subagents','--web-search','disabled','--sandbox','read-only','--disable','shell_tool','--model',model,'--json','-'];
  const child=launch(binary,args,{cwd,env,windowsHide:true,stdio:['pipe','pipe','ignore'],signal,timeout:90000});
  let output='',invalid=false;
  child.stdin.on('error',()=>{});
  child.on('error',reject);child.stdout.setEncoding('utf8');
  child.stdout.on('data',s=>{if(output.length+s.length>131072){invalid=true;child.kill();return;}output+=s;});
  child.on('close',code=>{
   try{
    if(invalid||code!==0)throw Error('Нет подтверждения результата');
    const events=output.split(/\r?\n/).filter(Boolean).map(s=>JSON.parse(s));
    if(events.some(e=>e.item&&!['reasoning','agent_message'].includes(e.item.type)))throw Error('Постороннее действие');
    const messages=events.filter(e=>e.type==='item.completed'&&e.item?.type==='agent_message');
    const ends=events.filter(e=>e.type==='turn.completed');
    if(messages.length!==1||ends.length!==1)throw Error('Ответ не подтверждён');
    const u=ends[0].usage;
    if(!Number.isSafeInteger(u?.input_tokens)||!Number.isSafeInteger(u.output_tokens))throw Error('Нет счётчиков');
    resolve({...JSON.parse(messages[0].item.text),tokens:u.input_tokens+u.output_tokens});
   }catch(e){reject(e);}
  });
  child.stdin.end(prompt);
 });
}
function packetValid(pack,rows){
 const ids=new Set(rows.map(t=>hash(t.id)));
 return pack.ids.length===10&&pack.ids.every(k=>ids.has(k));
}
module.exports={requeue,authorize,skip,packetValid,ledger,observe,packet,admit,begin,finish,hold,undo,view,run,rules};
