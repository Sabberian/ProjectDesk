const fs=require('node:fs'),{randomUUID}=require('node:crypto'),{atomic}=require('./store.cjs');
function begin(pipeline,root,events){
 const state=pipeline.state(root);if(state.activeDispatch)return state.activeDispatch;
 if(!events.length)throw Error('Нет событий для отправки');
 state.activeDispatch={id:randomUUID(),messageId:randomUUID(),eventIds:events.map(event=>event.id),status:'prepared',preparedAt:new Date().toISOString()};pipeline.save(root);return state.activeDispatch;
}
function sending(pipeline,root,id,threadId){
 const record=pipeline.state(root).activeDispatch;if(record?.id!==id||record.status!=='prepared'||!threadId)throw Error('Отправка уже начата или требует сверки');
 record.status='sending';record.threadId=threadId;record.sendingAt=new Date().toISOString();pipeline.save(root);
 // Older releases already skip receipt IDs. Reserve them before the external call,
 // so rollback cannot blindly replay a delivery whose outcome is unknown.
 for(const eventId of record.eventIds)require('./event-receipts.cjs').reserve(pipeline.store(root),eventId,id);
 return record;
}
function accepted(pipeline,root,id,turnId){
 const record=pipeline.state(root).activeDispatch;if(record?.id!==id||!['sending','accepted'].includes(record.status)||!turnId)throw Error('Нет соответствующей отправки');
 if(record.status==='accepted'&&record.turnId!==turnId)throw Error('Изменилась идентичность подтверждённого хода');
 if(record.status!=='accepted'){record.status='accepted';record.turnId=turnId;record.acceptedAt=new Date().toISOString();pipeline.save(root);}return record;
}
function finish(pipeline,root){
 const state=pipeline.state(root),record=state.activeDispatch;if(record?.status!=='accepted')throw Error('Отправка не подтверждена');
 const file=pipeline.store(root).resolve('.orchestrator/dispatch-receipts/'+record.id+'.json');
 if(fs.existsSync(file)){if(fs.readFileSync(file,'utf8')!==JSON.stringify(record,null,2))throw Error('Квитанция отправки изменилась');}else atomic(file,record);
 pipeline.acknowledge(root,record.eventIds.map(id=>({id})));
 delete state.activeDispatch;pipeline.save(root);return record;
}
function marker(record){return '[ProjectDesk dispatch:'+record.id+']';}
async function reconcile(client,record){
 if(record.status!=='sending'||!record.threadId)return {found:false};
 const metadata=await client.call('thread/read',{threadId:record.threadId,includeTurns:false});if(metadata.thread?.id!==record.threadId)throw Error('Codex вернул другой разговор');
 const page=await client.call('thread/turns/list',{threadId:record.threadId,limit:20,sortDirection:'desc',itemsView:'notLoaded'});
 if(!Array.isArray(page.data))throw Error('Не получена история ходов');
 for(const turn of page.data){
  const entries=await client.call('thread/items/list',{threadId:record.threadId,turnId:turn.id,limit:40,sortDirection:'asc'});if(!Array.isArray(entries.data))throw Error('Не получены сообщения хода');
  for(const entry of entries.data){if(entry.turnId!==turn.id)throw Error('Codex вернул другой ход');const item=entry.item;
   if(item?.type==='userMessage'&&(item.id===record.messageId||(item.content||[]).some(part=>typeof part.text==='string'&&part.text.includes(marker(record)))))return {found:true,turnId:turn.id,scope:'delivery-observed-in-history'};
  }
 }
 return {found:false,scope:'bounded-history-search',note:'Отсутствие совпадения не доказывает, что запрос не выполнялся. Автоматический повтор запрещён.'};
}
async function confirmAfterLoss(state,before,check){
 // A previous sending record was already inspected by drainSupervisor.
 if(before==='sending'||!['sending','accepted'].includes(state.activeDispatch?.status))return false;
 try{return await check()===true;}catch{return false;}
}
module.exports={confirmAfterLoss,begin,sending,accepted,finish,marker,reconcile};
