/* Runtime controls are projections of service state; they do not start old work by polling. */
(()=>{const baseRender=render,baseContent=content;let data=null,service={connected:true},loading=false,signature='';const priority={1:'Низкий',2:'Обычный',3:'Высокий',4:'Срочный'};
 let draft=null,budgetDraft=null;
 const expanded=new Set();
 function budgetPanel(m){
   const value=budgetDraft??m.workerBudgetMB??0;
   return '<section class="runtime-service worker-cap"><h2>Память исполнителей</h2>'+
    '<p id="reserved-memory">Зарезервировано '+m.reservedMB+' МиБ'+(m.workerBudgetMB?' из '+m.workerBudgetMB+' МиБ':' · без общего лимита')+'</p>'+
    '<form id="worker-budget"><label for="worker-mb">Бюджет на все проекты, МиБ</label>'+
    '<div class="toolbar"><input id="worker-mb" type="number" min="128" max="'+m.totalMB+'" step="1" placeholder="Без лимита" value="'+(value||'')+'">'+
    '<button>Сохранить</button></div><p class="small muted">Например, 4096 МиБ — это 4 ГиБ. Очистите поле, чтобы снять лимит.</p></form>'+
    '<p>Задачи сверх бюджета ждут в очереди. Реальный расход памяти может быть выше заявки.</p></section>';
 }
 function memoryPanel(m){
   if(!m)return '';
   const value=draft??m.floorMB;
   const attrs=' min="'+m.min+'" max="'+m.max+'" step="1" value="'+value+'"';
   return budgetPanel(m)+'<details class="runtime-service runtime-more" data-expand="reserve" '+(expanded.has('reserve')?'open':'')+'><summary>Минимум свободной ОЗУ · '+m.floorMB+' МиБ</summary>'+
     '<p id="ram-available">Доступно '+m.freeMB+' из '+m.totalMB+' МиБ</p>'+
     '<form id="ram-form"><label for="ram-slider">Минимум свободной ОЗУ перед запуском</label>'+
     '<input id="ram-slider" type="range"'+attrs+'>'+
     '<div class="toolbar"><label for="ram-number">Порог в МиБ</label><input id="ram-number" type="number" required'+attrs+'>'+
     '<button type="submit" class="secondary">Сохранить</button></div></form>'+
     '<p class="small muted" role="status">Если свободной памяти меньше порога, новые задачи ждут. Дополнительно проверяем заявки исполнителей, запас 1 ГиБ и доступную память Windows.</p></details>';
 }
 function bindMemory(){
   document.querySelectorAll('[data-expand]').forEach(el=>el.ontoggle=()=>{
     if(el.isConnected)el.open?expanded.add(el.dataset.expand):expanded.delete(el.dataset.expand);
   });
   const budget=$('#worker-budget'),mb=$('#worker-mb');
   if(budget){
     mb.oninput=()=>{budgetDraft=mb.value;};
     budget.onsubmit=async e=>{
       e.preventDefault();if(!budget.reportValidity())return;
       const button=budget.querySelector('button');button.disabled=true;
       try{await api('runtimeConfigure',null,{workerBudgetMB:Number(mb.value)});budgetDraft=null;signature='';await load();toast('Бюджет исполнителей сохранён');}
       catch(err){error(err);}finally{button.disabled=false;}
     };
   }
   const form=$('#ram-form');if(!form)return;
   const slider=$('#ram-slider'),number=$('#ram-number');
   slider.oninput=()=>{number.value=slider.value;draft=Number(slider.value);};
   number.oninput=()=>{if(number.validity.valid){slider.value=number.value;draft=Number(number.value);}};
   form.onsubmit=async e=>{
     e.preventDefault();if(!form.reportValidity())return;
     const button=form.querySelector('button');button.disabled=true;
     try{await api('runtimeConfigure',null,{memoryFloorMB:Number(number.value)});draft=null;signature='';await load();}
     catch(err){error(err);}finally{button.disabled=false;}
   };
 }
 async function load(){if(loading||service.stopped||document.hidden||!state.coordinator||state.page!=='runtime')return;loading=true;try{const [next,status]=await Promise.all([api('runtimeOverview'),api('serviceStatus')]);const text=JSON.stringify([state.page,status,next.budget,next.memory?.workerBudgetMB,next.memory?.reservedMB,next.memory?.floorMB,next.memory?.totalMB,next.projects.map(p=>
  [p.id,p.priority,p.workflowMode,p.staticRepairs,p.extraMinorRound,p.weekly,p.skipEditors,p.sharedContextRoot,nextStep(p),state.page==='runtime'&&[p.closedAt,p.isolation,p.recovery,p.workspaces,p.database,p.runtime.status]])]);
  data=next;service=status;
  const display=$('#ram-available');if(display&&next.memory)display.textContent='Доступно '+next.memory.freeMB+' из '+next.memory.totalMB+' МиБ';
  if(document.activeElement?.closest?.('[data-weekly]'))return;
  if($('#worker-budget')?.contains(document.activeElement)&&budgetDraft!==null)return;
  if($('#ram-form')?.contains(document.activeElement)&&draft!==null)return;
  if(text!==signature&&!$('#modal').open){signature=text;requestLiveRender();}}catch(e){service.connected=false;if(state.page==='runtime')requestLiveRender();}finally{loading=false;}}
 function nextStep(p){if(p.closedAt)return 'Проект в архиве';const requests=p.queue.pipeline.decisions.length;if(requests)return 'Нужно твоё решение · '+requests;const running=p.queue.jobs.find(j=>['running','starting'].includes(j.status));if(running)return running.title+' · '+(running.activity?.text||'Выполняется');if(p.queue.pipeline.suspended)return 'На паузе · продолжение вручную';const queued=p.queue.jobs.find(j=>j.status==='queued');if(queued)return queued.reason||'Ожидает свободного исполнителя';if(p.queue.reviewError)return p.queue.reviewError;if(p.workspaces.goals.some(g=>g.status==='conflict'))return 'Нужно разрешить конфликт изменений';if(p.runtime.status==='working')return p.activity||'Супервизор работает';const dep=p.queue.pipeline.dependency;if(dep)return 'Техническое ожидание · '+dep.title+' · '+dep.task+(dep.reason?' — '+dep.reason:'')+(dep.count>1?' · ещё '+(dep.count-1):'');const wait=p.queue.pipeline.waiting;if(wait)return wait.type+' · '+wait.title+(wait.reason?' — '+wait.reason:'')+(wait.count>1?' · ещё '+(wait.count-1):'');if(p.runtime.status==='paused')return 'Супервизор на паузе';return 'Готов к следующему поручению';}
 const weeklyOpen=new Set();
 function weeklyForm(p){
  const q=p.weekly,d=new Date(q?.until||Date.now()+86400000);
  const local=new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16);
  const status=q?((q.reason||'Правило активно')+' · '+(q.remaining==null?'нет замера':Number(q.remaining.toFixed(2))+'%')+(q.at?' · '+new Date(q.at).toLocaleString():'')):'Правило выключено';
  return '<details '+(weeklyOpen.has(p.id)?'open ':'')+'data-weekly="'+esc(p.id)+'"><summary>Недельный лимит Codex · '+esc(status)+'</summary>'+
    '<label>Приостановить проект при остатке ниже (%) <input type="number" min="1" max="100" value="'+(q?.percent||15)+'"></label>'+
    '<label>Остановить не позднее <input type="datetime-local" value="'+local+'"></label>'+
    '<label>Текущий ход <select><option value="checkpoint">Завершить и записать контрольную точку</option><option value="finish" '+(q?.mode==='finish'?'selected':'')+'>Завершить без дополнительной записи</option></select></label>'+
    '<p>Новые шаги ждут свежего замера. После остановки измените или отключите правило, чтобы разрешить очередь. Ручная пауза сохранится.</p>'+
    '<button type="button" class="secondary">Применить</button> <button type="button" class="secondary" data-off>Отключить</button></details>';
 }
 content=function(){if(state.page!=='runtime')return baseContent();return heading('Служба и проекты','')+'<details class="runtime-service runtime-more" data-expand="service" '+(expanded.has('service')||!service.connected?'open':'')+'><summary>'+(service.connected?'Служба работает':'Служба остановлена или недоступна')+'</summary><p>'+(service.background?'Агенты продолжают работу после закрытия окна.':'В этом режиме интерфейс и служба запущены вместе для тестирования.')+'</p><div class="toolbar"><button id="runtime-start" class="secondary" '+(service.connected?'hidden':'')+'>Запустить службу</button><button id="runtime-stop" class="danger" '+(!service.connected?'hidden':'')+'>Остановить службу</button><label><input id="runtime-autostart" type="checkbox" '+(service.autostart?'checked':'')+'> Запускать службу при входе в Windows</label></div></details>'+(data?memoryPanel(data.memory)+'<div class="runtime-budget"><label for="runtime-max">Максимум исполнителей</label><select id="runtime-max">'+Array.from({length:16},(_,i)=>'<option '+(data.budget===i+1?'selected':'')+'>'+(i+1)+'</option>').join('')+'</select><p class="small muted">Во всех проектах</p></div>'+data.projects.map(p=>'<section class="runtime-project" data-runtime-root="'+esc(p.root)+'"><div class="runtime-heading"><h2>'+esc(p.name)+'</h2><label>Приоритет <select data-priority="'+esc(p.id)+'">'+options(priority,String(p.priority))+'</select></label></div><p class="runtime-next">'+esc(deskMessage(nextStep(p)))+'</p><details class="runtime-more" data-expand="diag-'+esc(p.id)+'" '+(expanded.has('diag-'+p.id)?'open':'')+'><summary>Диагностика</summary><p class="small muted">SQLite · '+esc(p.database.integrity||'проверка по запросу')+(p.database.checkedAt?' · '+esc(new Date(p.database.checkedAt).toLocaleString('ru-RU')):'')+' · сообщений '+p.database.messages+'</p><div class="toolbar"><button class="secondary" data-inspect="'+esc(p.id)+'">Проверить состояние</button></div></details><div class="toolbar"><button class="secondary" data-project-chat="'+esc(p.id)+'">Чат супервизора</button><button class="primary" data-resume="'+esc(p.id)+'" '+(p.closedAt||p.runtime.status==='working'||Object.values(p.recovery.sessions).some(s=>s.status==='remote_running')?'disabled':'')+'>Продолжить</button></div>'+Object.values(p.recovery.sessions).map(s=>'<p class="small muted">Проверка '+esc(new Date(s.checkedAt).toLocaleString('ru-RU'))+' · '+esc({running:'Выполняется',remote_running:'Внешнее выполнение продолжается',completed:'Есть завершённый результат',needs_attention:'Требуется продолжение',unavailable:'Не удалось сверить',no_session:'Сессия ещё не создана'}[s.status]||s.status)+(s.error?' · '+esc(deskMessage(s.error)):'')+'</p>').join('')+''+weeklyForm(p)+'<details class="runtime-more" data-expand="rules-'+esc(p.id)+'" '+(expanded.has('rules-'+p.id)?'open':'')+'><summary>Настройки проекта</summary><label><input type="checkbox" data-static-repairs="'+esc(p.id)+'" '+(p.staticRepairs?'checked':'')+'> <span>Автоматически продолжать исправления<small>Только для статического ревью в защищённом режиме. Все прошлые замечания устранены, новых не больше, область прежняя.</small></span></label><label><input type="checkbox" data-minor-round="'+esc(p.id)+'" '+(p.extraMinorRound?'checked':'')+'> <span>Разрешить четвёртое ревью<small>Если осталась одна мелкая правка и есть прогресс. Только статическая проверка в защищённом режиме без изменения области.</small></span></label><label><input type="checkbox" data-skip-editors="'+esc(p.id)+'" '+(p.skipEditors?'checked':'')+'> Отключить общие подключения Blender, Unity и Roblox</label><button class="secondary" data-role-preview="'+esc(p.id)+'">Инструменты по ролям</button><label>Общий контекст проекта <select data-shared-context="'+esc(p.id)+'">'+options({'':'Без общего проекта',...Object.fromEntries(data.projects.filter(q=>q.id!==p.id&&(!q.closedAt||q.root===p.sharedContextRoot)).map(q=>[q.root,q.name+(q.closedAt?' (закрыт)':'')]))},p.sharedContextRoot||'')+'</select></label><p class="small muted">Агенты получают правила и карту выбранного проекта.</p><label>Процесс новых направлений <select data-workflow="'+esc(p.id)+'">'+options({auto:'Автоматически по задаче',light:'Лёгкий — задачи и приёмка',standard:'Стандартный — краткий план',strict:'Строгий — SpecKit'},p.workflowMode||'strict')+'</select></label><p class="small muted">Действует только для новых направлений.</p><label class="runtime-isolation"><input type="checkbox" data-isolation="'+esc(p.id)+'" '+(p.isolation?'checked':'')+'> Изолировать изменения кода в Git worktree</label></details>'+p.workspaces.goals.map(g=>'<div class="runtime-workspace"><span>'+esc({staging:'Изолированная реализация',review:'Ожидает ревью и приёмки',integrated:'Изменения приняты',conflict:'Конфликт изменений',archived:'Перенесена в резервную копию'}[g.status]||g.status)+'</span>'+(g.archivedAt?'':'<button class="secondary" data-codebase-eligible="'+(g.status==='integrated'?'yes':'no')+'" data-diff="'+esc(p.id)+':'+esc(g.workId)+'">Посмотреть изменения</button>')+'</div>').join('')+'</section>').join(''):'<p role="status">Читаем состояние службы…</p>');};
 render=function(){baseRender();if(!state.coordinator)return;const nav=document.createElement('button');nav.id='runtime-nav';nav.className='nav '+(state.page==='runtime'?'active':'');nav.innerHTML='<span class="symbol" aria-hidden="true">◉</span>Служба и проекты';nav.title='Служба и проекты';nav.onclick=()=>navigate('runtime',state.coordinator).then(load).catch(error);($('#reviews-nav')||$('#requests-nav')||$('#global-orchestrator-nav'))?.after(nav);if(state.page==='runtime'){
 $('.breadcrumbs strong').textContent='Служба и проекты';$('#runtime-start').onclick=async()=>{try{service=await api('serviceStart');service.stopped=false;await load();}catch(e){error(e);}};$('#runtime-stop').onclick=async()=>{try{await api('serviceShutdown');service={connected:false,background:true,stopped:true};render();}catch(e){error(e);}};$('#runtime-autostart').onchange=async e=>{try{await api('serviceAutostart',e.target.checked);}catch(err){e.target.checked=!e.target.checked;error(err);}};$('#runtime-max')?.addEventListener('change',async e=>{try{await api('runtimeConfigure',null,{globalMaxAgents:Number(e.target.value)});await load();}catch(err){error(err);}});
 bindMemory();
 const project=id=>data.projects.find(p=>p.id===id);document.querySelectorAll('[data-weekly]').forEach(form=>{
  const remember=()=>{if(!form.isConnected)return;if(form.open)weeklyOpen.add(form.dataset.weekly);else weeklyOpen.delete(form.dataset.weekly);};
  form.ontoggle=remember;
  form.querySelector('summary').onclick=()=>{if(!form.open)weeklyOpen.add(form.dataset.weekly);else weeklyOpen.delete(form.dataset.weekly);};
 });
 document.querySelectorAll('[data-weekly] button').forEach(button=>button.onclick=async()=>{
  const form=button.closest('[data-weekly]'),p=project(form.dataset.weekly);
  const weekly=button.hasAttribute('data-off')?null:{percent:Number(form.querySelector('input[type=number]').value),until:Date.parse(form.querySelector('input[type=datetime-local]').value),mode:form.querySelector('select').value};
  try{button.disabled=true;await api('runtimeConfigure',p.root,{weekly});button.blur();signature='';await load();}
  catch(e){error(e);}finally{button.disabled=false;}
 });
 document.querySelectorAll('[data-static-repairs]').forEach(el=>el.onchange=async()=>{
  try{await api('runtimeConfigure',project(el.dataset.staticRepairs).root,{staticRepairs:el.checked});signature='';await load();}
  catch(e){el.checked=!el.checked;error(e);}
 });
 document.querySelectorAll('[data-minor-round]').forEach(el=>el.onchange=async()=>{
  try{await api('runtimeConfigure',project(el.dataset.minorRound).root,{extraMinorRound:el.checked});signature='';await load();}
  catch(e){el.checked=!el.checked;error(e);}
 });
 document.querySelectorAll('[data-role-preview]').forEach(el=>el.onclick=async()=>{
   el.disabled=true;
   try{
    const p=project(el.dataset.rolePreview),value=await api('connectionHealthList',p.root);
    const titles={worker:'Исполнитель','worker:documentary':'Работа с документами','reviewer:code':'Ревью кода и требований','reviewer:integration':'Интеграция','reviewer:domain':'Предметная проверка'};
    modal('<div class="dialog-top"><h2>'+esc(p.name)+' · Инструменты</h2><button id="close-roles" aria-label="Закрыть">×</button></div><p>По последней конфигурации. Фактический доступ зависит от задания и выданных разрешений. Проверить подключение можно в разделе «Подключения».</p>'+value.roles.map(r=>'<details><summary>'+esc(titles[r.role])+' · '+r.servers.length+' MCP</summary><p>'+esc(r.servers.join(', '))+'</p><p class="small">'+esc(r.tools.join(', '))+'</p></details>').join(''),m=>m.querySelector('#close-roles').onclick=closeModal);
   }catch(e){error(e);}finally{el.disabled=false;}
 });
 document.querySelectorAll('[data-skip-editors]').forEach(el=>el.onchange=async()=>{
   el.disabled=true;
   try{await api('runtimeConfigure',project(el.dataset.skipEditors).root,{skipEditors:el.checked});signature='';await load();}
   catch(e){el.checked=!el.checked;error(e);}finally{el.disabled=false;}
 });
 document.querySelectorAll('[data-shared-context]').forEach(el=>el.onchange=async()=>{try{await api('runtimeConfigure',project(el.dataset.sharedContext).root,{sharedContextRoot:el.value});await load();}catch(e){el.value=project(el.dataset.sharedContext).sharedContextRoot||'';error(e);}});document.querySelectorAll('[data-workflow]').forEach(el=>el.onchange=async()=>{try{await api('runtimeConfigure',project(el.dataset.workflow).root,{workflowMode:el.value});await load();}catch(e){el.value=project(el.dataset.workflow).workflowMode||'strict';error(e);}});document.querySelectorAll('[data-priority]').forEach(el=>el.onchange=async()=>{try{await api('runtimeConfigure',project(el.dataset.priority).root,{priority:Number(el.value)});await load();}catch(e){error(e);}});document.querySelectorAll('[data-isolation]').forEach(el=>el.onchange=async()=>{try{await api('runtimeConfigure',project(el.dataset.isolation).root,{isolation:el.checked});await load();}catch(e){error(e);await load();}});document.querySelectorAll('[data-inspect]').forEach(el=>el.onclick=async()=>{el.disabled=true;try{await api('recoveryInspect',project(el.dataset.inspect).root);await load();}catch(e){error(e);}finally{if(el.isConnected)el.disabled=false;}});document.querySelectorAll('[data-project-chat]').forEach(el=>el.onclick=()=>navigate('chat',state.projects.find(p=>p.id===el.dataset.projectChat)));
 document.querySelectorAll('[data-resume]').forEach(el=>el.onclick=async()=>{try{const p=project(el.dataset.resume);await api('chat',p.root,'Продолжи согласованную работу с сохранённой контрольной точки. Сначала проверь фактическое состояние и уже готовые результаты; не повторяй завершённые внешние действия. Остановки по квоте и мои явные паузы учитывай.');await navigate('chat',state.projects.find(x=>x.id===p.id));}catch(e){error(e);}});
 document.querySelectorAll('[data-diff]').forEach(el=>el.onclick=async()=>{try{const [projectId,workId]=el.dataset.diff.split(':'),value=await api('workspaceDiff',project(projectId).root,workId);modal('<div class="dialog-top"><h2>Изменения worktree</h2><button id="close-runtime-diff" aria-label="Закрыть">×</button></div><pre class="runtime-diff">'+esc(value.text+'\n\n'+value.patch)+'</pre>',m=>m.querySelector('#close-runtime-diff').onclick=closeModal);}catch(e){error(e);}});
 if(!data)load();
 }
 };
 window.desk.on('serviceStatus',status=>{service={...service,...status};if(status.connected){service.stopped=false;if(!$('#startup-status'))refresh().then(()=>{requestLiveRender();load();}).catch(()=>{});}else requestLiveRender();});setInterval(load,3000);
})();
