(() => {
 const oldRender=render;
 let update=null,checking=false;
 const labels={checking:'Проверяем выпуск',download:'Готовим загрузку',downloading:'Загружаем установщик',backup:'Создаём полную копию',profile:'Копируем профиль',restore:'Восстанавливаем копии',verifying:'Сверяем контрольные суммы'};
 window.desk.on('updateStatus',value=>{
   update={...update,...value};
   if(!$('#modal').open){const panel=$('#update-panel');if(panel)draw(panel);}
 });
 function draw(panel){
   const data=update;
   if(!data){panel.textContent='Состояние обновлений загружается…';return;}
   const prepared=data.jobs?.find(j=>j.state==='prepared'),last=data.jobs?.[0],rollback=data.jobs?.find(j=>j.canRollback&&j.toVersion===data.version);
   const progress=data.progress;
   panel.innerHTML='<h2>Обновления Project Desk</h2><p class="muted">Установлена версия '+esc(data.version)+'</p>'+
     (data.latest?'<p>Выпуск GitHub · '+esc(data.latest.version)+'</p>':'')+
     (progress?'<p role="status">'+esc(labels[progress.phase]||'Подготовка')+(progress.project?' · '+esc(progress.project):'')+'</p>':'')+
     (progress?.total?'<progress aria-label="Загрузка установщика" max="'+progress.total+'" value="'+progress.done+'"></progress>':'')+
     (data.error||last?.error?'<p class="error-text">'+esc(data.error||last.error)+'</p>':'')+
     (last?.state==='installed'?'<p class="saved-label">Версия '+esc(last.toVersion)+' запущена</p>':'')+
     '<div class="toolbar"><button type="button" id="updates-check" '+(data.busy||prepared?'disabled':'')+'>Проверить обновления</button>'+
     (data.supported&&data.available&&!prepared?'<button type="button" class="primary" id="updates-prepare" '+(data.busy?'disabled':'')+'>Подготовить '+esc(data.latest.version)+'</button>':'')+
     (prepared?'<button type="button" class="primary" id="updates-install" '+(data.busy?'disabled':'')+'>Установить '+esc(prepared.toVersion)+'</button><button type="button" id="updates-cancel" '+(data.busy?'disabled':'')+'>Отменить подготовку</button>':'')+
     (data.supported&&!prepared&&rollback?'<button type="button" id="updates-rollback" '+(data.busy?'disabled':'')+'>Подготовить откат до '+esc(rollback.fromVersion)+'</button>':'')+'</div>'+
     (prepared?'<p class="small muted">'+(prepared.mode==='rollback'?'Старые данные откроются в независимых копиях. Проекты и профиль с поздними изменениями сохранятся.':'Копии проверены. Для установки окно и фоновая служба закроются на время обновления.')+'</p>':'')+
     (data.latest?.notes?'<details><summary>Описание выпуска</summary><pre class="runtime-diff">'+esc(data.latest.notes)+'</pre></details>':'');
   const bind=(id,method,arg)=>{const b=panel.querySelector('#'+id);if(!b)return;b.onclick=async()=>{b.disabled=true;try{await api(method,...(arg?[arg]:[]));await refreshState();}catch(e){error(e);await refreshState();}finally{b.disabled=false;}};};
   bind('updates-check','updateCheck');
   bind('updates-prepare','updatePrepare',data.latest?.version);
   bind('updates-rollback','updateRollback',rollback?.id);
   bind('updates-cancel','updateCancel',prepared?.id);
   const apply=panel.querySelector('#updates-install');
   if(apply)apply.onclick=async()=>{if(!confirm('Закрыть Project Desk и установить версию '+prepared.toVersion+'?'))return;apply.disabled=true;try{await api('updateApply',prepared.id);}catch(e){error(e);await refreshState();}};
 }
 async function refreshState(){if(checking)return;checking=true;try{update=await api('updateState');const panel=$('#update-panel');if(panel)draw(panel);}finally{checking=false;}}
 render=function(){oldRender();if(state.page!=='settings')return;const panel=document.createElement('section');panel.id='update-panel';panel.className='setting-box';$('#content')?.append(panel);draw(panel);if(!update)refreshState().catch(error);};
})();
