/* The orchestrator remains the primary chat. Worker conversations have their own drafts. */
(() => {
  const originalRender = render;
  const originalTaskDialog = taskDialog;
  const teams = new ViewCache(3), workers = new ViewCache(3), selections = new Map(), drafts = new Map();
  const labels = { queued: 'В очереди', starting: 'Запускается', running: 'Работает', waiting: 'Нужен ответ', paused: 'Приостановлен', done: 'Готово', failed: 'Ошибка', cancelling: 'Проверяется отмена', cancelled: 'Отменён' };
  let loading = false;
  let lastView = '';

  function selected() { return selections.get(state.project?.root); }
  function workerKey(root, id) { return root + ':' + id; }

  async function loadTeam() {
    const root = state.project?.root;
    if (!root || document.hidden || loading || !['chat', 'overview', 'board'].includes(state.page)) return;
    loading = true;
    try {
      const team = await api('teamState', root);
      const workerId = selections.get(root);
      const worker = workerId ? await api('workerSnapshot', root, workerId) : null;
      teams.set(root, team);
      if (worker) workers.set(workerKey(root, workerId), worker);
      const {resources, ...queue} = team;
      const nextView = JSON.stringify([root, queue, worker]);
      if (state.project?.root === root && state.page === 'chat') {
        const values = resourceValues(resources);
        $('.team-rail')?.querySelectorAll('.resource-metrics strong').forEach((el,index) => {
          if (el.textContent !== values[index]) el.textContent = values[index];
        });
      }
      if (state.project?.root === root && nextView !== lastView && !$('#modal').open) {
        lastView = nextView;
        requestLiveRender();
      }
    } catch (e) { if (state.project?.root === root) error(e); }
    finally { loading = false; }
  }

  function workerHTML(root, id) {
    const data = workers.get(workerKey(root, id));
    if (!data) return '<div class="worker-pane"><p role="status">Читаем переписку исполнителя…</p></div>';
    const job = data.worker;
    const messages = data.chat.map(message => {
      const isAssignment=message.role==='user' && /^Выполни назначенную задачу [a-f0-9-]{36} /.test(message.text);
      if(isAssignment)return '<details data-worker-message="'+esc(message.id)+'" class="assignment-details" data-ui-detail="assignment-'+esc(message.id)+'"><summary>Поручение оркестратора</summary><div class="chat-markdown message-text">'+chatMarkdownHTML(message.text)+'</div></details>';
      const role=message.role==='user'?'Ты / супервизор':message.role==='assistant'?(job.role?({code:'Ревьюер кода',integration:'Интеграционный тестер',ux:'UX/UI-ревьюер',requirements:'Проверяющий требования',domain:'Профильный ревьюер'}[job.role]||'Ревьюер'):'Исполнитель'):'Система';
      return '<article data-worker-message="'+esc(message.id)+'" class="message '+esc(message.role)+'"><div class="role">'+role+'</div><div class="chat-markdown message-text">'+chatMarkdownHTML(message.text)+'</div>'+(message.truncated?'<button class="secondary" data-worker-full="'+esc(message.id)+'">Читать полностью</button>':'')+'</article>';
    }).join('');
    const fragments = Object.entries(data.fragments).map(([id,text]) => '<article class="message assistant" data-worker-message="'+esc(id)+'"><div class="role">Исполнитель</div><div class="chat-markdown message-text">'+chatMarkdownHTML(text)+'</div></article>').join('');
    const question = data.question || (!['running','starting'].includes(job.status) && chatTextQuestion(data.chat.findLast(m=>m.role==='assistant'||m.role==='user')?.role==='assistant' ? data.chat.findLast(m=>m.role==='assistant').text : ''));
    const questions = question?.questions || (question ? [question] : []);
    return '<section class="worker-pane" aria-label="Чат исполнителя"><div class="worker-heading"><div><h2>'+esc(job.title)+'</h2><span class="small muted">'+esc(labels[job.status])+' · отдельный чат'+'</span></div><button class="secondary" id="worker-stop">Остановить</button></div>'+
      '<div class="worker-messages" data-scroll-scope="'+esc(id)+'">'+messages+fragments+'</div><p class="small muted" role="status">'+esc(data.activity?.text || job.reason || '')+'</p>'+
      (job.inbox.length ? '<p class="small muted">Сообщений для следующего шага: '+job.inbox.length+'</p>' : '')+
      (questions.length ? '<form id="worker-question" class="agent-question-card"><strong>Вопрос исполнителя</strong>'+questions.map((q,i)=>'<label for="worker-answer-'+i+'">'+esc(q.question)+'</label><div class="agent-question-options">'+(q.options||[]).map((o,j)=>'<button type="button" class="secondary" data-worker-option="'+i+':'+j+'">'+esc(o.label)+'</button>').join('')+'</div><input id="worker-answer-'+i+'" aria-label="Свой ответ" required value="'+esc(drafts.get(workerKey(root,id)+':q'+i)||'')+'">').join('')+'<button class="primary" type="submit">Отправить ответ</button></form>' : '')+
      (data.consent ? '<div class="setting-box"><p>Исполнитель ожидает подтверждения</p><p>'+esc(data.consent.message)+'</p><button id="worker-open-consent" class="primary">Посмотреть запрос</button></div>' : '')+
      '<form id="worker-chat-form" class="composer"><label for="worker-chat-input">Сообщение исполнителю</label><textarea id="worker-chat-input" data-scroll-scope="'+esc(id)+'" placeholder="Уточнить задачу или продолжить работу…">\n'+esc(drafts.get(workerKey(root,id))||'')+'</textarea><div class="composer-footer"><span class="small muted">Во время работы сообщение попадёт в очередь следующего шага</span><button class="primary" type="submit" '+(job.status==='cancelled'?'disabled':'')+'>Отправить</button></div></form></section>';
  }

  function currentAction(text) {
    const actions = {
      task_read: 'Изучает задачу и комментарии',
      project_context: 'Изучает контекст проекта',
      task_save: 'Обновляет задачу',
      artifact_write: 'Сохраняет результат',
      file_read: 'Изучает файл',
      file_list: 'Просматривает файлы',
      checkpoint_save: 'Сохраняет прогресс',
      team_state: 'Проверяет работу команды'
    };
    if (text?.startsWith('MCP · ')) {
      const tool = text.split('/').at(-1).trim();
      return actions[tool] || 'Использует инструмент ' + tool;
    }
    return text;
  }

  function resourceValues({freeMB,cpuUsage,gpu}) {
    const gigabytes = mb => Math.round(mb / 1024 * 10) / 10 + ' ГБ';
    return [gigabytes(freeMB), cpuUsage === null ? '—' : cpuUsage + '%',
      gpu ? gigabytes(gpu.freeMB) + ' свободно' : 'Нет данных'];
  }

  function railHTML(team) {
    if (!team) return '<p class="small muted" role="status">Подключаем команду…</p>';
    const running = team.jobs.filter(job => ['starting', 'running'].includes(job.status));
    const pending = team.jobs.filter(job => ['queued', 'waiting', 'paused', 'failed'].includes(job.status));
    const completed = team.jobs.filter(job => ['done', 'cancelled'].includes(job.status));
    function card(job) {
      const index = team.jobs.indexOf(job) + 1;
      const status = job.question || job.consent ? 'Нужен ответ' : labels[job.status];
      const action = currentAction(job.activity?.text) || job.reason || (job.status === 'done' ? 'Можно обсудить результат' : 'Ожидает следующего шага');
      return '<button class="team-worker '+(selected()===job.id?'selected':'')+'" data-worker="'+esc(job.id)+'" data-state="'+esc(job.question||job.consent?'waiting':job.status)+'" '+(selected()===job.id?'aria-current="true"':'')+'>'+
        '<span class="team-worker-top"><span class="worker-number">'+(job.role?({code:'Ревью кода',integration:'Тестер интеграций',ux:'UX/UI-ревью',requirements:'Требования',domain:'Профильное ревью'}[job.role]||'Ревьюер'):'Исполнитель '+String(index).padStart(2,'0'))+'</span><span class="team-worker-status">'+esc(status)+'</span></span>'+
        '<strong>'+esc(job.title)+'</strong><span class="worker-action" title="'+esc(job.activity?.text||action)+'">'+esc(action)+'</span></button>';
    }
    const [memory,cpu,vram] = resourceValues(team.resources);
    return '<div class="team-title"><div><h2>Команда</h2><p class="small muted">Исполнители проекта</p></div><span class="team-live-count">'+running.length+' в работе</span></div>'+
      (running.length?'<div class="team-group">'+running.map(card).join('')+'</div>':'')+
      (pending.length?'<div class="team-group"><h3 class="team-section-label">Ожидают · '+pending.length+'</h3>'+pending.map(card).join('')+'</div>':'')+
      (!running.length&&!pending.length?'<div class="team-empty"><span class="team-empty-mark" aria-hidden="true">◇</span><h3>'+(!team.jobs.length?'Всё начинается с цели':'Работа завершена')+'</h3><p>'+(!team.jobs.length?'Расскажи оркестратору, что нужно сделать. Здесь появятся задачи и исполнители.':'Результаты можно обсудить с оркестратором или исполнителями.')+'</p></div>':'')+
      (completed.length?'<details class="team-completed" data-ui-detail="completed-workers" '+(completed.some(job=>job.id===selected())?'open':'')+'><summary>Завершённые <span>'+completed.length+'</span></summary>'+completed.map(card).join('')+'</details>':'')+
      (team.reviewError?'<p class="error-text">Оркестратор ожидает продолжения: '+esc(team.reviewError)+'</p>':'')+
      '<details class="team-settings" data-ui-detail="team-settings"><summary>Ресурсы и очередь <span class="queue-state">'+(team.enabled?'Активна':'Пауза')+'</span></summary>'+
        '<div class="resource-metrics"><div><span>Свободная память</span><strong>'+memory+'</strong></div><div><span>Загрузка CPU</span><strong>'+cpu+'</strong></div><div><span>Видеопамять</span><strong>'+vram+'</strong></div></div>'+
        '<div class="team-controls"><label for="team-max">Параллельных агентов</label><select id="team-max">'+[1,2,3,4].map(n=>'<option '+(n===team.maxAgents?'selected':'')+'>'+n+'</option>').join('')+'</select><button class="secondary" id="team-toggle">'+(team.enabled?'Приостановить очередь':'Включить очередь')+'</button><button class="danger" id="team-stop-all">Остановить всех</button></div>'+
        '<p class="small muted">Резерв памяти — 2 ГБ. До '+team.globalMaxAgents+' исполнителей во всех проектах. Ресурсы задачи задаются на доске.</p></details>';
  }

  render = function() {
    const focus = document.activeElement;
    const savedFocus = focus?.id?.startsWith('worker-') && /INPUT|TEXTAREA/.test(focus.tagName) ? {id:focus.id,start:focus.selectionStart,end:focus.selectionEnd} : null;
    originalRender();
    const root = state.project?.root;
    if(!root){
      if(state.page==='home')document.querySelectorAll('.project-card').forEach(card=>{
        const project=state.projects.find(p=>card.textContent.includes(p.name));
        if(project?.activeAgents){const line=document.createElement('p');line.className='small muted';line.textContent='Исполнителей работают · '+project.activeAgents;card.append(line);}
      });
      return;
    }
    if (state.page === 'board') {
      for (const card of document.querySelectorAll('.task-card')) {
        const task = state.snapshot.tasks.find(t=>t.id===card.dataset.task);
        if (task?.dependsOn?.length) {
          const line=document.createElement('p');
          line.className='small muted';
          line.textContent='Зависимости · '+task.dependsOn.map(id=>state.snapshot.tasks.find(t=>t.id===id)?.title||id).join(', ');
          card.append(line);
        }
      }
    }
    if(state.page==='overview'){
      const team=teams.get(root);
      const box=document.createElement('section');box.className='setting-box';
      box.innerHTML='<h2>Оркестратор и команда</h2><p class="muted">'+(team?team.jobs.filter(j=>['running','starting'].includes(j.status)).length+' исполнителей работают · '+team.jobs.filter(j=>j.status==='queued').length+' задач в очереди':'Планирование, зависимости и параллельная разработка')+'</p><button class="primary" id="open-orchestrator">Открыть оркестратор</button>';
      $('.overview-tasks')?.before(box);
      $('#open-orchestrator').onclick=()=>navigate('chat');
    }
    if(state.page==='home')document.querySelectorAll('.project-card').forEach(card=>{
      const project=state.projects.find(p=>p.id===card.dataset.project||card.textContent.includes(p.name));
      if(project?.activeAgents){const line=document.createElement('p');line.className='small muted';line.textContent='Исполнителей работают · '+project.activeAgents;card.append(line);}
    });
    if (state.page !== 'chat') return;
    const layout = $('.chat-layout');
    if (!layout) return;
    const shell = document.createElement('div');
    shell.className='orchestration-workspace';
    const main=document.createElement('div');main.className='orchestration-main';
    const tabs=document.createElement('div');tabs.className='orchestration-tabs';
    const worker=teams.get(root)?.jobs.find(j=>j.id===selected());
    tabs.innerHTML='<button class="'+(!selected()?'primary':'secondary')+'" id="orchestrator-tab">Оркестратор</button>'+(worker?'<span class="badge">Исполнитель · '+esc(worker.title)+'</span>':'<span class="small muted">Планирование и управление разработкой</span>');
    layout.before(shell);shell.append(main);main.append(tabs,layout);
    const rail=document.createElement('aside');rail.className='team-rail';rail.setAttribute('aria-label','Агенты проекта');rail.innerHTML=railHTML(teams.get(root));shell.append(rail);
    if (selected()) { layout.hidden=true;const pane=document.createElement('div');pane.className='worker-container';pane.innerHTML=workerHTML(root,selected());main.append(pane); }
    $('#orchestrator-tab').onclick=()=>{selections.delete(root);render();};
    rail.querySelectorAll('[data-worker]').forEach(button=>button.onclick=()=>{selections.set(root,button.dataset.worker);render();loadTeam();});
    $('#team-max')?.addEventListener('change',async event=>{try{await api('teamConfigure',root,{maxAgents:Number(event.target.value)});await loadTeam();}catch(e){error(e);}});
    $('#team-toggle')?.addEventListener('click',async()=>{try{await api('teamConfigure',root,{enabled:!teams.get(root).enabled});await loadTeam();}catch(e){error(e);}});
    $('#team-stop-all')?.addEventListener('click',async()=>{try{await api('teamPause',root);await loadTeam();}catch(e){error(e);}});
    bindWorker(root);
    if(savedFocus){const input=document.getElementById(savedFocus.id);if(input){input.focus({preventScroll:true});if(input.type!=='number')input.setSelectionRange(savedFocus.start,savedFocus.end);}}
    if(!teams.has(root))loadTeam();
  };

  function bindWorker(root) {
    const id=selected(),data=workers.get(workerKey(root,id));
    if(!data||!$('#worker-chat-form'))return;
    const key=workerKey(root,id);
    $('#worker-chat-input').oninput=event=>drafts.set(key,event.target.value);
    $('#worker-chat-input').attachmentDraft={get:()=>drafts.get(key)||'',set:value=>drafts.set(key,value)};
    $('#worker-chat-form').onsubmit=async event=>{
      event.preventDefault();const text=$('#worker-chat-input').value;
      if(!text.trim())return;
      const button=event.target.querySelector('button[type="submit"]');button.disabled=true;
      try{await api('workerChat',root,id,text);drafts.delete(key);await loadTeam();}
      catch(e){error(e);}finally{if(button.isConnected)button.disabled=false;}
    };
    $('#worker-chat-input').onkeydown=event=>{if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();$('#worker-chat-form').requestSubmit();}};
    $('#worker-stop').onclick=async()=>{try{await api('teamPause',root,id);await loadTeam();}catch(e){error(e);}};
    const form=$('#worker-question');
    if(form){
      const questions=data.question?.questions||[chatTextQuestion(data.chat.findLast(m=>m.role==='assistant')?.text)];
      form.querySelectorAll('input').forEach((input,i)=>input.oninput=()=>drafts.set(key+':q'+i,input.value));
      form.querySelectorAll('[data-worker-option]').forEach(button=>button.onclick=()=>{
        const [i,j]=button.dataset.workerOption.split(':').map(Number);
        const input=$('#worker-answer-'+i);input.value=questions[i].options[j].label;drafts.set(key+':q'+i,input.value);
        if(questions.length===1)form.requestSubmit();
      });
      form.onsubmit=async event=>{
        event.preventDefault();
        const values=questions.map((q,i)=>$('#worker-answer-'+i).value.trim());
        if(values.some(v=>!v))return;
        form.querySelectorAll('button,input').forEach(el=>el.disabled=true);
        try{
          if(data.question)await api('workerAnswer',root,id,Object.fromEntries(questions.map((q,i)=>[q.id,{answers:[values[i]]}])),data.question.id);
          else await api('workerChat',root,id,values[0]);
          questions.forEach((q,i)=>drafts.delete(key+':q'+i));await loadTeam();
        }catch(e){error(e);form.querySelectorAll('button,input').forEach(el=>el.disabled=false);}
      };
    }
    $('#worker-open-consent')?.addEventListener('click',()=>showWorkerConsent(root,id,data.consent));
  }

  function showWorkerConsent(root,id,consent) {
    const fields=consent.fields||[];
    formModal('Подтверждение исполнителя', '<p>'+esc(consent.message)+'</p>'+fields.map((f,i)=>'<label for="worker-consent-'+i+'">'+esc(f.title)+'</label>'+(
      f.type==='boolean'||f.enum ? '<select id="worker-consent-'+i+'" name="'+i+'" '+(f.required?'required':'')+'><option value="">Выбрать…</option>'+(f.type==='boolean'?['false','true']:f.enum.map(String)).map(v=>'<option value="'+esc(v)+'">'+esc(f.type==='boolean'?(v==='true'?'Да':'Нет'):v)+'</option>').join('')+'</select>' :
      '<input id="worker-consent-'+i+'" name="'+i+'" type="'+(f.type==='string'?'text':'number')+'" '+(f.required?'required':'')+'>'
    )).join('')+(consent.sessionAllowed?'<label for="consent-session"><input id="consent-session" name="consent-session" type="checkbox" value="session"> Запомнить разрешение для текущей сессии</label><p class="small muted">Постоянное разрешение не сохраняется.</p>':''),async form=>{
      const content={};
      fields.forEach((f,i)=>{const value=form.get(String(i));if(value!=='')content[f.key]=f.type==='boolean'?value==='true':f.type==='string'?value:Number(value);});
      await api('workerConsent',root,id,consent.token,'accept',content,form.get('consent-session')==='session'?{persist:'session'}:undefined);await loadTeam();
    });
    const actions=$('#modal .dialog-actions');
    actions.querySelector('[type=submit]').textContent=consent.mode==='url'?'Действие завершено':'Подтвердить';
    const decline=document.createElement('button');decline.type='button';decline.className='secondary';decline.textContent='Отклонить';
    decline.onclick=async()=>{try{await api('workerConsent',root,id,consent.token,'decline',{});closeModal();await loadTeam();}catch(e){error(e);}};
    actions.prepend(decline);
    if(consent.mode==='url'){
      const link=document.createElement('button');link.type='button';link.className='secondary';link.textContent='Открыть ссылку';
      link.onclick=()=>api('external',consent.url).catch(error);actions.prepend(link);
    }
  }

  taskDialog=function(task=null,status='planned'){
    originalTaskDialog(task,status);
    const form=$('#dialog-form');
    const area=document.createElement('section');area.className='task-execution-fields';
    const plan=task?.execution||{memoryMB:512,cpu:1,gpuMemoryMB:0,writePaths:['.'],exclusive:[]};
    area.innerHTML='<h3>Зависимости и ресурсы</h3><label for="task-dependencies">Дождаться завершения задач</label><select id="task-dependencies" name="dependsOn" multiple size="4">'+state.snapshot.tasks.filter(t=>t.id!==task?.id).map(t=>'<option value="'+esc(t.id)+'" '+(task?.dependsOn?.includes(t.id)?'selected':'')+'>'+esc(t.title)+'</option>').join('')+'</select><p class="small muted">Ctrl + клик — выбрать несколько. Циклические зависимости запрещены.</p>'+
      '<div class="form-grid"><div><label for="task-memory">Оценка памяти, МБ</label><input id="task-memory" name="memoryMB" type="number" min="128" max="262144" value="'+plan.memoryMB+'" required></div><div><label for="task-cpu">Бюджет CPU</label><input id="task-cpu" name="cpu" type="number" min="1" max="64" value="'+plan.cpu+'" required></div></div>'+
      '<label for="task-vram">Оценка видеопамяти, МБ (0 — без GPU)</label><input id="task-vram" type="number" min="0" max="262144" value="'+(plan.gpuMemoryMB||0)+'" required><label for="task-write-paths">Область записи, по одному пути на строку</label><textarea id="task-write-paths" name="writePaths" rows="2">'+esc(plan.writePaths.join('\n'))+'</textarea><p class="small muted">Точка — весь проект. Пустое поле — чтение. Непересекающиеся пути позволяют параллельную запись.</p>'+
      '<label for="task-exclusive">Эксклюзивные ресурсы, через запятую</label><input id="task-exclusive" name="exclusive" value="'+esc(plan.exclusive.join(', '))+'"><p class="small muted">Для Unity, Blender и локальных моделей укажи asset-pipeline.</p>';
    form.querySelector('.dialog-actions').before(area);
    if(task){
      const dispatch=document.createElement('button');dispatch.type='button';dispatch.className='secondary';dispatch.textContent='Передать в очередь';
      dispatch.disabled=task.status==='done';
      let dispatchAfterSave=false;
      const save=form.onsubmit;
      form.onsubmit=async event=>{
        await save(event);
        if(dispatchAfterSave&&!$('#modal').open){
          try{await api('teamDispatch',state.project.root,[task.id]);await navigate('chat');loadTeam();}
          catch(e){error(e);}
        }
        dispatchAfterSave=false;
      };
      dispatch.onclick=()=>{dispatchAfterSave=true;form.requestSubmit();};
      form.querySelector('.dialog-actions').prepend(dispatch);
    }
    form.addEventListener('formdata',event=>{
      const data=event.formData;
      data.set('dependsOn',JSON.stringify([...$('#task-dependencies').selectedOptions].map(o=>o.value)));
      data.set('execution',JSON.stringify({gpuMemoryMB:Number($('#task-vram').value),memoryMB:Number($('#task-memory').value),cpu:Number($('#task-cpu').value),writePaths:$('#task-write-paths').value.split(/\r?\n/).map(v=>v.trim()).filter(Boolean),exclusive:$('#task-exclusive').value.split(',').map(v=>v.trim()).filter(Boolean)}));
      ['memoryMB','cpu','writePaths','exclusive'].forEach(name=>data.delete(name));
    });
  };
  window.desk.on('orchestration',data=>{if(data.root===state.project?.root)loadTeam();});
  setInterval(loadTeam,2000);
})();
