(()=>{
 const baseRender=render,cache=new Map(),pending=new Set();
 window.desk.on('codebaseChanged',event=>{if(pending.has(event.root))return;cache.delete(event.root);if(state.page==='runtime')render();});
 async function refreshCodebase(root){if(pending.has(root))return;pending.add(root);try{cache.set(root,{value:await api('codebaseState',root)});}catch(e){cache.set(root,{error:e.message});}finally{pending.delete(root);if(state.page==='runtime')render();}}
 async function act(root,method,arg){if(pending.has(root))return;pending.add(root);if(state.page==='runtime')render();try{await api(method,root,...(arg===undefined?[]:[arg]));const id=cache.get(root)?.value?.id;for(const [other,entry]of cache)if(other!==root&&id&&entry.value?.id===id)cache.delete(other);}catch(e){error(e);}finally{pending.delete(root);await refreshCodebase(root);}}
 render=function(){baseRender();if(state.page!=='runtime')return;
  document.querySelectorAll('[data-runtime-root]').forEach(section=>{const root=section.dataset.runtimeRoot,record=cache.get(root),value=record?.value,busy=pending.has(root),box=document.createElement('section');box.className='codebase-panel';
   box.innerHTML='<h3>Общая кодовая база</h3>'+(record?.error?'<p role="alert">'+esc(record.error)+'</p>':value?'<p>'+esc(value.root)+'</p><p class="small">'+(value.detached?'Восстановленная копия: интеграция отключена':value.stale?'Общая база изменилась: обновите копию перед новой работой':'Исходная версия: '+esc(value.base.slice(0,12)))+'</p>'+(value.error?'<p role="alert">'+esc(value.error)+'</p>':'')+'<p class="small muted">Агенты работают в files/codebase. Общий репозиторий меняется только после приёмки и интеграции. Синхронизация сохраняет независимые правки; конфликтующие изменения требуют разрешения.</p>':'<p class="small muted">Подключите один Git-репозиторий к нескольким проектам. Каждый проект получит независимую копию исходников и общий контекст.</p>')+'<div class="toolbar"><button class="secondary" data-codebase-check>Проверить состояние</button>'+(record&&!record.error&&!value?'<button class="secondary" data-codebase-attach>Подключить репозиторий…</button>':'')+(value&&!value.detached?'<button class="secondary" data-codebase-sync>Обновить рабочую копию</button>':'')+'</div>'+(busy?'<p role="status">Проверяем кодовую базу…</p>':'');
   if(value?.releasePlan?.total){
    const summary=document.createElement('p');summary.setAttribute('role','status');
    summary.textContent='При смене базы пересчитано заданий — '+value.releasePlan.total+'. Требуют сверки входных файлов — '+value.releasePlan.affected+'.';
    box.append(summary);
   }
   if(value?.release){
    const text=document.createElement('p');text.setAttribute('role','status');text.textContent=value.release.message;box.append(text);
    if(value.release.status==='different'&&!value.detached){
      const select=document.createElement('button');select.className='secondary';select.textContent='Выбрать репозиторий выпуска…';
      select.onclick=()=>act(root,'codebaseSync','release');box.append(select);
    }
   }
   if(value&&!value.detached){const goals=section.querySelectorAll('[data-diff][data-codebase-eligible="yes"]');for(const goal of goals){const workId=goal.dataset.diff.split(':')[1],button=document.createElement('button');button.className='secondary';button.textContent='Подготовить интеграцию в общую базу';button.onclick=()=>act(root,'codebasePropose',workId);button.disabled=busy;goal.parentElement.append(button);}
    for(const proposal of value.proposals){const row=document.createElement('div');row.className='runtime-workspace';const title=document.createElement('span');title.textContent=({prepared:'Готово к интеграции',integrated:'Интегрировано',stale:'Устарело: нужна новая приёмка'}[proposal.status]||proposal.status)+' · '+proposal.files+' файлов'+(proposal.status==='integrated'&&proposal.transfer?.requiresCombinedTest?' · Точные файлы перенесены, совместный результат требует проверки':'');row.append(title);if(proposal.status==='prepared'){const button=document.createElement('button');button.className='secondary';button.textContent='Интегрировать';button.disabled=busy;button.onclick=()=>act(root,'codebaseIntegrate',proposal.id);row.append(button);}box.append(row);}
   }
   box.querySelector('[data-codebase-check]').onclick=()=>refreshCodebase(root);box.querySelector('[data-codebase-attach]')?.addEventListener('click',()=>act(root,'codebaseAttach'));box.querySelector('[data-codebase-sync]')?.addEventListener('click',()=>act(root,'codebaseSync'));box.querySelectorAll('button').forEach(button=>button.disabled=busy);(section.querySelector('[data-expand^="rules-"]')||section).append(box);
   // Read only once on entry; explicit refresh avoids spawning Git on every UI poll.
   if(!record&&!busy)queueMicrotask(()=>refreshCodebase(root));
  });
 };
})();
