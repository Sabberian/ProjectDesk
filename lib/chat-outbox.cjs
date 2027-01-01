const receipts=require('./event-receipts.cjs');
const {createHash}=require('node:crypto');
function deliver({pipeline,orchestration,root,workerId,id,text,check=false,notify}){
 if(!/^out-[0-9a-f-]{36}$/.test(id)||typeof text!=='string'||!text.trim()||text.length>100000)
   throw Error('Проверьте ID и длину сообщения (до 100000 символов)');
 const store=pipeline.store(root),state=pipeline.state(root);
 if(workerId){
   const job=orchestration.job(root,workerId),key='worker-message-'+workerId+'-'+id;
   const receipt=receipts.read(store,key)||job.pendingReplyReceipts?.find(r=>r.id===key);
   if(receipt&&receipt.messageHash!==createHash('sha256').update(text.trim()).digest('hex'))
     throw Error('ID сообщения уже связан с другим текстом');
   if(check&&!receipt)return 'missing';
   if(!receipt)orchestration.reply(root,workerId,text,id);
   pipeline.enqueue(root,{id:'notify-'+workerId+'-'+id,kind:'worker_message',workerId,
     text:'Пользователь написал исполнителю '+workerId+': '+require('./chat-attachments.cjs').summary(text)+'. Учти уточнение в общем плане.'});
   return 'received';
 }
 const prior=store.messageById(id),queued=state.inbox.find(e=>e.id===id);
 if(prior&&(prior.role!=='user'||prior.text!==text)||queued&&queued.text!==text)
   throw Error('ID сообщения уже связан с другим текстом');
 const receipt=receipts.read(store,id);
 if(receipt?.status==='outcome-unknown')return 'unknown';
 if(receipt||state.processed.includes(id))return 'received';
 if(queued)return 'queued';
 if(check)return 'missing';
 if(!prior)notify(store,{id,role:'user',text,queued:true});
 pipeline.resume(root);
 pipeline.enqueue(root,{id,kind:'user',text});
 return 'queued';
}
module.exports={deliver};
