'use strict';
const {hash}=require('./runner-receipts.cjs');
const receipts=require('./event-receipts.cjs');
function plan({pipeline,projects,project,args}){
 const {workId,text,proof}=args;
 const state=pipeline.state(project.root);
 const work=workId&&pipeline.work(project.root,workId);
 const blocker=work?.remediationTaskId;
 let verified;
 if(proof!==undefined){
  const origin=projects.find(p=>p.id===proof?.projectId&&!p.closedAt);
  if(!origin||!work||work.status!=='active'||!blocker||proof.blocker!==blocker||!proof.id||typeof proof.id!=='string')throw Error('Сверьте проект, активное направление и ID технического блокера');
  if(proof.kind==='permission'){
   const d=pipeline.state(origin.root).decisions.find(x=>x.id===proof.id);
   if(!d||d.kind!=='permission'||!d.native||d.status!=='answered'||d.response?.action!=='accept'||d.answerDelivery?.status!=='sent'||d.toolOutcome!=='completed'||!d.permissionLink)
    throw Error('Одного согласия недостаточно. Дождитесь подтверждённого результата инструмента');
   verified={kind:'permission',projectId:origin.id,id:d.id,blocker};
  }else if(proof.kind==='task'){
   const t=pipeline.store(origin.root).task(proof.id);
   if(!t||t.status!=='done'||t.revision!==proof.revision||!Number.isInteger(t.revision))throw Error('Сверьте завершение и ревизию задачи');
   verified={kind:'task',projectId:origin.id,id:t.id,revision:t.revision,blocker};
  }else throw Error('Нужен подтверждённый исход разрешения или завершённая задача');
 }
 const guarded=!!(blocker&&work.waitForReply);
 if(!verified&&!guarded)return {};
 const id='handoff-'+hash([project.id,workId,verified||[blocker,text.trim().replace(/\s+/g,' ')]]);
 const receipt=receipts.read(pipeline.store(project.root),id);
 if(receipt||state.processed.includes(id)||state.inbox.some(x=>x.id===id))
  return {id,duplicate:true,uncertain:receipt?.status==='outcome-unknown'};
 if(verified&&!guarded)throw Error('Направление уже не ожидает эту зависимость');
 return {id,proof:verified,keepWaiting:!verified};
}
module.exports={plan};
