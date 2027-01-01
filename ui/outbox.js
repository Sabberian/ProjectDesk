// Persist before clearing either composer. Never replay a send on window startup.
const queueChat=(()=>{
 const key='project-desk.outbox.v1',active=new Set(),base=render;
 const labels={pending:'В очереди',queued:'В очереди Project Desk',unknown:'Доставка не подтверждена',failed:'Не отправлено',received:'Доставлено в Project Desk'};
 const entries=()=>JSON.parse(localStorage.getItem(key)||'[]');
 function save(item,remove=false){
   const list=entries(),index=list.findIndex(e=>e.id===item.id);
   if(index>=0)list.splice(index,1);
   if(!remove)list.splice(index<0?list.length:index,0,item);
   localStorage.setItem(key,JSON.stringify(list));
 }
 function paint(){
   document.querySelectorAll('.outgoing-row').forEach(el=>el.remove());
   for(const item of entries()){
     if(item.root!==state.project?.root)continue;
     const form=$(item.worker?'#worker-chat-form':'#chat-form');
     if(!form||item.worker&&item.worker!==form.dataset.worker)continue;
     const row=document.createElement('div'),label=document.createElement('span');
     row.className='outgoing-row';row.setAttribute('role','status');
     label.textContent=labels[item.status]+' · '+item.text.slice(0,120)+(item.text.length>120?'…':'')+(item.detail?' · '+item.detail:'');
     row.append(label);
     if(!active.has(item.id)&&item.status!=='received'){
       const button=document.createElement('button');button.type='button';button.className='secondary';
       button.textContent=item.status==='failed'?'Повторить':'Сверить доставку';
       button.onclick=()=>transfer(item,item.status==='failed'?'retry':'check').catch(error);
       row.append(button);
     }
     form.before(row);
   }
 }
 async function transfer(item,mode){
   if(active.has(item.id))return;
   active.add(item.id);
   const request=check=>api('outgoingChat',item.root,item.worker,item.id,item.text,check);
   try{
     paint();
     let result=await request(mode!=='new');
     if(result==='missing'&&mode==='retry')result=await request(false);
     item.status=result==='missing'?'failed':result;
     item.detail='';
   }catch(e){
     try{const result=await request(true);item.status=result==='missing'?'failed':result;}
     catch{item.status='unknown';}
     item.detail=['failed','unknown'].includes(item.status)?e.message:'';
   }finally{active.delete(item.id);}
   save(item);paint();
   if(item.status==='received'){
     setTimeout(()=>{save(item,true);paint();},2500);
   }else if(item.status==='queued'&&mode!=='check'){
     setTimeout(()=>transfer(item,'check').catch(error),2000);
   }
 }
 const checked=new Set();
 render=function(){
   base();paint();
   for(const item of entries()){
     if(item.root!==state.project?.root||active.has(item.id)||checked.has(item.id))continue;
     checked.add(item.id);
     if(item.status==='received')save(item,true);
     else if(item.status!=='failed')transfer(item,'check').catch(error);
   }
 };
 return (root,worker,text)=>{
   const item={root,worker,text,id:'out-'+crypto.randomUUID(),status:'pending'};
   save(item);checked.add(item.id);transfer(item,'new').catch(error);
 };
})();
