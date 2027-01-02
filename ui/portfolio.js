/* Global coordinator navigation and a read-only copy of Codex conversations. */
(()=>{
 const baseRender=render,baseContent=content;
 let portfolio=null,portfolioSignature='',archive=null,selectedChat=null,chatPage=null,offset=0,query='',loading=false;
 const central=()=>state.project?.root===state.coordinator?.root;
 const projectStatus=p=>p.closedAt?'Закрыт':p.error?'Ошибка':p.runtime?.status==='working'?'Работает':p.pipeline?.decisions.length?'Нужно решение':'Ожидает';
 let nextPortfolioPoll=0;
 async function loadPortfolio(){if(loading||!state.coordinator||document.hidden||!central()||state.page!=='chat')return;loading=true;const started=Date.now();try{const next=await api('portfolioState');
  const onPortfolio=central()&&state.page==='chat';
  const signature=JSON.stringify([next.requests.length,onPortfolio&&next.projects.map(p=>
    [p.id,p.name,p.priority,projectStatus(p),p.activity,p.taskLinks,p.pipeline?.works,p.team?.jobs.filter(j=>['running','starting'].includes(j.status)).length])]);
  if(signature!==portfolioSignature)portfolioTasks=next.projects.flatMap(p=>(p.taskLinks||[]).map(t=>({...t,projectId:p.id})));
  portfolio=next;
  if(signature!==portfolioSignature&&!$('#modal').open){portfolioSignature=signature;requestLiveRender();}}catch(e){error(e);}finally{nextPortfolioPoll=Date.now()+Math.min(15000,Date.now()-started);loading=false;}}
 function openProject(id){const p=state.projects.find(p=>p.id===id);if(p)navigate('chat',p).catch(error);}
 content=function(){
  if(state.page!=='codex-archive')return baseContent();
  const chats=(archive||[]).filter(c=>(c.title+' '+c.cwd).toLowerCase().includes(query.toLowerCase()));
  return heading('Чаты Codex','Сохранённая копия разговоров. Исходные чаты остаются в Codex.')+'<div class="archive-toolbar"><label for="archive-search" class="sr-only">Поиск чатов</label><input id="archive-search" placeholder="Найти чат…" value="'+esc(query)+'"><button class="secondary" id="archive-import">Обновить из Codex</button><span class="small muted">'+(archive?.length??'…')+' чатов</span></div><div class="archive-layout"><aside class="archive-list">'+(archive===null?'<p role="status">Читаем историю…</p>':chats.length?chats.map(c=>'<button class="archive-chat '+(selectedChat===c.id?'selected':'')+'" data-archive-chat="'+esc(c.id)+'" title="'+esc(c.title)+'"><strong>'+esc(c.title)+'</strong><small>'+esc(c.cwd)+' · '+c.messages+' сообщений'+(c.archived?' · архив':'')+'</small></button>').join(''):'<p class="muted">Чатов пока нет. Нажми «Обновить из Codex».</p>')+'</aside><section class="archive-conversation" data-scroll-scope="'+esc(selectedChat+':'+offset)+'" aria-label="История чата">'+(chatPage?'<h2>'+esc(archive?.find(c=>c.id===selectedChat)?.title)+'</h2><button class="secondary" id="archive-continue">Обсудить с оркестратором</button><div class="archive-paging"><button id="archive-prev" '+(!offset?'disabled':'')+'>Раньше</button><span class="small muted">'+(offset+1)+'–'+Math.min(offset+40,chatPage.total)+' из '+chatPage.total+'</span><button id="archive-next" '+(chatPage.next===null?'disabled':'')+'>Позже</button></div>'+chatPage.messages.map(m=>'<article class="message '+esc(m.role)+'"><div class="role">'+(m.role==='user'?'Ты':'Агент')+' · '+esc(m.createdAt||'')+'</div><div class="chat-markdown message-text">'+(/^(<|# AGENTS)/.test(m.text)?'<details><summary>Контекст окружения</summary>'+chatMarkdownHTML(m.text)+'</details>':chatMarkdownHTML(m.text))+'</div></article>').join(''):'<div class="empty"><h3>Выбери разговор</h3><p>Доступна полная история пользовательских и ответных сообщений.</p></div>')+'</section></div>';
 };
 async function readChat(id,start=0){const data=await api('codexArchiveRead',id,start);selectedChat=id;offset=start;chatPage=data;render();}
 render=function(){
  baseRender();
  if(!state.coordinator)return;
  const sidebar=$('.sidebar'),anchor=$('.nav[data-nav=home]');
  if(anchor){const nav=document.createElement('button');nav.id='global-orchestrator-nav';nav.className='nav '+(central()&&state.page==='chat'?'active':'');nav.innerHTML='<span class="symbol" aria-hidden="true">✳</span>Общий оркестратор';nav.title='Общий оркестратор';nav.onclick=()=>navigate('chat',state.coordinator);anchor.before(nav);}
  const history=document.createElement('button');history.id='codex-archive-nav';history.className='nav '+(state.page==='codex-archive'?'active':'');history.innerHTML='<span class="symbol" aria-hidden="true">≡</span>Чаты Codex';history.title='Чаты Codex';history.onclick=async()=>{try{archive=await api('codexArchiveList');await navigate('codex-archive',state.coordinator);}catch(e){error(e);}};
  sidebar?.querySelector('.sidebar-bottom')?.before(history);
  if(!$('#requests-nav')){const nav=document.createElement('button');nav.id='requests-nav';nav.className='nav';nav.textContent='? Запросы';nav.onclick=()=>navigate('requests',state.coordinator);anchor?.after(nav);}
  const requests=$('#requests-nav');if(requests&&portfolio){const n=portfolio.requests.length;requests.innerHTML='<span class="symbol" aria-hidden="true">?</span>Запросы'+(n?'<span class="request-count">'+n+'</span>':'');requests.title='Запросы из всех проектов';}
  // Archived projects remain accessible, but never restart work merely by opening a chat.
  document.querySelectorAll('.project-nav').forEach(button=>{const p=state.projects.find(p=>p.id===button.dataset.project);if(!p)return;if(p.closedAt){button.classList.add('closed-project');button.title='Закрыт · '+p.name;}});
  if(central()){
   document.querySelectorAll('.nav[data-nav=overview],.nav[data-nav=board],.nav[data-nav=files],.nav[data-nav=notes],.nav[data-nav=search],.nav[data-nav=history],.nav[data-nav=tools],.nav[data-nav=chat],#search-nav,#history-nav,#tools-nav').forEach(n=>n.remove());
   if(state.page==='chat'){
    const toggle=$('#team-visibility');if(toggle)toggle.textContent='Проекты';
    const title=$('#orchestrator-tab');if(title)title.textContent='Общий оркестратор';
    const note=$('.orchestration-tabs .muted');if(note)note.textContent='Все проекты · единый диалог';
    const rail=$('.team-rail');if(rail){rail.setAttribute('aria-label','Проектные супервизоры');rail.innerHTML='<div class="team-title"><div><h2>Проекты</h2><p class="small muted">Супервизоры и исполнители</p></div></div>'+(portfolio?portfolio.projects.map(p=>'<div class="portfolio-project"><button class="team-worker" data-portfolio-project="'+esc(p.id)+'"><span class="team-worker-top"><strong>'+esc(p.name)+'</strong><span>'+esc(projectStatus(p))+'</span></span><span class="worker-task">'+esc(p.activity||p.pipeline?.works.filter(w=>!['done','superseded'].includes(w.status)).map(w=>w.title).join(' · ')||'Открыть чат супервизора')+'</span><small>В работе · '+((p.team?.jobs||[]).filter(j=>['running','starting'].includes(j.status)).length)+'   /   '+esc({1:'Низкий',2:'Обычный',3:'Высокий',4:'Срочный'}[p.priority]||'Обычный')+' приоритет</small></button><button class="secondary portfolio-lifecycle" aria-label="'+(p.closedAt?'Вернуть проект ':'Закрыть проект ')+esc(p.name)+'" data-project-lifecycle="'+esc(p.id)+'">'+(p.closedAt?'Вернуть проект':'Закрыть проект')+'</button></div>').join('')||'<p class="muted">Пока нет проектов. Добавьте первый в разделе «Все проекты».</p>':'<p role="status">Читаем проекты…</p>');rail.querySelectorAll('[data-portfolio-project]').forEach(b=>b.onclick=()=>openProject(b.dataset.portfolioProject));}
    const input=$('#chat-input');if(input)input.placeholder='Опиши задачу и укажи проекты…';
    const empty=$('.chat-welcome p');if(empty)empty.textContent='Управляй несколькими проектами в одном разговоре. Супервизоры ведут работу, а вопросы собираются здесь.';
   }
  }else if(state.project?.closedAt||state.projects.find(p=>p.root===state.project?.root)?.closedAt){
   const form=$('#chat-form');if(form){const note=document.createElement('p');note.className='small muted';note.textContent='Проект закрыт. История доступна; верни проект для продолжения.';form.replaceWith(note);}
  }
  document.querySelectorAll('[data-project-lifecycle]').forEach(b=>b.onclick=async()=>{const p=state.projects.find(p=>p.id===b.dataset.projectLifecycle);if(!p)return;try{if(!p.closedAt&&!confirm('Закрыть «'+p.name+'» и остановить его агентов? Файлы и история сохранятся.'))return;await api(p.closedAt?'projectReopen':'projectClose',p.root);await refresh();await loadPortfolio();render();}catch(e){error(e);}});
  if(state.page==='codex-archive'){
   const crumb=$('.breadcrumbs strong');if(crumb)crumb.textContent='Чаты Codex';
   $('#archive-search').oninput=e=>{query=e.target.value;const start=e.target.selectionStart;render();$('#archive-search').focus();$('#archive-search').setSelectionRange(start,start);};
   $('#archive-import').onclick=async()=>{const button=$('#archive-import');button.disabled=true;button.textContent='Копируем историю…';try{const r=await api('codexArchiveImport');archive=await api('codexArchiveList');render();toast('Сохранено чатов: '+r.total+(r.errors.length?' · ошибок: '+r.errors.length:''));}catch(e){error(e);render();}};
   document.querySelectorAll('[data-archive-chat]').forEach(b=>b.onclick=()=>readChat(b.dataset.archiveChat).catch(error));
   $('#archive-continue')?.addEventListener('click',async()=>{const chat=archive.find(c=>c.id===selectedChat);state.draft[state.coordinator.id]='Продолжим работу из импортированного чата Codex «'+chat.title+'» (chatId: '+chat.id+'). Сначала изучи его через codex_history, уточни актуальную цель и выбери подходящий проект. Исходная папка: '+chat.cwd;saveDrafts();await navigate('chat',state.coordinator);$('#chat-input').focus();});
   $('#archive-prev')?.addEventListener('click',()=>readChat(selectedChat,Math.max(0,offset-40)).catch(error));$('#archive-next')?.addEventListener('click',()=>readChat(selectedChat,chatPage.next).catch(error));
  }
 };
 setInterval(()=>{if(Date.now()>=nextPortfolioPoll)loadPortfolio();},2500);
})();
