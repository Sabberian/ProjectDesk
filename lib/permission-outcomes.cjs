'use strict';
const {createHash}=require('node:crypto');
function correlation(thread,turn,item){
 if(![thread,turn,item].every(x=>typeof x==='string'&&x.length>0&&x.length<256))return null;
 return createHash('sha256').update(JSON.stringify([thread,turn,item])).digest('hex');
}
function completed(decisions,session,p){
 if(p.item?.type!=='mcpToolCall')return false;
 const key=correlation(p.threadId,p.turnId,p.item.id);
 if(!key)return false;
 const outcome=p.item.status==='failed'||p.item.error||p.item.result?.isError?'failed':
   p.item.status==='completed'&&p.item.result!=null?'completed':null;
 if(!outcome)return false;
 let changed=false;
 for(const d of decisions){
  if(d.kind!=='permission'||d.session!==session||d.permissionLink!==key||d.toolOutcome)continue;
  d.toolOutcome=outcome;changed=true;
 }
 return changed;
}
function outcomes(decisions,workerId){
 return decisions.filter(d=>d.kind==='permission'&&d.native&&
  (!workerId||d.workerId===workerId)&&d.status!=='open').slice(-16).map(d=>({
   id:d.id,taskId:d.taskId,workId:d.workId,workerId:d.workerId,
   at:d.answeredAt||d.createdAt,
   response:d.status==='expired'?'expired':d.status==='answered'&&['accept','decline','cancel'].includes(d.response?.action)?d.response.action:'unknown',
   delivery:['sent','unknown','sending','manually-reconciled'].includes(d.answerDelivery?.status)?d.answerDelivery.status:'unknown',
   toolOutcome:['completed','failed'].includes(d.toolOutcome)?d.toolOutcome:'unconfirmed'
 }));
}
module.exports={correlation,completed,outcomes};
