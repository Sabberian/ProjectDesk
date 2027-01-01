'use strict';
// A display warning alone says nothing about whether a worker is still running.
function signal(value){
 if(!value)return null;
 const codes=[value.codexErrorInfo,value.code,value.status];
 if(codes.some(code=>['content_filter','contentFilter','responseBlocked','content_policy_violation'].includes(code)))return 'blocked';
 if(codes.some(code=>['hidden','redacted'].includes(code))||value.redacted===true||value.hidden===true)return 'hidden';
 const msg=String(value.message||value.text||value.delta||'').trim();
 if(/^(?:этот контент нельзя показать|this content (?:cannot|can't) be (?:shown|displayed))\b/iu.test(msg)||/^этот контент нельзя показать(?:[.!]|\s|$)/iu.test(msg))return 'hidden';
 return null;
}
function update(job,{display,phase,tool,outcome,at=new Date().toISOString()}){
 const prior=job.turnHealth?.attemptId===job.attemptId?job.turnHealth:null;
 const health=job.turnHealth={attemptId:job.attemptId,at,phase:phase||prior?.phase||'unknown',
  display:[prior?.display,display].includes('blocked')?'blocked':prior?.display==='hidden'?'hidden':display||prior?.display||'unknown',
  ...(!phase&&prior?.interruption?{interruption:prior.interruption}:{}),lastAction:prior?.lastAction||null};
 if(tool&&/^[a-zA-Z0-9._-]{1,90}$/.test(tool))health.lastAction={at,tool,outcome};
 return health;
}
function evidence(job,proposals=[],runs=[]){
 const proposal=proposals.findLast(x=>x.workerId===job.id&&x.workId===job.workId&&x.status==='staged'&&/^[a-f0-9]{40,64}$/.test(x.commit));
 const run=runs.find(x=>x.workerId===job.id&&x.workId===job.workId&&x.id===job.reviewId&&x.status==='submitted');
 const receipt=run?.evidence?.find(x=>x.kind==='execution'&&/^[a-f0-9-]{36}$/.test(x.receiptId))?.receiptId;
 const parts=[];
 if(proposal)parts.push('сохранён снимок '+proposal.commit.slice(0,12));
 if(run&&['pass','changes','blocked'].includes(run.verdict))parts.push('ревью '+run.verdict+' '+run.id.slice(0,8));
 if(receipt)parts.push('запись запуска '+receipt.slice(0,8));
 return parts.join(' · ');
}
function interrupted(job,agent,error){
 if(!job||!job.attemptId||agent?.boundAttempt&&agent.boundAttempt!==job.attemptId)return;
 const h=job.turnHealth?.attemptId===job.attemptId?job.turnHealth:null;
 if(['lost','stopped','completed','failed'].includes(h?.phase))return;
 const intentional=!!(agent?.stopRequested||agent?.resetting||job.cancellation);
 const transport=error?.code==='CODEX_RPC_TIMEOUT'||/^Codex завершился \((?:null|-?\d+)\)$|^Соединение Codex закрыто$/.test(error?.message);
 const stage=agent?.turnId||h?.phase==='working'?'running':agent?.sentTurn?'dispatch':agent?.busy?'preflight':'connect';
 const state=update(job,{phase:intentional?'stopped':transport?'lost':'failed'});
 state.interruption={stage,reason:intentional?'requested':error?.code==='CODEX_RPC_TIMEOUT'?'timeout':transport?'transport':'rejected'};
 return state;
}
function report(job,history=''){
 const h=job.turnHealth;
 if(!h||h.attemptId!==job.attemptId)return history?{at:job.updatedAt||job.createdAt,workerId:job.id,phase:'unknown',display:'unknown',summary:history}:null;
 const phase=({starting:'подключение',retry:'повтор подключения до отправки',dispatch:'ожидается подтверждение начала хода',working:'выполняется',completed:'ход завершён',stopped:'остановлено по команде',lost:'соединение прервано, требуется сверка',failed:'ход не завершён',unknown:'исход не подтверждён'})[h.phase]||'нет данных';
 const response=({hidden:'вывод скрыт',blocked:'провайдер отклонил ответ',visible:'сообщение получено'})[h.display]||'состояние ответа неизвестно';
 const stage=({connect:'подключение',preflight:'до отправки',dispatch:'отправлено без подтверждения',running:'ход начался'})[h.interruption?.stage];
 const cause=({requested:'по команде',timeout:'истекло время ожидания',transport:'разрыв связи',rejected:'запрос не завершён'})[h.interruption?.reason];
 return {...(stage?{interruption:h.interruption}:{}),at:h.at,attemptId:h.attemptId,workerId:job.id,phase:h.phase,display:h.display,lastAction:h.lastAction,
   summary:phase+(stage?' ('+stage+', '+cause+')':'')+' · '+response+(history?' · '+history:'')+(h.lastAction?' · '+h.lastAction.tool+(h.lastAction.outcome==='ok'?' выполнено':h.lastAction.outcome==='failed'?' вернул ошибку':' без подтверждения'):'')};
}
function retryBeforeTurn(error,agent,job,attemptId,retries){
 return retries===0&&!!job&&job.status==='starting'&&job.attemptId===attemptId&&!!attemptId&&!job.cancellation&&
  !agent?.stopRequested&&!agent?.resetting&&!agent?.turnId&&!agent?.busy&&!agent?.sentTurn&&
  /^Codex завершился \((?:null|-?\d+)\)$|^Соединение Codex закрыто$/.test(error?.message);
}
function retryBlock(job,agent,team,messages,history){
 if(history)return 'Результат сохранён: '+history;
 if(job.turnHealth?.display==='blocked'||job.turnHealth?.display==='hidden')return 'Сначала сверьте исход ответа платформы';
 const child=agent?.client?.child;
 if(child?.pid&&child.exitCode==null&&child.signalCode==null)return 'Нет подтверждения выхода предыдущего процесса';
 if(!team.some(j=>j===job)||team.some(j=>j.id!==job.id&&j.taskId===job.taskId&&['queued','starting','running','cancelling'].includes(j.status)))return 'Нужна сверка назначений по задаче';
 if(messages.some(m=>m.role==='assistant'&&(!job.updatedAt||!Number.isFinite(Date.parse(m.createdAt))||Date.parse(m.createdAt)>=Date.parse(job.updatedAt))))return 'Уже есть ответ исполнителя, сверьте журнал';
 return null;
}
module.exports={retryBlock,interrupted,signal,update,report,retryBeforeTurn,evidence};
