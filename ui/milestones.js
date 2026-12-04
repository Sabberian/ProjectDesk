(() => {
  const oldContent=content,oldRender=render,oldNavigate=navigate;
  const pages={results:'Результаты',connections:'Подключения',briefs:'Сводки проекта'};
  const status={active:'В работе',waiting_user:'Нужно решение',paused:'На паузе',superseded:'Заменено',done:'Готово',pass:'Пройдено',changes:'Нужны исправления',blocked:'Заблокировано',draft:'Черновик',verified:'Проверено',stale:'Источники изменились',server_ready:'Сервер отвечает',failed:'Ошибка'};
  const role={code:'Код',integration:'Интеграция',ux:'UX/UI',requirements:'Требования',domain:'Профильная проверка'};
  let value=null,filter='',pending=false;
  const root=()=>state.project?.root;
  const button=(label,key,id)=>'<button type="button" class="secondary" data-'+key+'="'+esc(id)+'">'+esc(label)+'</button>';
  async function fetchPage(page,project,query=''){
    if(page==='results')return api('resultList',project.root);
    if(page==='connections')return api('connectionHealthList',project.root);
    return api('briefList',project.root,{query,limit:50});
  }
  navigate=async function(page,project=state.project,ticket=++navigationVersion){
    if(!pages[page])return oldNavigate(page,project,ticket);
    filter='';value=null;
    await oldNavigate(page,project,ticket);
    if(state.page!==page||ticket!==navigationVersion)return;
    try{value=await fetchPage(page,project);}catch(e){value={error:e.message};}
    if(ticket===navigationVersion)render();
  };
  render=function(){
    oldRender();if(!root())return;
    const add=(id,label,symbol,action,anchor)=>{
      if(!anchor)return;
      const el=document.createElement('button');el.id=id;el.className='nav';el.title=label;
      el.innerHTML='<span class="symbol" aria-hidden="true">'+symbol+'</span>'+label;
      el.onclick=()=>Promise.resolve(action()).catch(error);anchor.after(el);
    };
    add('results-nav','Результаты','▤',()=>navigate('results'),$('#reviews-nav'));
    add('connections-nav','Подключения','↔',()=>navigate('connections'),$('#runtime-nav'));
    if(root()!==state.coordinator?.root)add('briefs-nav','Сводки проекта','≡',()=>navigate('briefs'),$('.nav[data-nav=notes]'));
    if(state.page==='runtime'){
      document.querySelectorAll('[data-runtime-root]').forEach(card=>{
        const el=document.createElement('button');el.type='button';el.className='secondary';
        el.textContent='Очистить рабочие копии';el.onclick=()=>cleanup(card.dataset.runtimeRoot).catch(error);
        card.querySelector('.toolbar')?.append(el);
      });
    }
    if(!pages[state.page])return;
    const crumb=$('.breadcrumbs strong');if(crumb)crumb.textContent=pages[state.page];
    bindPage();
  };
  content=function(){
    if(!pages[state.page])return oldContent();
    let body='<p role="status">Загрузка…</p>';
    if(value?.error)body='<p role="alert">'+esc(value.error)+'</p>';
    else if(value&&state.page==='results')body=value.length?value.map((r,i)=>r.error?'<p class="error-text">'+esc(r.project?.name||'Проект')+' · '+esc(r.error)+'</p>':'<article class="setting-box"><div class="setting-row"><h2>'+esc(r.title)+'</h2><span class="badge">'+esc(status[r.status]||r.status)+'</span></div><p class="small muted">'+esc(r.project.name)+' · Задачи '+r.taskCounts.done+'/'+r.taskCounts.total+' · Замечания '+r.findings.length+'</p>'+(r.workspace?.status==='conflict'?'<p class="error-text">Конфликт изменений</p>':'')+(r.decisions.length?'<p>'+esc(r.decisions[0].question)+'</p>':'')+button('Открыть результат','result',i)+'</article>').join(''):'<p class="muted">Направления появятся после постановки задачи супервизору.</p>';
    else if(value&&state.page==='connections')body='<div class="toolbar">'+button('Читать конфигурацию Codex','health-refresh','yes')+button('Сохранить отчёт','health-export','yes')+button('Переподключить агента','health-reconnect','yes')+'</div>'+value.connections.map(c=>'<article class="setting-box"><div class="setting-row"><h2>'+esc(c.name)+'</h2><span class="badge">'+esc(c.enabled?status[c.result?.status]||'Ожидает проверки':'Выключено')+'</span></div>'+(c.result?'<p class="small muted">'+esc(c.result.message||({unverified:'Доступ к приложению не проверен',instances_found:'Обнаружено экземпляров: '+c.result.instances,no_instance:'Нет подключённого экземпляра'})[c.result.application]||'')+'</p>'+(c.result.recovery?'<p>'+esc(c.result.recovery)+'</p>':''):'')+(c.enabled?button('Проверить','health-check',c.id):'')+'</article>').join('');
    else if(value&&state.page==='briefs')body='<form id="brief-search" class="toolbar"><label>Поиск сводок<input name="query" maxlength="300" value="'+esc(filter)+'"></label><button type="submit">Найти</button></form>'+value.entries.map((v,i)=>'<article class="setting-box"><div class="setting-row"><h2>'+esc(v.title)+'</h2><span class="badge">'+esc(status[v.status])+'</span></div><p>'+esc(v.text.slice(0,300))+'</p>'+button('Открыть сводку','brief',i)+'</article>').join('')+(value.total?'':'<p class="muted">Сводки появятся, когда агент сохранит итог или передачу контекста.</p>');
    return heading(pages[state.page], '')+body;
  };
  function dialog(title,body,bind){
    modal('<div class="dialog-top"><h2>'+esc(title)+'</h2><button id="feature-close" aria-label="Закрыть">×</button></div>'+body,m=>{m.querySelector('#feature-close').onclick=closeModal;bind?.(m);});
  }
  function releaseStagesHTML(stages={}){
    const names={preparation:'Подготовка',review:'Ревью',runtime:'Выполнение',install:'Установка'},labels={NOT_RUN:'Не запускалось',unknown:'Нет подтверждения',PASS:'Пройдено',FAIL:'Не пройдено'};
    return '<section aria-label="Этапы проверки и поставки"><h3>Этапы проверки и поставки</h3><dl>'+Object.entries(names).map(([key,name])=>'<div class="setting-row"><dt>'+name+'</dt><dd data-release-stage="'+key+'">'+esc(labels[stages[key]?.state]||labels.unknown)+'</dd></div>').join('')+'</dl><p class="small muted">Принятое ревью не означает, что результат выполнен или обновление установлено.</p></section>';
  }
  function timingHTML(timing){
    if(!timing)return '<p class="muted">Время направления: нет данных.</p>';
    const labels={wallMs:'Окно наблюдений',activeMs:'Выполнение',waitOnlyMs:'Только ожидание',unknownMs:'Активность неизвестна'},linked=timing.coverage.kind==='linked-work-cycle';
    return '<section aria-label="Время направления"><h3>Цикл направления</h3><dl>'+Object.entries(labels).map(([key,label])=>'<div class="setting-row"><dt>'+label+'</dt><dd data-timing="'+key+'">'+esc((timing[key]/1000).toFixed(1))+' с</dd></div>').join('')+'</dl><p class="small muted">Наблюдаемых запусков: '+esc(timing.counts.jobs.known)+'. '+(linked?'Связанных сборок: '+esc(timing.coverage.linkedBuilds)+', обновлений и откатов: '+esc(timing.coverage.linkedUpdates)+'. Подтверждений и ответов: '+esc(timing.counts.manualInterventions.known)+'. Это нижние границы по сохранённой истории, не измерение человеческого труда. Окно может включать поставку после завершения направления.':'Сборка и установка вне этого отчёта.')+' Выполнение не означает загрузку CPU. Перекрывающиеся интервалы считаются один раз.</p>'+(timing.coverage.ambiguousUpdates?'<p class="muted">Неоднозначные связи установщика не включены в цикл.</p>':'')+(timing.coverage.droppedIntervals||timing.coverage.omittedEvents?'<p class="muted">Часть истории за пределами лимита. Непокрытое время остаётся неизвестным.</p>':'')+(timing.input?'<details><summary>Данные для повторного расчёта</summary><pre class="runtime-diff">'+esc(JSON.stringify(timing.input,null,2))+'</pre></details>':'')+'</section>';
  }
  async function showResult(row){
    const r=await api('resultDetail',row.project.root,row.id);
    const files=[...new Set([...r.artifacts,...r.checks.flatMap(c=>c.evidence.map(e=>e.path).filter(Boolean))])];
    let conflicts=null,diff=null;
    if(r.workspace?.status==='conflict')conflicts=await api('workspaceConflicts',r.project.root,r.id);
    if(r.workspace&&!r.workspace.archivedAt)diff=await api('workspaceDiff',r.project.root,r.id);
    dialog(r.title,'<p>'+esc(r.summary||status[r.status]||r.status)+'</p>'+
      (r.acceptanceCurrent?'<p class="saved-label">Ревью принято</p>':r.acceptanceReason?'<p class="muted">'+esc(r.acceptanceReason)+'</p>':'')+
      releaseStagesHTML(r.releaseStages)+
      timingHTML(r.timing)+
      r.checks.map(c=>'<p><strong>'+esc(role[c.role]||c.role)+'</strong> · '+esc(status[c.verdict]||'Ожидает отчёта')+'<br>'+esc(c.summary||'')+'</p>').join('')+
      r.findings.map(f=>'<p class="error-text">'+esc(f.title)+'</p>').join('')+
      files.map((file,i)=>button(file,'result-file',i)).join(' ')+
      (diff?'<details><summary>Изменения</summary><pre class="runtime-diff">'+esc(diff.patch||diff.text||'Изменений пока нет')+'</pre></details>':'')+
      (conflicts?.proposals||[]).map((p,i)=>'<details><summary>Конфликт · '+esc(p.paths.join(', '))+'</summary><pre class="runtime-diff">'+esc(p.patch)+'</pre>'+button('Назначить исполнителя','resolve-conflict',i)+'</details>').join('')+
      (r.reportText?'<details><summary>Отчёт супервизора</summary><pre class="runtime-diff">'+esc(r.reportText)+'</pre></details>':'')+
      (r.decisions.length?button('К запросам','result-requests','yes'):''),
      m=>{
        m.querySelectorAll('[data-result-file]').forEach(b=>b.onclick=()=>api('reveal',r.project.root,files[Number(b.dataset.resultFile)]).catch(error));
        const requests=m.querySelector('[data-result-requests]');
        if(requests)requests.onclick=()=>{closeModal();navigate('requests',state.coordinator).catch(error);};
        m.querySelectorAll('[data-resolve-conflict]').forEach(b=>b.onclick=async()=>{b.disabled=true;try{await api('workspaceResolve',r.project.root,r.id,conflicts.proposals[Number(b.dataset.resolveConflict)].workerId);closeModal();toast('Исполнитель поставлен в очередь');}catch(e){error(e);b.disabled=false;}});
      });
  }
  function showBrief(item){
    const projectRoot=root();
    dialog(item.title,'<p class="badge">'+esc(status[item.status])+'</p><pre class="runtime-diff">'+esc(item.text)+'</pre><h3>Источники</h3>'+
      item.sources.map((s,i)=>'<p>'+esc(s.path||s.type+' · '+s.id)+(s.current?'':' · изменён')+' '+(s.type==='file'&&s.current?button('Показать','brief-source',i):'')+'</p>').join('')+
      (item.status==='draft'?button('Подтвердить после проверки источников','brief-verify','yes'):''),
      m=>{
        m.querySelectorAll('[data-brief-source]').forEach(b=>b.onclick=()=>api('reveal',projectRoot,item.sources[Number(b.dataset.briefSource)].path).catch(error));
        const verify=m.querySelector('[data-brief-verify]');
        if(verify)verify.onclick=async()=>{verify.disabled=true;try{await api('briefVerify',projectRoot,item.path,item.hash);closeModal();await reload();}catch(e){error(e);verify.disabled=false;}};
      });
  }
  async function reload(){
    const page=state.page,project=state.project,result=await fetchPage(page,project,filter);
    if(page===state.page&&project.root===root()){value=result;render();}
  }
  function bindPage(){
    on('[data-result]','click',(_e,b)=>showResult(value[Number(b.dataset.result)]));
    on('[data-brief]','click',(_e,b)=>showBrief(value.entries[Number(b.dataset.brief)]));
    on('#brief-search','submit',async e=>{e.preventDefault();filter=String(new FormData(e.target).get('query')||'');await reload();});
    on('[data-health-refresh]','click',async()=>{await api('connectionHealthList',root(),true);await reload();});
    on('[data-health-export]','click',async()=>{if(await api('connectionHealthExport',root()))toast('Отчёт сохранён');});
    on('[data-health-reconnect]','click',async()=>{await api('agentReconnect',root());toast('Агент переподключён');});
    on('[data-health-check]','click',async(_e,b)=>{if(pending)return;pending=true;b.disabled=true;b.textContent='Проверяем…';try{await api('connectionHealthCheck',root(),b.dataset.healthCheck);await reload();}finally{pending=false;b.disabled=false;}});
  }
  async function cleanup(projectRoot){
    const p=await api('workspaceCleanupPreview',projectRoot),format=n=>(n/1024**2).toFixed(1)+' МБ';
    dialog('Очистка рабочих копий','<p>'+p.candidates.length+' завершённых рабочих копий · '+format(p.bytes)+'</p>'+
      p.skipped.map(s=>'<p class="small muted">'+esc(s.reason)+'</p>').join('')+
      (p.candidates.length?'<p>Перед очисткой будет создана полная проверенная копия проекта.</p>'+button('Создать копию и очистить','cleanup-apply','yes'):''),m=>{
      const action=m.querySelector('[data-cleanup-apply]');if(!action)return;
      action.onclick=async()=>{action.disabled=true;try{const result=await api('workspaceCleanupApply',projectRoot,p.token);closeModal();toast('Очищено рабочих копий: '+result.removed);}catch(e){error(e);}};
    });
  }
})();
