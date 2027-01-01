/* Persistent execution state, without a model request or agent startup. */
(()=>{
 const baseRender=render,baseContent=content;let value=null,loading=false,pending=false,timer=null;
 const statusNames={planned:'Запланировано',queued:'В очереди',starting:'Запускается',running:'Выполняется',waiting:'Ожидает продолжения',paused:'На паузе',blocked:'Заблокировано',failed:'Ошибка',done:'Готово',cancelled:'Отменено',superseded:'Заменено'};
 const filter={query:'',projectId:'',status:'',offset:0,limit:100};
 function invalidate(){
   value=null;
   const panel=$('#task-status-results');
   if(!panel)return;
   panel.replaceChildren();
   panel.setAttribute('aria-busy','true');
   $('#task-status-freshness').textContent='Обновляем список задач…';
   $('#task-status-next').disabled=$('#task-status-back').disabled=true;
   $('#task-status-reset').disabled=!(filter.query||filter.status||filter.projectId||filter.offset);
 }
 async function load(){if(state.page!=='task-status'||document.hidden)return;if(loading){pending=true;return;}loading=true;const request=JSON.stringify(filter);
  try{const next=await api('taskOverview',{...filter});if(request===JSON.stringify(filter)){if(filter.offset && filter.offset>=next.total && !next.errors?.length){
     filter.offset=Math.max(0,Math.floor((next.total-1)/filter.limit)*filter.limit);
     pending=true;invalidate();
   }else{value=next;paint();}}else pending=true;}
  catch(e){
   if(request!==JSON.stringify(filter))return;
   $('#task-status-results')?.removeAttribute('aria-busy');
   const line=$('#task-status-freshness');
   if(line)line.textContent=(value?'Показан предыдущий результат. ':'')+'Не удалось обновить задачи. '+e.message+' Нажмите «Обновить».';
  }
  finally{loading=false;if(pending){pending=false;load();}}
 }
 function paint(){const panel=$('#task-status-results');if(!panel||!value)return;if(hasActiveSelection(panel)){requestLiveRender();return;}
  panel.removeAttribute('aria-busy');
  $('#task-status-reset').disabled=!(filter.query||filter.status||filter.projectId||filter.offset);
  $('#task-status-freshness').textContent='Состояние службы на '+new Date(value.sampledAt).toLocaleTimeString('ru-RU')+' · задач '+value.total+(value.errors?.length?' · Недоступны проекты: '+value.errors.map(e=>e.project).join(', '):'');
  panel.innerHTML=value.rows.map(t=>'<article class="task-status-row"><div><button class="task-status-title" data-status-task="'+esc(t.id)+'" data-status-project="'+esc(t.projectId)+'">'+esc(t.title)+'</button><p class="small muted">'+esc(t.project)+(t.closed?' · проект закрыт':'')+'</p></div><div><span class="badge">'+esc(t.label)+'</span><p>'+esc(t.reason)+'</p>'+(t.quiet?'<p class="error-text">Давно нет событий; выполнение не перезапускалось</p>':'')+'<p class="small muted">'+esc(t.nextAction)+'</p></div></article>').join('')||'<p class="muted">'+(value.errors?.length?'Часть проектов недоступна. Обновите список.':filter.query||filter.status||filter.projectId?'Совпадений нет. Измените условия или сбросьте фильтры.':'В проектах пока нет задач.')+'</p>';
  panel.querySelectorAll('[data-status-task]').forEach(b=>b.onclick=async()=>{try{const p=state.projects.find(p=>p.id===b.dataset.statusProject);if(!p)throw Error('Проект недоступен');await navigate('board',p);const t=state.snapshot.tasks.find(t=>t.id===b.dataset.statusTask);if(t)taskDialog(t);}catch(e){error(e);}});
  $('#task-status-back').disabled=filter.offset===0;$('#task-status-next').disabled=filter.offset+filter.limit>=value.total;
 }
 content=function(){if(state.page!=='task-status')return baseContent();return heading('Все задачи','Состояние задач, причины ожидания и следующие шаги.','<button id="task-status-reset" class="secondary">Сбросить фильтры</button><button id="task-status-refresh">Обновить</button>')+'<div class="task-status-filters"><label>Поиск<input id="task-status-query" value="'+esc(filter.query)+'" placeholder="Задача, проект или причина"></label><label>Проект<select id="task-status-project">'+options({'':'Все проекты',...Object.fromEntries(state.projects.map(p=>[p.id,p.name]))},filter.projectId)+'</select></label><label>Состояние<select id="task-status-filter">'+options({'':'Все состояния',...statusNames},filter.status)+'</select></label></div><p id="task-status-freshness" class="small muted" role="status">Читаем состояние…</p><div id="task-status-results"></div><div class="toolbar"><button id="task-status-back">Назад</button><button id="task-status-next">Далее</button></div>';};
 render=function(){baseRender();const nav=document.createElement('button');nav.id='task-status-nav';nav.className='nav '+(state.page==='task-status'?'active':'');nav.innerHTML='<span class="symbol" aria-hidden="true">☷</span>Все задачи';nav.title='Все задачи';nav.setAttribute('aria-label','Все задачи');nav.onclick=()=>navigate('task-status',state.coordinator).then(load).catch(error);($('#runtime-nav')||$('#requests-nav'))?.after(nav);
  if(state.page!=='task-status')return;$('.breadcrumbs strong').textContent='Все задачи';
  const change=(key,value)=>{filter[key]=value;filter.offset=0;invalidate();clearTimeout(timer);timer=setTimeout(load,key==='query'?250:0);};
  $('#task-status-query').oninput=e=>change('query',e.target.value);$('#task-status-project').onchange=e=>change('projectId',e.target.value);$('#task-status-filter').onchange=e=>change('status',e.target.value);
  $('#task-status-reset').onclick=()=>{
    clearTimeout(timer);
    Object.assign(filter,{query:'',projectId:'',status:'',offset:0});
    $('#task-status-query').value=$('#task-status-project').value=$('#task-status-filter').value='';
    invalidate();load();$('#task-status-query').focus();
  };
  $('#task-status-back').onclick=()=>{filter.offset=Math.max(0,filter.offset-filter.limit);invalidate();load();};$('#task-status-next').onclick=()=>{filter.offset+=filter.limit;invalidate();load();};$('#task-status-refresh').onclick=load;if(value)paint();else invalidate();load();
 };
 setInterval(load,5000);
})();
