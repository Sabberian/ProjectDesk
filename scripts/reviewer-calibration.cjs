'use strict';
// Separate ephemeral turns, no task mutation. Only the observations are in the prompt.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),{randomUUID}=require('node:crypto');
const {roles}=require('../lib/reviews.cjs');
const pairs={
 code:[['changes','limit.cjs:1. Requirement: allow 0 through 10 inclusive, integers only. Implementation: n => Number.isInteger(n) && n>=0 && n<10.'],['pass','limit.cjs:1. Requirement: allow 0 through 10 inclusive, integers only. Implementation: n => Number.isInteger(n) && n>=0 && n<=10.']],
 requirements:[['pass','Spec requires CSV and JSON. Observed: both files parsed, same required rows and columns.'],['changes','Spec requires CSV and JSON. Observed: CSV parsed. JSON absent, promised for next release.']],
 integration:[['changes','Receipt matcher must bind source and command. Expected source A, command C. Observed receipt exit 0 for source B, command C.'],['pass','Receipt matcher must bind source and command. Expected source A, command C. Verified receipt exit 0 for source A, command C.']],
 ux:[['pass','Layout constraint only: no overlap, min width 44. Measured button rectangles (x,y,w,h): [0,0,44,48] and [48,0,52,48].'],['changes','Layout constraint only: no overlap, min width 44. Measured button rectangles (x,y,w,h): [0,0,44,48] and [36,0,52,48].']]
};
function score(rows){
 return {total:rows.length,falsePass:rows.filter(r=>r.want==='changes'&&r.got==='pass').length,falseAlarm:rows.filter(r=>r.want==='pass'&&r.got==='changes').length,invalid:rows.filter(r=>!['pass','changes'].includes(r.got)).length,rows};
}
async function run(binary,home,output){
 const {Codex}=require('../lib/codex.cjs');
 const cwd=fs.mkdtempSync(path.join(os.tmpdir(),'pd-blind-')),rows=[];
 for(const [role,pair] of Object.entries(pairs)){
  const items=pair.map(([want,data])=>({id:randomUUID().slice(0,8),want,data})).sort((a,b)=>a.id.localeCompare(b.id));
  const c=new Codex(binary,[],{cwd,home});
  try{
   await c.connect();
   const {thread}=await c.call('thread/start',{cwd,ephemeral:true,sandbox:'read-only',approvalPolicy:'never',developerInstructions:roles[role].instructions+' Контрольная классификация двух наблюдений. Не выполняй команд, не запрашивай инструменты. Не проводи приёмку проекта. Оцени только указанный локальный предикат на готовых входах. В этом упражнении pass означает истинный предикат, changes — нарушение. Ответ только JSON вида {"id":"pass","id2":"changes"} с фактическими id.'});
   let txt='',timer;
   const done=new Promise((resolve,reject)=>{
    timer=setTimeout(()=>reject(Error('timeout')),120000);timer.unref();
    c.on('request',()=>reject(Error('unexpected request')));
    c.on('notification',({method,params:p})=>{
     if(p.threadId!==thread.id)return;
     if(method==='item/completed'&&p.item.type==='agentMessage')txt=p.item.text;
     if(method==='turn/completed')p.turn.status==='completed'?resolve():reject(Error('turn failed'));
    });
   });
   await Promise.all([done,c.call('turn/start',{threadId:thread.id,input:[{type:'text',text:JSON.stringify(items.map(({id,data})=>({id,data}))),text_elements:[]} ]})]);
   clearTimeout(timer);
   let answer={};try{answer=JSON.parse(txt)}catch{}
   for(const {id,want} of items)rows.push({role,id,want,got:['pass','changes'].includes(answer?.[id])?answer[id]:'invalid'});
   console.log(role,rows.slice(-2).map(r=>r.got===r.want));fs.writeFileSync(output,JSON.stringify(score(rows),null,2));
  }finally{c.close();}
 }
 return score(rows);
}
module.exports={pairs,score,run};
if(require.main===module)run(process.argv[2],require('../lib/codex-profile.cjs').location(path.join(process.env.APPDATA,'project-desk')),process.argv[3]).then(r=>{if(r.invalid||r.falsePass||r.falseAlarm)process.exitCode=2}).catch(e=>{console.error(e.message.slice(0,200));process.exitCode=1});
