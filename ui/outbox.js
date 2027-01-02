// Persist before clearing either composer. Never replay a send on window startup.
const queueChat=(()=>{
 const key='project-desk.outbox.v1',active=new Set(),base=render;
 const checks=new Map();
 function schedule(item,delay=1500){
   if(checks.has(item.id)||active.has(item.id))return;
   const timer=setTimeout(()=>{
     checks.delete(item.id);
     const current=entries().find(e=>e.id===item.id);
     if(!current||current.status==='failed'||current.status==='received')return;
     transfer(current,'check',Math.min(60000,delay*2)).catch(error);
   },delay);
   checks.set(item.id,timer);
 }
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
     if(item.root!==state.project?.root||item.status!=='failed'||active.has(item.id))continue;
     const form=$(item.worker?'#worker-chat-form':'#chat-form');
     if(!form||item.worker&&item.worker!==form.dataset.worker)continue;
     const row=document.createElement('div'),label=document.createElement('span');
     row.className='outgoing-row';row.setAttribute('role','status');
     label.textContent='Не отправлено · '+item.text.slice(0,100)+(item.text.length>100?'…':'');
     const button=document.createElement('button');button.type='button';button.className='secondary';
     button.textContent='Повторить';
     button.onclick=()=>transfer(item,'retry').catch(error);
     row.append(label,button);
     form.before(row);
   }
 }
 async function transfer(item,mode,delay=1500){
   if(active.has(item.id))return;
   active.add(item.id);
   const request=check=>api('outgoingChat',item.root,item.worker,item.id,item.text,check);
   try{
     if(mode!=='check')paint();
     let result=await request(mode!=='new');
     if(result==='missing'&&mode==='retry')result=await request(false);
     item.status=result==='missing'?'failed':result;
     item.detail='';
   }catch{
     // Reconnect by querying the same ID. Never resend on a timeout.
     item.status='unknown';
   }finally{active.delete(item.id);}
   if(item.status==='received')save(item,true);
   else {
     if(entries().find(e=>e.id===item.id)?.status!==item.status)save(item);
     if(item.status!=='failed')schedule(item,delay);
   }
   if(mode!=='check'||item.status==='failed')paint();
 }
 render=function(){
   base();paint();
   for(const item of entries()){
     if(item.root!==state.project?.root||active.has(item.id))continue;
     if(item.status==='received')save(item,true);
     else if(item.status!=='failed')schedule(item,500);
   }
 };
 return (root,worker,text)=>{
   const item={root,worker,text,id:'out-'+crypto.randomUUID(),status:'pending'};
   save(item);transfer(item,'new').catch(error);
 };
})();
