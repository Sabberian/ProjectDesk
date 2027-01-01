(() => {
 const oldRender=render;
 let update=null,checking=false,fullCheckpoint=false,waitForIdle=true;
 window.desk.on('updateApplyFailed',data=>{error(Error(data.error));refreshState().catch(error);});
 const labels={budget:'Проверяем место для всех контрольных точек',importing:'Проверяем локальный пакет',checking:'Проверяем выпуск',download:'Готовим загрузку',downloading:'Загружаем установщик',backup:'Создаём полную копию',profile:'Копируем профиль',restore:'Восстанавливаем копии',verifying:'Сверяем контрольные суммы'};
 function timingHTML(timing){
  if(!timing)return '';
  const labels={wallMs:'Длительность окна',activeMs:'Выполнение',waitOnlyMs:'Только ожидание',unknownMs:'Нет классификации'},seconds=n=>(n/1000).toFixed(1)+' с';
  return '<details data-ui-detail="release-timing"><summary>Время сборки и обновления</summary><dl>'+Object.entries(labels).map(([key,label])=>'<div class="setting-row"><dt>'+label+'</dt><dd data-update-timing="'+key+'">'+esc(seconds(timing[key]))+'</dd></div>').join('')+'</dl><p class="small muted">'+(timing.association==='installer-sha256'?'Сборка связана с обновлением по SHA-256 установщика.':timing.association==='ambiguous'?'Найдено несколько сборок этого установщика; время сборки не включено.':'Нет связанной сборки в журнале этого профиля.')+' Неполные интервалы остаются неизвестными; это не измерение загрузки CPU.</p><details><summary>Данные для повторного расчёта</summary><pre class="runtime-diff">'+esc(JSON.stringify(timing.input,null,2))+'</pre></details></details>';
 }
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
     (data.local?'<p>Локальный пакет · '+esc(data.local.version)+'</p><p class="small muted">Целостность файлов проверена. Подпись издателя не проверялась; используйте пакет из доверенного источника.</p>':'')+
     (data.local?'<p class="small muted">'+(data.local.nativeResources?'Проверим место для распакованного приложения и временных файлов установки.':'В старом пакете не указан размер распаковки: заранее проверить всё место для установки невозможно.')+'</p>':'')+
     (data.local?.dataCompatibility?'<p class="small muted">Совместимый пакет. Без полной копии откат меняет только версию приложения и сохраняет текущие данные проектов.</p>':'')+
     (data.local?.dataCompatibility&&!prepared&&!data.busy?'<label class="small update-checkpoint-option"><input id="updates-full-checkpoint" type="checkbox" '+(fullCheckpoint?'checked':'')+'> Сделать полные копии проектов для восстановления прежнего состояния</label>':'')+
     (data.reservation?'<section role="status"><strong>Ожидаем завершения текущих работ</strong><p>'+esc(data.reservation.waiting.join(' · '))+'</p><button id="updates-release">Отменить ожидание</button></section>':data.supported&&!prepared&&!data.busy&&(data.local||data.available||rollback)?'<label class="small"><input type="checkbox" id="updates-reserve" '+(waitForIdle?'checked':'')+'> При подготовке дождаться текущих работ и отложить новые. После подтверждения и успешной установки продолжить только неизменённые ожидающие задания включённых очередей.</label>':'')+
     (progress?'<p role="status">'+esc(({checkpoint:'Проверяем резервную копию','source-scan':'Проверяем состав исходного проекта',source:'Сверяем исходный проект с копией'})[progress.detail]||labels[progress.phase]||'Подготовка')+(progress.project?' · '+esc(progress.project):'')+'</p>':'')+
     (progress?.total?'<progress aria-label="Ход подготовки обновления" max="'+progress.total+'" value="'+progress.done+'"></progress>':'')+
     (data.error||last?.error?'<p class="error-text">'+esc(data.error||last.error)+'</p>':'')+
     (last?.warning?'<p role="status" class="small">'+esc(last.warning)+'</p>':'')+
     (last?.state==='installed'?'<p class="saved-label">Версия '+esc(last.toVersion)+' запущена</p>':'')+
     timingHTML(last?.timing)+
     '<div class="toolbar"><button type="button" id="updates-check" '+(data.busy||prepared?'disabled':'')+'>Проверить обновления</button>'+
     (data.supported?'<button type="button" id="updates-import-local" '+(data.busy||prepared?'disabled':'')+'>Выбрать локальный пакет</button>':'')+
     (data.supported&&data.local&&!prepared?'<button type="button" class="primary" id="updates-prepare-local" '+(data.busy?'disabled':'')+'>Подготовить локальную '+esc(data.local.version)+'</button>':'')+
     (data.supported&&data.available&&!prepared?'<button type="button" class="primary" id="updates-prepare" '+(data.busy?'disabled':'')+'>Подготовить '+esc(data.latest.version)+'</button>':'')+
     (prepared?'<button type="button" class="primary" id="updates-install" '+(data.busy?'disabled':'')+'>Установить '+esc(prepared.toVersion)+'</button><button type="button" id="updates-cancel" '+(data.busy?'disabled':'')+'>Отменить подготовку</button>':'')+
     (data.supported&&!prepared&&rollback?'<button type="button" id="updates-rollback" '+(data.busy?'disabled':'')+'>Подготовить откат до '+esc(rollback.fromVersion)+'</button>':'')+'</div>'+
     (prepared?'<p class="small muted">'+(prepared.dataMode==='application'?'Профиль сохранён. Проекты остаются на месте; откат сохраняет их текущее содержимое. Для установки приложение перезапустится.':prepared.mode==='rollback'?'Старые данные откроются в независимых копиях. Проекты и профиль с поздними изменениями сохранятся.':'Копии проверены. Для установки окно и фоновая служба закроются на время обновления.')+'</p>':'')+
     '<p class="small muted">Повторные контрольные точки могут совместно хранить неизменившиеся файлы. Содержимое проверяется по хешам; восстановленные проекты получают отдельные файлы.</p>'+
     (data.latest?.notes?'<details><summary>Описание выпуска</summary><pre class="runtime-diff">'+esc(data.latest.notes)+'</pre></details>':'');
   const bind=(id,method,arg)=>{const b=panel.querySelector('#'+id);if(!b)return;b.onclick=async()=>{b.disabled=true;try{await api(method,...(Array.isArray(arg)?arg:arg?[arg]:[]));await refreshState();}catch(e){error(e);await refreshState();}finally{b.disabled=false;}};};
   const reserve=panel.querySelector('#updates-reserve');if(reserve)reserve.onchange=()=>{waitForIdle=reserve.checked;};
   bind('updates-release','updateCancel',data.reservation?.id);
   bind('updates-check','updateCheck');
   bind('updates-import-local','updateImportLocal');
   const full=panel.querySelector('#updates-full-checkpoint');if(full)full.onchange=()=>{fullCheckpoint=full.checked;draw(panel);};
   bind('updates-prepare-local','updateBegin',[fullCheckpoint?'local-full':'local',data.local?.version,waitForIdle]);
   bind('updates-prepare','updateBegin',['online',data.latest?.version,waitForIdle]);
   bind('updates-rollback','updateBegin',['rollback',rollback?.id,waitForIdle]);
   bind('updates-cancel','updateCancel',prepared?.id);
   const apply=panel.querySelector('#updates-install');
   if(apply)apply.onclick=async()=>{if(!confirm('Закрыть Project Desk и установить версию '+prepared.toVersion+'?'))return;apply.disabled=true;try{await api('updateStartApply',prepared.id);}catch(e){error(e);await refreshState();}};
 }
 async function refreshState(){if(checking)return;checking=true;try{update=await api('updateState');const panel=$('#update-panel');if(panel)draw(panel);}finally{checking=false;}}
 render=function(){oldRender();if(state.page!=='settings')return;const panel=document.createElement('section');panel.id='update-panel';panel.className='setting-box';$('#content')?.append(panel);draw(panel);if(!update)refreshState().catch(error);};
})();
