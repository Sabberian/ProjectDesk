(() => {
  const oldRender=render,oldContent=content,oldNavigate=navigate;
  const tabs={plan:'План',requests:'Решения',report:'Итоги'};
  const priority={urgent:'Срочно',high:'Высокий',normal:'Обычный',low:'Низкий'};
  let day=null,tab='plan',issue='',route=null,loading=false,approving=false;
  const selected=new Map();
  const key=row=>row.projectId+':'+row.taskId;
  const current=()=>state.page==='day';
  const primary=()=>state.page==='chat'&&state.project?.root===state.coordinator?.root;
  const dateLabel=date=>date?new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'long',weekday:'long'}).format(new Date(date+'T12:00:00')):'';
  const empty=(title,body)=>'<div class="day-empty"><h3>'+esc(title)+'</h3><p>'+esc(body)+'</p></div>';
  const q=()=>day?.quota?.enabled?(day.quota.available?(day.quota.low?'Остановка по лимиту':'Осталось '+day.quota.remaining+'% квоты'):'Лимиты не подтверждены'):'Ограничитель выключен';

  async function load(redraw=true){
    if(loading||!state.coordinator)return;
    loading=true;
    try{
      const next=await api('dayState'),changed=JSON.stringify(day)!==JSON.stringify(next);
      if(day?.date&&day.date!==next.date)selected.clear();
      day=next;issue='';
      const available=new Map(day.suggestions.map(t=>[key(t),t.revision]));
      for(const [id,row] of selected)if(available.get(id)!==row.revision)selected.delete(id);
      if(redraw&&changed&&(current()||primary())&&!$('#modal').open&&!approving)requestLiveRender();
    }catch(e){issue=e.message;if(current()&&redraw)requestLiveRender();}
    finally{loading=false;}
  }

  navigate=async function(page,project=state.project,ticket=++navigationVersion){
    await oldNavigate(page,project,ticket);
    if(page==='day'&&ticket===navigationVersion)await load();
  };

  function plans(){
    const unavailable=day.quota.enabled&&(!day.quota.available||day.quota.low);
    const candidates=day.suggestions.map(t=>'<label class="day-task"><input type="checkbox" data-day-task="'+esc(key(t))+'" '+(selected.has(key(t))?'checked':'')+'><span class="day-task-text"><strong>'+esc(t.title)+'</strong><small>'+esc(t.project)+'</small></span><span class="day-priority" data-level="'+esc(t.priority)+'">'+esc(priority[t.priority]||t.priority)+'</span></label>').join('');
    return '<section class="day-card"><h2>Готовы к работе</h2><p class="day-muted">Проверьте список и отметьте задачи, которые нужно передать супервизорам.</p>'+
      (candidates?'<div class="day-list">'+candidates+'</div><div class="day-actions"><span id="day-selection" role="status">Выбрано: '+selected.size+'</span><button class="primary" type="button" id="day-approve" '+(!selected.size||unavailable||approving?'disabled':'')+'>'+(approving?'Отправляем…':'Утвердить выбранное')+'</button></div>':empty('Готовых задач пока нет','Новые задачи появятся здесь после выполнения зависимостей и утверждения плана проекта.'))+
      (unavailable?'<p class="day-muted" role="status">'+esc(q())+'</p>':'')+'</section>'+
      (day.applied.length?'<section class="day-card"><h2>Передача супервизорам</h2>'+day.applied.map(t=>'<div class="day-line"><span><strong>'+esc(t.title)+'</strong><small>'+esc(t.project)+'</small></span><span class="day-muted">'+(t.status==='sent'?'Передано':'Ожидает подтверждения')+'</span></div>').join('')+'</section>':'')+
      (day.blockedCount?'<section class="day-card"><details><summary>Ждут условий · '+day.blockedCount+'</summary>'+day.blocked.map(t=>'<div class="day-line"><span><strong>'+esc(t.title)+'</strong><small>'+esc(t.project+' · '+t.reason)+'</small></span></div>').join('')+'</details></section>':'');
  }

  function requests(){
    return '<section class="day-card"><h2>Нужно ваше решение</h2>'+
       (day.requests.length?day.requests.map(r=>'<div class="day-line"><span><strong>'+esc(r.question||'Запрос агента')+'</strong><small>'+esc(r.project)+'</small></span><button type="button" data-open-request="'+esc(r.id)+'">Открыть</button></div>').join(''):empty('Запросов пока нет','Если агенту понадобится ответ, ссылка на карточку появится здесь.'))+'</section>';
  }

  function report(){
    return '<section class="day-card"><h2>Принятые результаты</h2>'+
      (day.results.length?day.results.map(r=>'<div class="day-line"><span><strong>'+esc(r.title)+'</strong><small>'+esc(r.project+' · '+(r.summary||''))+'</small></span><button type="button" data-result-project="'+esc(r.projectId)+'">К результатам</button></div>').join(''):empty('Сегодня ещё нет принятых результатов','Результаты появятся после приёмки супервизором.'))+'</section>'+
      '<section class="day-card"><h2>Завершённые задачи</h2>'+
      (day.completed.length?day.completed.map(r=>'<div class="day-line"><span><strong>'+esc(r.title)+'</strong><small>'+esc(r.project)+'</small></span><button type="button" data-task-link="'+esc(r.projectId+':'+r.taskId)+'">Открыть</button></div>').join(''):empty('Нет задач, отмеченных готовыми сегодня',''))+'</section>'+
      (day.suggestions.length?'<section class="day-card"><h2>Кандидаты на следующий план</h2>'+day.suggestions.slice(0,5).map(r=>'<div class="day-line"><span><strong>'+esc(r.title)+'</strong><small>'+esc(r.project)+'</small></span></div>').join('')+'</section>':'')+(day.blockedCount?'<section class="day-card"><h2>Препятствия</h2>'+day.blocked.slice(0,8).map(t=>'<div class="day-line"><span><strong>'+esc(t.title)+'</strong><small>'+esc(t.project+' · '+t.reason)+'</small></span></div>').join('')+'</section>':'')+requests();
  }

  content=function(){
    if(!current())return oldContent();
    return '<div class="day-space"><header class="day-header"><div><p class="day-date">'+esc(dateLabel(day?.date))+'</p><h1>Рабочий день</h1><p>План, решения и результаты по всем проектам.</p></div><div class="toolbar"><button id="day-reload" type="button">Обновить</button><button id="day-options" type="button">Уведомления</button></div></header>'+
      (issue?'<p class="error-text" role="alert">'+esc(issue)+'</p>':'')+
      (!day?'<p role="status">Загружаем рабочий день…</p>':'<div class="day-tabs" aria-label="Рабочий день">'+Object.entries(tabs).map(([id,name])=>'<button type="button" data-day-tab="'+id+'" aria-pressed="'+(tab===id)+'">'+name+(id==='requests'&&day.requests.length?' · '+day.requests.length:'')+'</button>').join('')+'<span class="day-quota">'+esc(q())+'</span></div>'+
      (tab==='plan'?plans():tab==='requests'?requests():report()))+'</div>';
  };

  async function focusRequest(id){
    await navigate('requests',state.coordinator);
    for(let attempt=0;attempt<24;attempt++){
      if(state.page!=='requests')return;
      const item=[...document.querySelectorAll('[data-decision]')].find(el=>el.dataset.decision===id);
      if(item){item.scrollIntoView({block:'center'});item.tabIndex=-1;item.focus({preventScroll:true});item.classList.add('day-focused-request');return;}
      await new Promise(resolve=>setTimeout(resolve,125));
    }
    toast('Запрос уже обработан или недоступен');
  }

  async function followRoute(){
    if(!route||!state.coordinator||!state.project)return;
    const destination=route;route=null;
    if(destination.request)return focusRequest(destination.request);
    tab=destination.tab==='report'?'report':'plan';
    return navigate('day',state.coordinator);
  }

  function settingsDialog(){
    const options=day?.options;if(!options)return;
    formModal('Уведомления Windows','<label class="day-setting-check"><input type="checkbox" name="notifications" '+(options.notifications?'checked':'')+'> План, запросы и итоги</label><div class="form-row"><label>Утренний план<input type="time" name="morning" value="'+esc(options.morning)+'" required></label><label>Вечерний итог<input type="time" name="evening" value="'+esc(options.evening)+'" required></label></div><p class="day-muted">Время берётся из настроек Windows. Фоновая служба должна быть запущена.</p>',async form=>{
      day.options=await api('daySettings',{notifications:form.has('notifications'),morning:form.get('morning'),evening:form.get('evening')});
      toast('Уведомления настроены');
    });
  }

  function bindDay(){
    on('#day-reload','click',()=>load());
    on('#day-options','click',settingsDialog);
    on('[data-day-tab]','click',(_e,b)=>{tab=b.dataset.dayTab;render();document.querySelector('[data-day-tab="'+tab+'"]')?.focus();});
    on('[data-day-task]','change',(_e,input)=>{
      const row=day.suggestions.find(t=>key(t)===input.dataset.dayTask);
      if(input.checked)selected.set(key(row),row);else selected.delete(key(row));
      $('#day-selection').textContent='Выбрано: '+selected.size;
      $('#day-approve').disabled=!selected.size||approving||(day.quota.enabled&&(!day.quota.available||day.quota.low));
    });
    on('#day-approve','click',async()=>{
      approving=true;render();
      try{day=await api('dayApprove',{date:day.date,items:[...selected.values()].map(({projectId,taskId,revision})=>({projectId,taskId,revision}))});selected.clear();toast('Задачи переданы супервизорам');}
      catch(e){error(e);await load(false);}
      finally{approving=false;if(current())render();}
    });
    on('[data-open-request]','click',(_e,b)=>focusRequest(b.dataset.openRequest));
    on('[data-result-project]','click',(_e,b)=>navigate('results',state.projects.find(p=>p.id===b.dataset.resultProject)));
    on('[data-task-link]','click',async(_e,b)=>{
      const [projectId,id]=b.dataset.taskLink.split(':');
      await navigate('board',state.projects.find(p=>p.id===projectId));
      const task=state.snapshot.tasks.find(t=>t.id===id);if(task)taskDialog(task);
    });
  }

  render=function(){
    oldRender();if(!state.coordinator)return;
    const nav=document.createElement('button');nav.id='day-nav';nav.className='nav'+(current()?' active':'');
    nav.title='Рабочий день';nav.innerHTML='<span class="symbol" aria-hidden="true">◷</span>Рабочий день';
    nav.onclick=()=>navigate('day',state.coordinator).catch(error);
    $('#global-orchestrator-nav')?.after(nav);
    if(current()){const crumb=$('.breadcrumbs strong');if(crumb)crumb.textContent='Рабочий день';bindDay();}
    if(primary()){
      const entry=document.createElement('button');entry.id='day-chat-entry';entry.type='button';
      entry.innerHTML='<span class="day-entry-icon" aria-hidden="true">◷</span><span><strong>Рабочий день</strong><small>'+esc(day?'К планированию · '+day.suggestions.length+'   /   Решения · '+day.requests.length:'План, решения и итоги')+'</small></span><span aria-hidden="true">›</span>';
      entry.onclick=()=>navigate('day',state.coordinator).catch(error);
      const top=$('.orchestration-tabs');if(top)top.after(entry);
    }
    if(route)queueMicrotask(()=>followRoute().catch(error));
  };
  window.desk.on('deskRoute',value=>{route=value;followRoute().catch(error);});
  const poll=()=>{if(current()||primary())load();};
  setTimeout(poll,800);
  setInterval(poll,5000);
})();
