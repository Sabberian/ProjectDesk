(()=>{
 const baseRender=render;
 const pending=new Map();
 const pattern=()=>/\[[^\]\r\n]*\]\((files\/attachments\/[a-f0-9-]{36}\/[^)\r\n]+)\)/g;
 function bind(project,input){
  const form=input.closest('form'),footer=form.querySelector('.composer-footer'),worker=input.id==='worker-chat-input';if(!footer)return;
  const tray=document.createElement('div');tray.className='attachment-tray';tray.setAttribute('aria-label','Вложения сообщения');input.after(tray);
  let generation=0;
  const draft=worker?input.attachmentDraft:{get:()=>state.draft[project.id]||'',set:value=>{state.draft[project.id]=value;saveDrafts();}};
  if(!draft)return;
  const scope=input.dataset.scrollScope;
  const key=project.id+':'+(worker?'worker:'+scope:'supervisor');
  const save=value=>{draft.set(value);input.value=value;const current=document.getElementById(input.id);if(state.project?.id===project.id&&current&&current.dataset.scrollScope===scope){current.value=value;current.dispatchEvent(new Event('input',{bubbles:true}));}paint();};
  function paint(){
   const run=++generation;tray.replaceChildren();const seen=new Set();
   for(const match of input.value.matchAll(pattern())){
    let relative;try{relative=decodeURIComponent(match[1]);}catch{continue;}if(seen.has(relative))continue;seen.add(relative);
    if(seen.size>8){const note=document.createElement('p');note.textContent='В сообщении больше 8 вложений. Удалите лишние ссылки перед отправкой.';tray.append(note);break;}
    const card=document.createElement('div');card.className='attachment-card';const label=document.createElement('span');label.textContent=relative.split('/').at(-1);label.title=relative;card.append(label);
    const remove=document.createElement('button');remove.type='button';remove.className='secondary';remove.textContent='Убрать';remove.setAttribute('aria-label','Убрать из сообщения: '+label.textContent);remove.title='Убрать ссылку из сообщения. Файл останется в проекте.';
    remove.onclick=()=>{save(input.value.replace(pattern(),(whole,encoded)=>{try{return decodeURIComponent(encoded)===relative?'':whole;}catch{return whole;}}));input.focus();};card.append(remove);tray.append(card);
    api('chatAttachmentInfo',project.root,relative).then(info=>{if(run!==generation||!tray.isConnected)return;label.title=info.name+' · '+Math.ceil(info.bytes/1024)+' КБ';if(info.preview){const img=document.createElement('img');img.alt='Предпросмотр '+info.name;img.loading='lazy';img.decoding='async';img.src='projectfile://'+project.id+'/'+relative.split('/').map(encodeURIComponent).join('/');img.onerror=()=>img.remove();card.prepend(img);}}).catch(()=>{if(run===generation&&tray.isConnected){label.textContent+=' · недоступно';card.classList.add('attachment-error');}});
   }
  }
  function append(paths){if(!paths.length)return;const links=paths.map(p=>'['+p.split('/').at(-1).replace(/[\[\]]/g,'')+']('+p.split('/').map(encodeURIComponent).join('/')+')').join('\n'),prior=draft.get();save(prior+(prior&&!prior.endsWith('\n')?'\n':'')+links);}
  const button=document.createElement('button');button.type='button';button.className='secondary';button.id=worker?'worker-attach':'chat-attach';button.textContent='Прикрепить файл';button.title='Скопированные файлы и изображения можно вставить через Ctrl+V. До отправки вложение можно убрать.';
  const submit=form.querySelector('[type=submit]'),wasDisabled=!!submit?.disabled,status=document.createElement('span');status.className='small muted';status.setAttribute('role','status');footer.prepend(status);footer.prepend(button);
  input.attachmentPendingSync=()=>{const busy=(pending.get(key)||0)>0;button.disabled=busy;if(submit)submit.disabled=wasDisabled||busy;form.setAttribute('aria-busy',String(busy));status.textContent=busy?'Подготовка вложения…':'';};
  const syncPending=()=>{input.attachmentPendingSync();const current=document.getElementById(input.id);if(state.project?.id===project.id&&current!==input&&current?.dataset.scrollScope===scope)current.attachmentPendingSync?.();};
  async function attach(operation){pending.set(key,(pending.get(key)||0)+1);syncPending();try{append(await operation());}catch(e){error(e);}finally{const left=(pending.get(key)||1)-1;if(left)pending.set(key,left);else pending.delete(key);syncPending();}}
  form.addEventListener('submit',event=>{if(pending.get(key)){event.preventDefault();event.stopImmediatePropagation();syncPending();}},true);
  button.onclick=()=>attach(()=>api('chatAttachFiles',project.root));
  input.addEventListener('paste',event=>{
   const files=Array.from(event.clipboardData?.files||[]);
   if(!files.length)return;
   event.preventDefault();
   attach(async()=>{
    if(files.length+Array.from(draft.get().matchAll(pattern())).length>8)throw Error('В сообщении может быть до 8 вложений');
    for(const file of files){
     if(file.size>25*1024**2)throw Error('Файл больше 25 МБ');
     if(/^image\/(png|jpeg|webp)$/.test(file.type)&&file.size>8*1024**2)throw Error('Изображение больше 8 МБ');
    }
    for(const file of files){
     let relative=await window.desk.importPastedFile(project.root,file);
     if(!relative){
      if(file.size>8*1024**2)throw Error('Для файла больше 8 МБ используйте кнопку «Прикрепить файл»');
      const data=await new Promise((resolve,reject)=>{
       const reader=new FileReader();
       reader.onload=()=>resolve(reader.result.split(',')[1]);
       reader.onerror=()=>reject(Error('Не удалось прочитать файл из буфера'));
       reader.readAsDataURL(file);
      });
      relative=/^image\/(png|jpeg|webp)$/.test(file.type)?await api('chatAttachImage',project.root,data):await api('chatPasteBytes',project.root,file.name,data);
     }
     append([relative]);
    }
    return [];
   });
  });
  syncPending();
  const linkedPaths=()=>Array.from(input.value.matchAll(pattern()),m=>m[1]).join('\n');
  let links=linkedPaths();input.addEventListener('input',()=>{const next=linkedPaths();if(next!==links){links=next;paint();}});paint();
 }
 render=function(){baseRender();if(state.page!=='chat'||!state.project)return;for(const id of ['chat-input','worker-chat-input']){const input=document.getElementById(id);if(input)bind(state.project,input);}};
})();
