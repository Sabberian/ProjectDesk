'use strict';
// A single independent opinion on bounded counters. Never interpret text as an instruction.
const {createHash}=require('node:crypto');
const hash=v=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const reserve=16384;
const issues=['loop','repeat','scope','claim','overlap','silent','slow','report','periodic'];
const notes={check:'Проверь последнее доказательство перед приёмкой.',scope:'Сверь область записи с планом.',redistribute:'Проверь блокер и освободи очередь для независимого назначения.',wait:'Не повторяй тот же вызов до изменения условий.'};
function pick(m){
 m.day();
 const d=m.data,now=m.now(),rate={economy:2,balanced:3,enhanced:4}[d.mode];
 if(!rate||!d.total||d.live?.active||d.live?.hold||d.spent+reserve>Math.floor(d.total*rate/100))return null;
 const slow=d.falseAlarms>=3&&d.falseAlarms>d.useful?2:1;
 if(d.live?.at&&now-d.live.at<slow*15*60000)return null;
 const rows=[];
 for(const h of d.history.slice().reverse()){
  if(h.resolved||h.vote||h.audited||now-h.at>=1800000||!issues.includes(h.issue))continue;
  const r=[...m.rows.values()].find(x=>x.task===h.task);
  if(r?.waiting||r?.busy)continue;
  rows.push({h,r});break;
 }
 if(!rows.length){
  const limit=slow*({economy:60,balanced:30,enhanced:15}[d.mode])*60000;
  for(const r of m.rows.values()){
   if(!r.end&&!r.waiting&&!r.busy&&r.task!=='supervisor'&&r.actions>0&&r.actions!==r.lastAuditActions&&now-Math.max(r.started,r.lastAudit||0)>=limit){rows.push({r});break;}
  }
 }
 if(!rows.length)return null;
 const {r,h}=rows[0],x=h||r,issue=h?.issue||'periodic';
 const number=v=>Number.isSafeInteger(v)&&v>0?Math.min(v,99999):0;
 const sample={issue,actions:number(x.actions),failures:number(x.failures),results:number(x.results),review:!!r?.review};
 const key=hash([h?.id,r?.attempt,r?.started,sample]);
 if(d.live?.key===key)return null;
 return {key,h,r,sample,complex:['scope','claim','overlap'].includes(issue)||r?.complex===true};
}
function begin(m,p){
 if(!p||pick(m)?.key!==p.key)throw Error('Сигнал изменился');
 const d=m.data,now=m.now();
 if(p.h)p.h.audited=true;
 if(p.r){p.r.lastAudit=now;p.r.lastAuditActions=p.r.actions;}
 d.live={key:p.key,active:true,day:d.day,at:now,task:p.r?.task||p.h.task,issue:p.sample.issue,tokens:d.live?.tokens||0,count:d.live?.count||0};
 d.spent+=reserve;m.save();
}
function finish(m,p,response,allow){
 m.day();const d=m.data,l=d.live;
 if(!l?.active||l.key!==p.key)throw Error('Сигнал устарел');
 if(!Number.isSafeInteger(response?.tokens)||response.tokens<1||!['none',...Object.keys(notes)].includes(response.action))throw Error('Ответ не подтверждён');
 d.spent+=response.tokens-(d.day===l.day?reserve:0);
 l.active=false;l.tokens+=response.tokens;l.count++;
 const fresh=!p.h?.resolved&&!p.h?.vote&&!p.r?.waiting&&!p.r?.busy&&(!p.r||[...m.rows.values()].includes(p.r)&&p.r.results<=p.sample.results);
 if(allow&&fresh&&d.mode!=='local'&&d.spent<=d.total*.05&&response.action!=='none'){
  l.action=response.action;l.until=m.now()+15*60000;
 }
 if(d.spent>d.total*.05)l.hold='budget';
 m.save();
}
function interrupt(m){
 const l=m.data.live;
 if(l?.active){l.active=false;l.hold='interrupted';m.save();}
}
function current(m){
 const l=m?.data.live;
 if(!l||l.hold||m.data.mode==='local'||!Object.hasOwn(notes,l.action)||m.now()>=l.until)return null;
 return l;
}
function defer(m){
 const l=current(m);
 return l?.action==='redistribute'&&l.task!=='supervisor'?l.task:null;
}
module.exports={begin,pick,finish,interrupt,current,defer,reserve,notes};
