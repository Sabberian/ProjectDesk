/* Daily-work features share the same project state and IPC boundary as the core UI. */
(()=>{
  Object.assign(state,{query:'',searchResult:null,searchBusy:false,searchError:null,searchProgress:null,historyEntries:[],trashEntries:[],docMode:'edit',docHash:undefined});
  let searchGeneration=0;
  const baseContent=content,baseBind=bind,baseRender=render,baseNavigate=navigate;
  const baseDocumentDialog=documentDialog;
  documentDialog=function(){state.docHash=undefined;return baseDocumentDialog();};
  const kinds={task:'Задача',document:'Документ',file:'Файл',artifact:'Файл'};
  function searchDetails(r){return `<p class="small muted">Проверено: ${r.scanned} · Прочитано файлов: ${r.index?.read||0} · Из индекса: ${r.index?.reused||0}</p>${r.index?.warning?`<p class="small muted">${esc(r.index.warning)}</p>`:''}${r.skipped?`<details class="setting-box"><summary>Не удалось проверить: ${r.skipped}</summary>${r.issues.map(i=>`<p class="small">${esc(i.path)}: ${esc(i.error)}</p>`).join('')}</details>`:''}`;}
  async function runSearch(rebuild){
    state.query=$('#project-query').value;const generation=++searchGeneration,root=state.project.root;
    if(!state.query.trim()&&!rebuild){state.searchResult=null;state.searchError=null;state.searchBusy=false;render();$('#project-query').focus();return;}
    state.searchBusy=true;state.searchResult=null;state.searchError=null;state.searchProgress=null;render();
    try{const result=await api('search',root,state.query,rebuild);if(generation!==searchGeneration||state.project?.root!==root)return;state.searchResult=result;}
    catch(e){if(generation===searchGeneration&&state.project?.root===root)state.searchError=e.message;}
    finally{if(generation===searchGeneration){state.searchBusy=false;if(state.page==='search')render();}}
  }
  window.desk.on('search',({root,query,progress})=>{if(root!==state.project?.root||query!==state.query||!state.searchBusy)return;state.searchProgress=progress;const el=$('#search-progress');if(el)el.textContent='Проверено записей: '+progress.scanned;});
  content=function(){
    if(state.page==='search')return searchView();
    if(state.page==='history')return historyView();
    const result=baseContent();
    if(state.page==='overview'&&state.snapshot.checkpoint){const cp=state.snapshot.checkpoint;return result+`<section class="setting-box resume-card"><div class="setting-row"><h2>Точка продолжения</h2><span class="small muted">${new Date(cp.createdAt).toLocaleString('ru-RU')}</span></div><p>${esc(cp.summary||'Состояние проекта сохранено.')}</p>${cp.nextStep?`<p class="muted">Дальше: ${esc(cp.nextStep)}</p>`:''}<button class="secondary" id="resume-draft">Продолжить в чате</button></section>`;}
    return result;
  };
  navigate=async function(page,project=state.project,request){
    if(project?.root!==state.project?.root){searchGeneration++;state.searchResult=null;state.query='';state.searchBusy=false;}
    if(page==='history'&&project){const result=await Promise.all([api('history',project.root),api('trashList',project.root)]);if(request!==undefined&&request!==navigationVersion)return;[state.historyEntries,state.trashEntries]=result;}
    if(request!==undefined&&request!==navigationVersion)return;state.docHash=undefined;await baseNavigate(page,project,request);
  };
  render=function(){
    baseRender();
    if(state.project){
      const button=document.createElement('button');button.className='nav '+(state.page==='search'?'active':'');button.id='search-nav';button.innerHTML='<span class="symbol" aria-hidden="true">⌕</span>Поиск по проекту';button.onclick=()=>navigate('search').catch(error);
      const history=document.createElement('button');history.className='nav '+(state.page==='history'?'active':'');history.id='history-nav';history.innerHTML='<span class="symbol" aria-hidden="true">↶</span>История и корзина';history.onclick=()=>navigate('history').catch(error);
      const last=document.querySelector('[data-nav="notes"]');last?.after(button,history);
      if(state.page==='search')$('.breadcrumbs strong').textContent='Поиск';
      if(state.page==='history')$('.breadcrumbs strong').textContent='История';
    }
  };
  function searchView(){const r=state.searchResult;return heading('Поиск по проекту','Ищи в задачах, комментариях, заметках и текстовых файлах.',`<button class="secondary" id="rebuild-search" ${state.searchBusy?'disabled':''}>Перестроить индекс</button>`)+`<form class="search-form" id="project-search"><input id="project-query" aria-label="Поиск по проекту" placeholder="Название, фраза или фрагмент кода" value="${esc(state.query)}"><button class="primary" ${state.searchBusy?'disabled':''}>${state.searchBusy?'Ищем…':'Найти'}</button>${state.query?'<button class="secondary" type="button" id="clear-search">Очистить</button>':''}</form><div class="search-results" aria-live="polite">${state.searchBusy?`<p class="muted" role="status" id="search-progress">${state.searchProgress?'Проверено записей: '+state.searchProgress.scanned:'Проверяем файлы проекта…'}</p>`:state.searchError?`<p class="error-text" role="alert">${esc(state.searchError)}</p>`:!r?'<p class="muted">Введи запрос. Результаты будут содержать фрагмент текста и ссылку на источник.</p>':`<p class="small muted">Найдено: ${r.total||0}${r.skipped?' · не все файлы проверены':r.truncated?' · показана часть результатов':''}</p>${searchDetails(r)}${r.results.map((item,i)=>`<button class="search-result" data-result="${i}"><span class="badge">${kinds[item.kind]||item.kind}</span><strong>${esc(item.title)}</strong><span class="small muted">${esc(item.path)}</span><p>${esc(item.snippet)}</p></button>`).join('')||(!state.query.trim()?'<div class="empty"><h2>Индекс готов</h2><p>Введи запрос для поиска по проекту.</p></div>':'<div class="empty"><h2>Совпадений нет</h2><p>Попробуй другую формулировку или часть слова.</p></div>')}`}</div>`;}
  function historyView(){return heading('История и корзина','Предыдущие версии и удалённые файлы остаются в проекте.','<button class="secondary" id="reload-history">Обновить</button>')+`<div class="history-grid"><section><h2>Версии</h2><p class="small muted">Восстановление сохранит текущую версию перед заменой.</p>${state.historyEntries.slice(0,150).map(e=>`<button class="history-entry" data-version="${esc(e.id)}"><strong>${esc(e.path)}</strong><span class="small muted">${new Date(e.createdAt).toLocaleString('ru-RU')} · ${kinds[e.kind]||'Версия'}</span></button>`).join('')||'<p class="muted">Версии появятся после первого изменения документа, задачи или рабочего файла.</p>'}</section><section><h2>Корзина</h2><p class="small muted">Восстановление возвращает файл на прежнее место.</p>${state.trashEntries.map(e=>`<div class="trash-entry"><strong>${esc(e.path)}</strong><span class="small muted">${new Date(e.createdAt).toLocaleString('ru-RU')}</span><button class="secondary" data-restore-trash="${e.id}">Восстановить</button></div>`).join('')||'<p class="muted">Корзина пуста.</p>'}</section></div>`;}
  async function loadHistory(){[state.historyEntries,state.trashEntries]=await Promise.all([api('history',state.project.root),api('trashList',state.project.root)]);}
  async function openReference(relative){
    const p=decodeURIComponent(relative).replaceAll('\\','/');
    if(p.startsWith('tasks/')&&p.endsWith('.json')){await refresh();taskDialog(state.snapshot.tasks.find(t=>`tasks/${t.id}.json`===p));return;}
    if(/^(notes|instructions|knowledge|skills)\/.+\.(md|txt)$/i.test(p)){await navigate('notes');await openDocument(p);return;}
    if(!p.startsWith('files/')){toast('Эту ссылку нельзя открыть внутри проекта');return;}
    await navigate('files');state.folder=p.split('/').slice(0,-1).join('/');state.files=await api('files',state.project.root,state.folder);render();
    await openFile(p);
  }
  async function openDocument(p){
    if(state.docDirty&&!confirm('Не сохранять изменения текущей записи?'))return;
    const info=await api('documentInfo',state.project.root,p);state.doc=p;state.docText=info.text;state.docHash=info.hash;state.docDirty=false;render();
  }
  function markdown(text,container){
    const fragment=DOMPurify.sanitize(marked.parse(text,{gfm:true,breaks:false}),{RETURN_DOM_FRAGMENT:true,USE_PROFILES:{html:true},FORBID_TAGS:['form','input','button','style','iframe','object','embed'],FORBID_ATTR:['style']});
    for(const a of fragment.querySelectorAll('a')){const href=a.getAttribute('href')||'';a.removeAttribute('href');a.removeAttribute('target');
      if(/^https?:\/\//i.test(href)){a.href='#';a.dataset.external=href;}
      else if(/^(files|notes|knowledge|instructions|skills|tasks)\//.test(href)&&!href.split('/').includes('..')){a.href='#';a.dataset.reference=href;}
      else a.replaceWith(document.createTextNode(a.textContent));
    }
    for(const img of fragment.querySelectorAll('img')){const src=img.getAttribute('src')||'';if(src.startsWith('files/')&&!src.split('/').includes('..'))img.src=fileUrl(src);else{const alt=document.createElement('span');alt.className='muted';alt.textContent=img.alt||'Изображение';img.replaceWith(alt);}}
    container.replaceChildren(fragment);
    container.querySelectorAll('[data-reference]').forEach(el=>el.onclick=e=>{e.preventDefault();openReference(el.dataset.reference).catch(error);});
    container.querySelectorAll('[data-external]').forEach(el=>el.onclick=e=>{e.preventDefault();api('external',el.dataset.external).catch(error);});
  }
  bind=function(){
    baseBind();
    on('#project-search','submit',async e=>{e.preventDefault();await runSearch(false);});
    on('#rebuild-search','click',()=>runSearch(true));
    on('#clear-search','click',()=>{searchGeneration++;state.query='';state.searchResult=null;state.searchBusy=false;state.searchError=null;render();$('#project-query').focus();});
    on('[data-result]','click',async(_e,el)=>{const item=state.searchResult.results[Number(el.dataset.result)];if(item.kind==='task'){await refresh();const task=state.snapshot.tasks.find(t=>t.id===item.taskId);if(!task)throw Error('Задача больше не существует');taskDialog(task);}else await openReference(item.path);});
    on('#reload-history','click',async()=>{await loadHistory();render();});
    on('[data-version]','click',async(_e,el)=>{const v=await api('historyPreview',state.project.root,el.dataset.version);modal(`<div class="dialog-top"><h2>Предыдущая версия</h2><button id="close-version" aria-label="Закрыть">×</button></div><p class="muted">${esc(v.path)}</p>${v.text!=null?`<pre class="version-preview">${esc(v.text)}</pre>`:'<p class="muted">Двоичный файл. Можно восстановить его исходное содержимое.</p>'}${v.truncated?'<p class="small muted">Показана часть файла.</p>':''}<p class="error-text" id="restore-error"></p><div class="dialog-actions"><button class="secondary" id="cancel-version">Отмена</button><button class="primary" id="restore-version">Восстановить эту версию</button></div>`,m=>{m.querySelector('#close-version').onclick=closeModal;m.querySelector('#cancel-version').onclick=closeModal;m.querySelector('#restore-version').onclick=async()=>{try{await api('restoreVersion',state.project.root,el.dataset.version);await refresh();await loadHistory();closeModal();render();toast('Версия восстановлена');}catch(e){m.querySelector('#restore-error').textContent=e.message;}};});});
    on('[data-restore-trash]','click',async(_e,el)=>{await api('restoreTrash',state.project.root,el.dataset.restoreTrash);await refresh();await loadHistory();render();toast('Файл восстановлен');});
    on('#resume-draft','click',async()=>{const cp=state.snapshot.checkpoint;state.draft[state.project.id]=`Продолжи работу с последней точки.\nЧто сделано: ${cp.summary||'Смотри сохранённое состояние проекта.'}\nСледующий шаг: ${cp.nextStep||'Прочитай последнюю контрольную точку и уточни план.'}`;saveDrafts();await navigate('chat');$('#chat-input').focus();});
    if(state.page==='files'&&state.tab){const button=document.createElement('button');button.className='danger';button.id='trash-file';button.textContent='В корзину';button.onclick=async()=>{if(!confirm(`Переместить ${state.tab} в корзину?`))return;try{await api('trash',state.project.root,state.tab);state.tabs=state.tabs.filter(t=>t.path!==state.tab);state.tab=null;state.files=await api('files',state.project.root,state.folder);render();toast('Файл в корзине. Его можно восстановить в истории.');}catch(e){error(e);}};$('.preview-actions').append(button);}
    if(state.page==='notes'&&state.doc){
      const editor=$('#doc-editor'),actions=$('.preview-actions');
      const toggle=document.createElement('button');toggle.id='doc-mode';toggle.textContent=state.docMode==='preview'?'Редактировать':'Просмотр';actions.append(toggle);
      toggle.onclick=()=>{state.docMode=state.docMode==='edit'?'preview':'edit';render();};
      const historyButton=document.createElement('button');historyButton.textContent='Версии';historyButton.id='document-history';historyButton.onclick=async()=>{try{await loadHistory();state.historyEntries=state.historyEntries.filter(e=>e.path===state.doc);state.docDirty&&toast('Сначала сохрани изменения');if(state.docDirty)return;await baseNavigate('history');}catch(e){error(e);}};actions.append(historyButton);
      if(state.docMode==='preview'){editor.hidden=true;const preview=document.createElement('article');preview.className='markdown';preview.id='markdown-preview';preview.dataset.scrollScope=state.doc;editor.after(preview);markdown(state.docText,preview);}
      // Replace old handlers so every save uses optimistic concurrency.
      $('#save-document').replaceWith($('#save-document').cloneNode(true));
      $('#save-document').onclick=async()=>{try{const root=state.project.root,p=state.doc;const saved=await api('documentWrite',root,p,state.docText,state.docHash);state.docHash=saved.hash;state.docDirty=false;$('#save-state').textContent='Сохранено';toast('Документ сохранён');}catch(e){error(e);}};
      if(state.docHash===undefined){const root=state.project.root,p=state.doc;api('documentInfo',root,p).then(info=>{if(state.project?.root===root&&state.doc===p&&state.docHash===undefined){if(info.text===state.docText)state.docHash=info.hash;else if(!state.docDirty){state.docText=info.text;state.docHash=info.hash;render();}}}).catch(error);}
    }
    // Old document handlers were registered before us; clone buttons to replace them.
    document.querySelectorAll('[data-doc]').forEach(old=>{const b=old.cloneNode(true);old.replaceWith(b);b.onclick=()=>openDocument(b.dataset.doc).catch(error);});
    // A comparison uses the exact baseline captured when the agent requested approval.
    document.querySelectorAll('.approval').forEach((element,i)=>{const r=state.snapshot.requests[i];if(!r||!['writeDocument','editTask'].includes(r.kind))return;const details=element.querySelector('details');details.innerHTML=`<summary>Сравнить изменения</summary><div class="comparison"><section><h3>Было</h3><pre>${esc(r.beforeText??'Исходный текст не сохранён в старом запросе')}</pre></section><section><h3>Предлагает агент</h3><pre>${esc(r.afterText??r.data.text)}</pre></section></div>`;});
  };
})();
