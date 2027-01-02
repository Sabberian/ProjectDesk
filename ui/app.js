const api=(name,...args)=>window.desk.invoke(name,...args);
const $=s=>document.querySelector(s);
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const statuses={planned:'Запланировано',active:'В работе',waiting:'Нужен ответ',done:'Готово',cancelled:'Отменено',superseded:'Заменено'};
const priorities={low:'Низкий',normal:'Обычный',high:'Высокий',urgent:'Срочный'};
const sections={notes:'Заметки',knowledge:'Память и решения',instructions:'Твои инструкции',skills:'Скиллы'};
let state={projects:[],project:null,page:'home',snapshot:null,settings:{},account:null,limits:null,error:null,folder:'files',files:[],tabs:[],tab:null,draft:{},streams:{},activity:{},filter:'',priority:'all',doc:null,docText:'',docDirty:false};
try{state.draft=JSON.parse(localStorage.getItem('drafts')||'{}');}catch{}
function saveDrafts(){localStorage.setItem('drafts',JSON.stringify(state.draft));}
window.addEventListener('beforeunload',e=>{saveDrafts();if(state.docDirty){e.preventDefault();e.returnValue=false;}});
let toastTimer;let navigationVersion=0;
function toast(text){$('#toast').textContent=deskMessage(text);$('#toast').style.display='block';clearTimeout(toastTimer);toastTimer=setTimeout(()=>$('#toast').style.display='none',4500);}
function error(e){toast(e.message||String(e));}
function options(map,selected){return Object.entries(map).map(([k,v])=>`<option value="${esc(k)}" ${k===selected?'selected':''}>${esc(v)}</option>`).join('');}
function quotaWindows(){return QuotaFormat.windows(state.limits);}
function quotaText(){const windows=quotaWindows();return windows.length?`${Math.round(Math.min(...windows.map(w=>w.remaining)))}% осталось`:'Лимиты недоступны';}
function busy(){return state.snapshot?.runtime?.status==='working';}
function fileUrl(relative){return `projectfile://${state.project.id}/${relative.split('/').map(encodeURIComponent).join('/')}`;}
async function refresh(){const root=state.project?.root;state.projects=await api('projects');if(root&&state.project?.root===root){const page=state.page,snapshot=await api('snapshot',root,page);if(state.project?.root===root&&page===state.page){state.snapshot=snapshot;state.project=snapshot.project;}}}
async function navigate(page,project=state.project,request=++navigationVersion){
  if(request!==navigationVersion)return;
  if(state.docDirty&&!confirm('В заметке есть несохранённые изменения. Перейти без сохранения?'))return;
  const snapshot=project?await api('snapshot',project.root,page):null,files=page==='files'?await api('files',project.root,'files'):[];
  if(request!==navigationVersion)return;
  state.docDirty=false;state.doc=null;if(state.project?.id!==project?.id)state.streams={};state.project=project;state.page=page;state.tabs=[];state.tab=null;state.folder='files';state.filter='';state.snapshot=snapshot;state.files=files;render();
}
function navItem(page,icon,title){return `<button class="nav ${state.page===page?'active':''}" data-nav="${page}"><span class="symbol" aria-hidden="true">${icon}</span>${title}</button>`;}
function render(){
  const p=state.project;
  $('#app').innerHTML=`<div class="layout"><aside class="sidebar"><div class="brand"><span class="brandmark">▧</span>Project Desk</div>${navItem('home','▦','Все проекты')}${p?`<div class="nav-section">Рабочее пространство</div>${navItem('overview','◈','Обзор проекта')}${navItem('chat','✧','Чат с агентом')}${navItem('board','▤','Задачи')}${navItem('files','▱','Файлы')}${navItem('notes','≡','Заметки и контекст')}`:''}<div class="nav-section">Проекты</div>${state.projects.map(x=>`<button class="nav project-nav ${p?.id===x.id?'active':''}" data-project="${esc(x.id)}"><span class="symbol">◇</span><span class="project-nav-name">${esc(x.name)}</span></button>`).join('')}<button class="nav" id="new-side"><span class="symbol">＋</span>Новый проект</button><div class="sidebar-bottom">${navItem('settings','⚙','Настройки')}<div class="account-mini"><div><span class="dot ${state.account?'':'off'}"></span>${state.account?`ChatGPT ${esc(state.account.plan||'')}`:'ChatGPT не подключён'}</div><div class="small muted" style="margin-top:5px">${esc(quotaText())}</div></div></div></aside><main class="main"><header class="topbar"><div class="breadcrumbs"><span>${p&&state.page!=='home'&&state.page!=='settings'?esc(p.name):'Рабочее пространство'}</span><span>/</span><strong>${({home:'Проекты',overview:'Обзор',chat:'Чат',board:'Задачи',files:'Файлы',notes:'Заметки и контекст',settings:'Настройки'})[state.page]}</strong></div><div class="top-actions">${p&&state.page!=='home'&&state.page!=='settings'?`<span class="small muted"><span class="dot ${busy()?'':'off'}"></span>${busy()?'Агент работает':state.snapshot?.runtime?.status==='paused'?'Приостановлен':state.account?'Агент готов':'Нет активного запуска'}</span><button class="secondary" id="project-folder">Открыть папку</button>`:'<span class="small muted">Локально · Windows</span>'}</div></header><section class="content ${state.page==='chat'?'chat-content':''}" id="content">${content()}</section></main></div>`;
  bind();
}
function heading(title,subtitle,actions=''){return `<div class="page-heading"><div><h1>${title}</h1><p>${subtitle}</p></div><div class="toolbar">${actions}</div></div>`;}
function content(){switch(state.page){case'home':return home();case'overview':return overview();case'board':return board();case'chat':return chatView();case'files':return filesView();case'notes':return notesView();case'settings':return settingsView();}}
function home(){
  const ps=state.projects;return heading('Твои проекты','Всё, над чем вы работаете вместе с AI.','<button class="secondary" id="open-project">Открыть проект</button><button class="primary" id="create-project">＋ Новый проект</button>')+(ps.length?`<div class="stats"><div class="stat"><strong>${ps.length}</strong><span>Проекты</span></div><div class="stat"><strong>${ps.reduce((n,p)=>n+(p.active||0),0)}</strong><span>Задачи в работе</span></div><div class="stat"><strong>${ps.filter(p=>p.status==='working').length}</strong><span>Проекты с активным агентом</span></div><div class="stat"><strong>${ps.reduce((n,p)=>n+(p.waiting||0),0)}</strong><span>Задачи в ожидании</span></div></div><div class="project-grid">${ps.map(p=>`<article class="project-card" tabindex="0" role="button" data-project="${esc(p.id)}"><div class="project-icon">◇</div><h2>${esc(p.name)}</h2><div class="muted">${esc(p.error||p.description||'Локальный проект')}</div><div class="card-footer"><span>Задач · ${p.total||0} / В работе · ${p.active||0}</span><span><span class="dot ${p.status==='working'?'':'off'}"></span>${({working:'Агент работает',waiting:'Нужен ответ',paused:'Приостановлен',connecting:'Подключается'})[p.status]||(p.closedAt?'Закрыт':p.error?'Ошибка':'Агент не запущен')}</span></div></article>`).join('')}</div>`:`<div class="empty"><div class="large-icon">◇</div><h2>Место для следующего проекта</h2><p>Создай проект, собери материалы и начни разговор с агентом. Задачи, заметки и результаты останутся в одной папке.</p><button class="primary" id="create-empty">Создать первый проект</button></div>`);
}
function approvals(){const requests=state.snapshot.requests;return requests.length?`<div class="approvals"><strong>Требуется твоё подтверждение · ${requests.length}</strong>${requests.map(r=>`<div class="approval" data-approval="${esc(r.id)}"><p>${esc(r.label)}: ${esc(r.data.path||r.data.title||'')}</p><details data-ui-detail="approval-${esc(r.id)}"><summary>Посмотреть предлагаемое изменение</summary><pre>${esc(r.data.text||r.data.description||JSON.stringify(r.data,null,2))}</pre></details><div class="toolbar"><button class="primary" data-approve="${r.id}">Подтвердить</button><button class="secondary" data-decline="${r.id}">Отклонить</button></div></div>`).join('')}</div>`:'';}
function overview(){const s=state.snapshot;return heading(esc(state.project.name),esc(state.project.description||'Контекст, задачи и результаты проекта'),'<button class="primary" data-nav="chat">Открыть чат</button>')+approvals()+`<div class="stats">${Object.entries(statuses).map(([k,v])=>`<div class="stat"><strong>${s.tasks.filter(t=>t.status===k).length}</strong><span>${v.toLowerCase()}</span></div>`).join('')}</div><h2>Текущая работа</h2>${s.tasks.filter(t=>t.status!=='done').slice(0,8).map(t=>`<div class="task-row"><button data-task="${t.id}">${esc(t.title)}</button><span class="badge">${statuses[t.status]}</span></div>`).join('')||'<p class="muted">Пока нет открытых задач. Создай задачу на доске или поручение в чате.</p>'}<div class="overview-tasks"><h2>Контекст проекта</h2><p class="muted">${s.documents.length} документов · инструкции, решения, заметки и скиллы</p><button class="secondary" data-nav="notes">Открыть контекст</button></div>${s.runtime.reason?`<div class="setting-box checkpoints"><h3>Последняя остановка</h3><p class="muted">${esc(s.runtime.reason)}</p></div>`:''}`;}
function board(){const tasks=state.snapshot.tasks.filter(t=>(!state.filter||`${t.title} ${t.description}`.toLowerCase().includes(state.filter.toLowerCase()))&&(state.priority==='all'||t.priority===state.priority));return heading('Задачи','Доска отражает работу. Поручения агенту отправляй в чате.','<button class="primary" id="new-task">＋ Задача</button>')+`<div class="board-tools"><input id="task-search" aria-label="Поиск задач" placeholder="Поиск по задачам" value="${esc(state.filter)}"><select id="priority-filter" aria-label="Фильтр приоритета">${options({all:'Все приоритеты',...priorities},state.priority)}</select></div><div class="board">${Object.entries(statuses).map(([k,v])=>`<section class="column" data-status="${k}"><div class="column-title"><span class="dot ${k==='active'?'':'off'}"></span>${v}<span class="count">${tasks.filter(t=>t.status===k).length}</span></div>${tasks.filter(t=>t.status===k).map(t=>`<article class="task-card" draggable="true" data-task="${t.id}" tabindex="0" role="button"><div class="task-meta" style="margin-bottom:10px"><span>${esc(t.type)}</span>${t.parentId?'<span>↳ Подзадача</span>':''}</div><h3>${esc(t.title)}</h3>${t.description?`<p>${esc(t.description)}</p>`:''}<div class="task-meta"><span class="priority-${t.priority}">${priorities[t.priority]}</span><span>${t.comments.length?'◌ '+t.comments.length:''} ${t.attachments?.length?'▱ '+t.attachments.length:''}</span></div></article>`).join('')}<button class="column-add" data-add-status="${k}">＋ Добавить задачу</button></section>`).join('')}</div>`;}
function chatView(){const messages=state.snapshot.chat;return `<div class="chat-layout">${approvals()}<div class="chat-messages">${messages.length?messages.map(m=>`<article class="message ${esc(m.role)}"><div class="role">${m.role==='user'?'Ты':m.role==='assistant'?'Агент':'Система'}</div><div class="message-text chat-markdown">${chatMarkdownHTML(m.text,m.role)}</div></article>`).join(''):`<div class="empty"><div class="large-icon">✧</div><h2>С чего начнём?</h2><p>Расскажи агенту о проекте или укажи задачу для выполнения. Он сможет использовать контекст, обновлять доску и сохранять результаты.</p></div>`}${Object.entries(state.streams).filter(([key])=>key.startsWith(state.project.id+':')).map(([key,text])=>`<article class="message assistant"><div class="role">Агент</div><div class="message-text chat-markdown" id="stream-${esc(key.split(':')[1])}">${chatMarkdownHTML(text)}</div></article>`).join('')}</div><div class="activity" id="activity">${esc(state.activity[state.project.id]||'')}</div><form class="composer" id="chat-form"><textarea id="chat-input" aria-label="Сообщение агенту" placeholder="Поручи агенту работу по проекту…">\n${esc(state.draft[state.project.id]||'')}</textarea><div class="composer-footer"><span class="chat-hint">${esc(quotaText())} · ${state.settings.limitEnabled?'остановка при 10%':'ограничитель выключен'}</span>${busy()?'<button type="button" class="secondary" id="stop-agent">■ Остановить</button><button class="primary" type="submit" id="send-message">В очередь ↑</button>':'<button class="primary" type="submit" id="send-message">Отправить ↑</button>'}</div></form><p class="small muted" style="text-align:center;margin:9px 0 0">Enter — отправить · Shift + Enter — новая строка</p></div>`;}
async function openFile(relative){const f=state.files.find(f=>f.path===relative);if(!f)throw Error('Файл не найден');if(f.directory){state.folder=f.path;state.files=await api('files',state.project.root,state.folder);state.tab=null;}else{let t=state.tabs.find(t=>t.path===f.path);if(!t){t={...f};if(/\.(txt|md|json|js|ts|css|lua|luau|py|csv|xml|log|c|cpp|cs|yml|yaml)$/i.test(f.name))t.text=await api('documentRead',state.project.root,f.path);state.tabs.push(t);}state.tab=f.path;}render();}
function preview(){if(!state.tab){const images=state.files.filter(f=>!f.directory&&/\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name));return images.length?`<div class="image-grid">${images.map(f=>`<button class="image-tile" data-file="${esc(f.path)}"><img loading="lazy" src="${fileUrl(f.path)}" alt=""><span>${esc(f.name)}</span></button>`).join('')}</div>`:'<div class="empty"><h3>Файлы проекта</h3><p>Выбери файл слева или добавь материалы.</p></div>';}
  const t=state.tabs.find(t=>t.path===state.tab),url=fileUrl(state.tab);if(!t)return '';
  if(/\.(png|jpe?g|webp|gif|bmp)$/i.test(t.path))return `<img src="${url}" alt="${esc(t.name)}">`;
  if(/\.pdf$/i.test(t.path))return `<object data="${url}" type="application/pdf"><p>PDF не удалось открыть. Используй «Показать в папке».</p></object>`;
  if(/\.html?$/i.test(t.path))return `<iframe sandbox="" src="${url}" title="${esc(t.name)}" referrerpolicy="no-referrer"></iframe>`;
  if(t.text!=null)return `<pre>${esc(t.text)}</pre>`;
  return '<div class="empty"><p>Встроенный просмотр этого формата пока недоступен.</p><p>Файл можно найти через «Показать в папке».</p></div>';
}
function filesView(){return heading('Файлы','Материалы и результаты работы агента.','<button class="secondary" id="new-folder">Новая папка</button><button class="primary" id="import-files">＋ Добавить файлы</button>')+`<div class="file-layout"><div class="file-browser" data-scroll-scope="${esc(state.folder)}"><div class="file-path">${esc(state.folder)}</div>${state.folder!=='files'?'<button class="file-item" id="folder-up">↰ На уровень выше</button>':''}${state.files.map(f=>`<button class="file-item ${state.tab===f.path?'active':''}" data-file="${esc(f.path)}"><span>${f.directory?'▱':'▧'}</span><span>${esc(f.name)}</span></button>`).join('')||'<p class="small muted">Папка пуста</p>'}</div><div class="preview"><div class="tabs"><button class="tab ${!state.tab?'active':''}" id="grid-tab">Сетка</button>${state.tabs.map(t=>`<div class="tab ${state.tab===t.path?'active':''}"><button data-tab="${esc(t.path)}">${esc(t.name)}</button><button aria-label="Закрыть ${esc(t.name)}" data-close-tab="${esc(t.path)}">×</button></div>`).join('')}</div>${state.tab?`<div class="preview-actions"><button class="secondary" id="file-to-chat">Добавить в чат</button><button id="reveal-file">Показать в папке</button></div>`:''}<div class="preview-body" data-scroll-scope="${esc(state.tab||state.folder)}">${preview()}</div></div></div>`;}
function notesView(){const docs=state.snapshot.documents;return heading('Заметки и контекст','Твои инструкции и накопленные знания проекта.','<button class="secondary" id="new-document">＋ Документ</button>'+(state.doc?`<button class="primary" id="save-document">Сохранить</button>`:''))+`<div class="file-layout"><div class="file-browser">${Object.entries(sections).map(([key,name])=>`<div class="section-heading">${name}</div>${docs.filter(d=>d.section===key).map(d=>`<button class="file-item ${d.path===state.doc?'active':''}" data-doc="${esc(d.path)}"><span>≡</span><span>${esc(d.path.slice(key.length+1))}</span></button>`).join('')}`).join('')}</div><div class="preview">${state.doc?`<div class="preview-actions"><span class="small muted" style="margin-right:auto">${esc(state.doc)}</span><span class="saved-label" id="save-state">${state.docDirty?'Есть изменения':'Сохранено'}</span><button id="doc-to-chat">В чат ↗</button></div><textarea class="editor" id="doc-editor" data-scroll-scope="${esc(state.doc)}" aria-label="Текст документа" spellcheck="false">${esc(state.docText)}</textarea>`:'<div class="empty"><h3>Знания остаются в проекте</h3><p>Выбери документ или создай заметку. Картинки и документы можно хранить в файлах и добавлять в заметки ссылками.</p></div>'}</div></div>`;}
function settingsView(){return heading('Настройки','Подключение AI и управление выполнением.')+`<div class="settings-panel"><section class="setting-box"><div class="setting-row"><div><h2>ChatGPT</h2><p>${state.account?'Подключено · '+esc(state.account.plan||state.account.type):'Войди через свою подписку ChatGPT'}</p></div><button class="secondary" id="refresh-account">Обновить</button></div>${state.error?`<details class="error-text"><summary>Технические сведения</summary><p>${esc(state.error)}</p></details>`:''}<div class="toolbar" style="margin-top:12px"><button class="secondary" id="login">Войти через ChatGPT</button><button id="choose-codex">Указать codex.exe</button></div>${quotaDetailsHTML()}</section><section class="setting-box"><label class="setting-row" style="margin:0;color:inherit"><div><h3>Остановка при остатке 10%</h3><p>Сохранить контрольную точку и остановить работу. Продолжение — только вручную.</p></div><input type="checkbox" id="limit-toggle" ${state.settings.limitEnabled?'checked':''}></label><p class="small muted" style="margin:14px 0 0">Проверяем доступные окна квоты. Данные могут обновляться с задержкой; точное сохранение 10% не гарантируется.</p></section>${state.project?`<section class="setting-box"><h3>Подключение проекта через MCP</h3><p class="muted">Для внешнего MCP-клиента: команда node, аргументы — путь к mcp.cjs и папке проекта.</p><div class="path-code">node mcp.cjs "${esc(state.project.root)}"</div></section>`:''}</div>`;}
function on(selector,event,fn){document.querySelectorAll(selector).forEach(el=>el.addEventListener(event,async e=>{try{await fn(e,el);}catch(err){error(err);}}));}
function bind(){
  on('[data-nav]','click',(_e,el)=>navigate(el.dataset.nav));
  on('[data-project]','click',(_e,el)=>navigate('overview',state.projects.find(p=>p.id===el.dataset.project)));
  on('[data-project],[data-task]','keydown',(e,el)=>{if(el.tagName!=='BUTTON'&&(e.key==='Enter'||e.key===' ')){e.preventDefault();el.click();}});
  on('#new-side,#create-project,#create-empty','click',()=>newProject());
  on('#open-project','click',async()=>{const p=await api('open');if(p){await refresh();await navigate('overview',p);}});
  on('#project-folder','click',()=>api('reveal',state.project.root,'project.json'));
  on('#new-task,[data-add-status]','click',(_e,el)=>taskDialog(null,el.dataset.addStatus||'planned'));
  on('[data-task]','click',(_e,el)=>taskDialog(state.snapshot.tasks.find(t=>t.id===el.dataset.task)));
  on('#task-search','input',(e)=>{const position=e.target.selectionStart;state.filter=e.target.value;render();$('#task-search').focus();$('#task-search').setSelectionRange(position,position);});
  on('#priority-filter','change',e=>{state.priority=e.target.value;render();});
  on('.task-card','dragstart',(e,el)=>e.dataTransfer.setData('text/plain',el.dataset.task));
  on('[data-status]','dragover',e=>e.preventDefault());
  on('[data-status]','drop',async(e,el)=>{e.preventDefault();const t=state.snapshot.tasks.find(t=>t.id===e.dataTransfer.getData('text/plain'));if(t){await api('taskSave',state.project.root,{...t,status:el.dataset.status});await refresh();render();}});
  on('#chat-input','input',e=>{state.draft[state.project.id]=e.target.value;saveDrafts();});
  on('#chat-input','keydown',e=>{if(e.key==='Enter'&&!e.shiftKey){e.preventDefault();$('#chat-form').requestSubmit();}});
  on('#chat-form','submit',async e=>{e.preventDefault();const text=$('#chat-input').value;if(!text.trim())return;queueChat(state.project.root,null,text);state.draft[state.project.id]='';saveDrafts();$('#chat-input').value='';});
  on('#stop-agent','click',async()=>{await api('stop',state.project.root);await refresh();render();});
  on('#import-files','click',async()=>{await api('import',state.project.root,state.folder);state.files=await api('files',state.project.root,state.folder);render();});
  on('#new-folder','click',()=>textDialog('Новая папка','Название папки',async name=>{await api('mkdir',state.project.root,state.folder,name);state.files=await api('files',state.project.root,state.folder);render();}));
  on('[data-file]','click',(_e,el)=>openFile(el.dataset.file));
  on('#folder-up','click',async()=>{state.folder=state.folder.split('/').slice(0,-1).join('/');state.files=await api('files',state.project.root,state.folder);state.tab=null;render();});
  on('[data-tab]','click',(_e,el)=>{state.tab=el.dataset.tab;render();});
  on('[data-close-tab]','click',(_e,el)=>{state.tabs=state.tabs.filter(t=>t.path!==el.dataset.closeTab);if(state.tab===el.dataset.closeTab)state.tab=state.tabs.at(-1)?.path||null;render();});
  on('#grid-tab','click',()=>{state.tab=null;render();});
  on('#file-to-chat','click',()=>attach(state.tab));
  on('#reveal-file','click',()=>api('reveal',state.project.root,state.tab));
  on('[data-doc]','click',async(_e,el)=>{if(state.docDirty&&!confirm('Не сохранять изменения текущей записи?'))return;state.doc=el.dataset.doc;state.docText=await api('documentRead',state.project.root,state.doc);state.docDirty=false;render();});
  on('#doc-editor','input',e=>{state.docText=e.target.value;state.docDirty=true;$('#save-state').textContent='Есть изменения';});
  on('#save-document','click',async()=>{await api('documentWrite',state.project.root,state.doc,state.docText,state.docHash);state.docDirty=false;$('#save-state').textContent='Сохранено';toast('Документ сохранён');});
  on('#doc-to-chat','click',()=>attach(state.doc));
  on('#new-document','click',()=>documentDialog());
  on('#refresh-account','click',async()=>{const a=await api('account');Object.assign(state,a);render();});
  on('#login','click',async()=>{await api('login');toast('Заверши вход в браузере, затем нажми «Обновить».');});
  on('#choose-codex','click',async()=>{const r=await api('binary');if(r)Object.assign(state,r);render();});
  on('#limit-toggle','change',async e=>{state.settings.limitEnabled=await api('limit',e.target.checked);});
  on('[data-approve],[data-decline]','click',async(_e,el)=>{await api('approve',state.project.root,el.dataset.approve||el.dataset.decline,!!el.dataset.approve);await refresh();render();toast('Решение сохранено. Сообщи агенту в чате, если нужно продолжить.');});
  if(state.page==='notes'&&state.doc){
    const attachButton=document.createElement('button');attachButton.className='secondary';attachButton.textContent='Прикрепить файл';attachButton.id='attach-document';
    attachButton.onclick=async()=>{try{const files=await api('import',state.project.root,'files');if(!files.length)return;state.docText+='\n\n'+files.map(p=>`[${p.split('/').at(-1)}](${p})`).join('\n');state.docDirty=true;render();}catch(e){error(e);}};
    $('#save-document').before(attachButton);
    const links=[...state.docText.matchAll(/!?\[[^\]]*\]\((files\/[^)]+)\)/g)].map(m=>m[1]);
    if(links.length){const bar=document.createElement('div');bar.className='preview-actions';bar.style.justifyContent='flex-start';bar.style.flexWrap='wrap';
      for(const relative of [...new Set(links)]){const b=document.createElement('button');b.textContent='▱ '+relative.split('/').at(-1);b.onclick=async()=>{try{if(state.docDirty&&!confirm('Сначала сохранить заметку и открыть вложение?'))return;if(state.docDirty){await api('documentWrite',state.project.root,state.doc,state.docText,state.docHash);state.docDirty=false;}await navigate('files');state.folder=relative.split('/').slice(0,-1).join('/');state.files=await api('files',state.project.root,state.folder);render();await openFile(relative);}catch(e){error(e);}};bar.append(b);}$('.preview-actions').after(bar);
    }
  }
}
async function attach(relative){const p=state.project.root.replaceAll('\\','/')+'/'+relative;state.draft[state.project.id]=(state.draft[state.project.id]||'')+`\nФайл: ${p}\n`;await navigate('chat');$('#chat-input').focus();}
function modal(html,setup){const m=$('#modal');m.innerHTML=html;const title=m.querySelector('h2');if(title){title.id='dialog-title';m.setAttribute('aria-labelledby','dialog-title');m.removeAttribute('aria-label');}else{m.removeAttribute('aria-labelledby');m.setAttribute('aria-label','Диалог Project Desk');}m.showModal();setup?.(m);m.querySelector('input,textarea,button')?.focus();}
function closeModal(){ $('#modal').close(); }
function formModal(title,fields,onSave){modal(`<form id="dialog-form"><div class="dialog-top"><h2>${title}</h2><button type="button" id="close-dialog" aria-label="Закрыть">×</button></div>${fields}<p class="error-text" id="dialog-error" role="alert"></p><div class="dialog-actions"><button type="button" id="cancel-dialog">Отмена</button><button class="primary" type="submit">Сохранить</button></div></form>`,m=>{m.querySelector('#close-dialog').onclick=closeModal;m.querySelector('#cancel-dialog').onclick=closeModal;m.querySelector('form').onsubmit=async e=>{e.preventDefault();const button=m.querySelector('[type=submit]');button.disabled=true;try{await onSave(new FormData(e.target));closeModal();}catch(err){m.querySelector('#dialog-error').textContent=err.message;}finally{button.disabled=false;}};});}
function newProject(){formModal('Новый проект','<label for="project-name">Название</label><input id="project-name" name="name" required placeholder="Например, игра про исследование мира"><label for="project-description">Краткое описание</label><textarea id="project-description" name="description" placeholder="Что ты хочешь создать?"></textarea><p class="small muted">После сохранения выбери папку. В ней появится отдельная директория проекта.</p>',async f=>{const p=await api('create',Object.fromEntries(f));if(p){await refresh();await navigate('overview',p);}});}
function textDialog(title,label,save){formModal(title,`<label for="text-value">${label}</label><input id="text-value" name="value" required>`,f=>save(f.get('value')));}
function documentDialog(){formModal('Новый документ',`<label for="doc-section">Раздел</label><select name="section" id="doc-section">${options(sections,'notes')}</select><label for="doc-name">Название файла</label><input name="name" id="doc-name" required placeholder="Идеи персонажей"><label for="doc-body">Текст</label><textarea name="text" id="doc-body" rows="7"></textarea><p class="small muted">Вложения: сохрани файл в проекте и вставь относительный путь, например files/reference.png.</p>`,async f=>{const name=f.get('name').replace(/[<>:"/\\|?*]/g,'-').trim();if(!name)throw Error('Укажите название');const p=`${f.get('section')}/${name.endsWith('.md')?name:name+'.md'}`;if(state.snapshot.documents.some(d=>d.path===p))throw Error('Документ с таким именем уже существует');const saved=await api('documentWrite',state.project.root,p,f.get('text'),null);state.doc=p;state.docHash=saved.hash;state.docText=f.get('text');state.docDirty=false;await refresh();render();});}
function taskDialog(task=null,status='planned'){
  const taskRoot=state.project.root;let pending;
  formModal(task?'Задача':'Новая задача',`<label for="task-title">Название</label><input name="title" id="task-title" required value="${esc(task?.title||'')}"><label for="task-description">Описание</label><textarea name="description" id="task-description">${esc(task?.description||'')}</textarea><div class="form-row"><div><label for="task-status">Статус</label><select name="status" id="task-status">${options(statuses,task?.status||status)}</select></div><div><label for="task-priority">Приоритет</label><select name="priority" id="task-priority">${options(priorities,task?.priority||'normal')}</select></div></div><div class="form-row"><div><label for="task-type">Тип</label><input name="type" id="task-type" list="types" value="${esc(task?.type||'Задача')}"><datalist id="types"><option>Задача</option><option>Исследование</option><option>Генерация</option><option>Разработка</option><option>Ошибка</option></datalist></div><div><label for="task-parent">Родительская задача</label><select name="parentId" id="task-parent"><option value="">Без родителя</option>${state.snapshot.tasks.filter(t=>t.id!==task?.id).map(t=>`<option value="${t.id}" ${task?.parentId===t.id?'selected':''}>${esc(t.title)}</option>`).join('')}</select></div></div>${task?`<label>Комментарии</label>${(state.snapshot.pendingComments||[]).filter(c=>c.taskId===task.id).map(c=>`<div class="comment" role="status"><strong>${c.status==='conflict'?'Версия задачи изменилась. Комментарий сохранён отдельно':'Комментарий ожидает записи или проверки доступа'}</strong><p>${esc(c.text)}</p></div>`).join('')}${task.comments.map(c=>`<div class="comment"><small>${c.author==='user'?'Ты':'Агент'} · ${new Date(c.createdAt).toLocaleString('ru-RU')}</small>${esc(c.text)}</div>`).join('')||'<p class="small muted">Комментариев пока нет</p>'}<label for="task-comment">Добавить комментарий</label><textarea name="comment" id="task-comment" placeholder="Уточнение или пожелание агенту"></textarea>${task.attachments?.length?`<label>Результаты</label><div class="path-code">${esc(task.attachments.join('\n'))}</div>`:''}`:''}`,async f=>{const data=Object.fromEntries(f);const comment=data.comment;delete data.comment;data.parentId=data.parentId||null;if('workId'in data)data.workId=data.workId||null;if(data.dependsOn)data.dependsOn=JSON.parse(data.dependsOn);if(data.execution)data.execution=JSON.parse(data.execution);if('agentModel'in data)data.agentModel=JSON.parse(data.agentModel);
    if(state.project.root!==taskRoot)throw Error('Выберите исходный проект');
    const changed=!task||Object.keys(data).some(k=>String(task[k]??'').replaceAll('\r\n','\n')!==String(data[k]??'').replaceAll('\r\n','\n'));
    if(!changed&&comment?.trim()){
      if(pending?.text!==comment)pending={key:crypto.randomUUID(),text:comment};
      const result=await api('comment',taskRoot,task.id,comment,{key:pending.key,revision:task.revision});
      if(!result.queued&&result.status!=='delivered')throw Error('Комментарий не применён. Обновите задачу и проверьте сохранённый текст.');
    }else if(changed)await api('taskSave',taskRoot,{...task,...data,...(comment?.trim()?{appendComment:comment}:{})});
    await refresh();render();});
}
// Coalesce bursts: one in-flight snapshot instead of retaining many full
// project snapshots and response closures while the service is busy.
const snapshotPageActive=()=>!['task-status','runtime','settings','codex-archive','day'].includes(state.page);
const pendingChangedRoots=new Set();let changedLoading=false,changedTimer=null;
async function drainChanged(){
  if(changedLoading)return;changedLoading=true;
  try{
    const roots=new Set(pendingChangedRoots);pendingChangedRoots.clear();
    state.projects=await api('projects');const root=state.project?.root;
    if(root&&roots.has(root)&&snapshotPageActive()){
      const page=state.page,next=await api('snapshot',root,page),before=state.snapshot;
      if(root===state.project?.root&&page===state.page){
        state.snapshot=next;
        for(const m of next.chat)delete state.streams[state.project.id+':'+m.id];
        if(next.runtime.status!=='working')for(const key of Object.keys(state.streams))if(key.startsWith(state.project.id+':'))delete state.streams[key];
        if(!state.docDirty&&!$('#modal').open&&JSON.stringify(before)!==JSON.stringify(next))requestLiveRender();
      }
    }else if(state.page==='home')requestLiveRender();
  }catch(e){error(e);}finally{changedLoading=false;if(pendingChangedRoots.size&&!changedTimer)changedTimer=setTimeout(()=>{changedTimer=null;drainChanged();},100);}
}
window.desk.on('changed',({root})=>{pendingChangedRoots.add(root);if(!changedLoading&&!changedTimer)changedTimer=setTimeout(()=>{changedTimer=null;drainChanged();},100);});
window.desk.on('account',data=>{Object.assign(state,data);if(state.page==='settings'||state.page==='home')requestLiveRender();else if($('.account-mini'))$('.account-mini').innerHTML=`<div><span class="dot ${state.account?'':'off'}"></span>${state.account?`ChatGPT ${esc(state.account.plan||'')}`:'ChatGPT не подключён'}</div><div class="small muted" style="margin-top:5px">${esc(quotaText())}</div>`;});
window.desk.on('activity',({root,text})=>{if(root===state.project?.root){state.activity[state.project.id]=text;if($('#activity'))$('#activity').textContent=text;}});
window.desk.on('error',error);
window.desk.on('question',data=>{if(data.root!==state.project?.root||$('#modal').open){toast('Агент ожидает ответа. Открой его вопрос в проекте.');return;}if(state.page==='chat'&&state.snapshot){state.snapshot.question={id:data.id,questions:data.questions};requestLiveRender();return;}showAgentQuestion(data.root,data);});
let snapshotPolling=false;
setInterval(async()=>{if(snapshotPolling||changedLoading||document.hidden||!snapshotPageActive()||!state.project||state.docDirty||$('#modal').open||document.activeElement?.matches('textarea,input'))return;snapshotPolling=true;try{const root=state.project.root,page=state.page,next=await api('snapshot',root,page);if(root!==state.project?.root||page!==state.page)return;if(JSON.stringify(next)!==JSON.stringify(state.snapshot)){state.snapshot=next;if(state.page==='files'){const folder=state.folder,files=await api('files',root,folder);if(root!==state.project?.root||folder!==state.folder)return;state.files=files;}requestLiveRender();}}catch{}finally{snapshotPolling=false;}},2500);
window.desk.on('startupProgress',({phase,elapsedMs,attempt})=>{
 const status=$('#startup-status');
 if(!status||elapsedMs<4500||!$('#startup-retry')?.hidden)return;
 const step={launch:'Ожидаем запуска службы',handshake:'Ожидаем подтверждения подключения',connected:'Связь установлена, загружаем проекты'}[phase];
 if(!step)return;
 status.textContent='Служба отвечает дольше обычного. '+step+' · '+Math.floor(elapsedMs/1000)+' с · попытка '+attempt;
});
async function loadApplication(){
  const status=$('#startup-status');
  const retry=$('#startup-retry');
  status.textContent='Подключение к фоновой службе…';
  retry.hidden=true;
  const slow=setTimeout(()=>{
    if(!status.textContent.includes('попытка'))status.textContent='Служба отвечает дольше обычного. Подключение продолжается…';
  },5000);
  try{
    const boot=await api('bootstrap');
    Object.assign(state,boot);
    if(state.coordinator&&Array.isArray(boot.settings?.projects)){
      const initial=boot.settings.projects.slice();
      state.projects=initial;
      await navigate('chat',state.coordinator);
      const projects=await api('projects').catch(e=>{error(e);return initial;});
      if(state.projects===initial){
        state.projects=projects;
        if(state.page==='home'||initial.some((x,i)=>x.name!==projects[i]?.name||x.id!==projects[i]?.id)||projects.length!==initial.length)requestLiveRender();
      }
    }else{
      await refresh();
      if(state.coordinator)await navigate('chat',state.coordinator);
      else render();
    }
  }catch(error){
    status.textContent='Не удалось открыть приложение. '+error.message;
    retry.hidden=false;
  }finally{clearTimeout(slow);}
}
$('#startup-retry').addEventListener('click',loadApplication);
loadApplication();
