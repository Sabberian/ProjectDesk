/* Bound the number of rendered cards and thumbnails; all source records remain intact. */
(()=>{
  const baseFilesView=filesView,baseBind=bind;let boardSignature='',boardProject='',boardPages={},taskType='',folderKey='',fileQuery='',fileKind='all',filePage=0;
  const pageSize=100,columnSize=30;
  const fileKinds={all:'Все файлы',image:'Изображения',document:'Документы',code:'Код',folder:'Папки'};
  const isKind=f=>fileKind==='all'||fileKind==='folder'&&f.directory||!f.directory&&(fileKind==='image'?/\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name):fileKind==='document'?/\.(pdf|html?|md|txt|docx?|xlsx?|csv)$/i.test(f.name):fileKind==='code'?/\.(js|mjs|cjs|jsx|ts|tsx|css|json|lua|luau|py|cs|c|cpp|h|shader|xml|yml|yaml)$/i.test(f.name):false);
  board=function(){
    if(boardProject!==state.project.id){boardProject=state.project.id;taskType='';}
    const signature=JSON.stringify([state.project.id,state.filter,state.priority,taskType]);if(signature!==boardSignature){boardSignature=signature;boardPages={};}
    const all=state.snapshot.tasks,types=[...new Set(all.map(t=>t.type))].sort((a,b)=>a.localeCompare(b));
    const query=state.filter.toLocaleLowerCase('ru');
    const tasks=all.filter(t=>(!query||`${t.title} ${t.description}`.toLocaleLowerCase('ru').includes(query))&&(state.priority==='all'||t.priority===state.priority)&&(taskType===''||t.type===taskType));
    const filtered=!!state.filter||state.priority!=='all'||taskType!=='';
    return heading('Задачи','Доска отражает работу. Поручения агенту отправляй в чате.','<button class="primary" id="new-task">＋ Задача</button>')+
      `<div class="board-tools large-board-tools"><input id="task-search" aria-label="Поиск задач" placeholder="Поиск по задачам" value="${esc(state.filter)}"><select id="priority-filter" aria-label="Фильтр приоритета">${options({all:'Все приоритеты',...priorities},state.priority)}</select><select id="task-type-filter" aria-label="Фильтр типа задачи"><option value="">Все типы</option>${types.map(t=>`<option value="${esc(t)}" ${taskType===t?'selected':''}>${esc(t)}</option>`).join('')}</select>${filtered?'<button class="secondary" id="clear-board-filters">Сбросить фильтры</button>':''}</div><p class="small muted" role="status">${filtered?'Найдено · '+tasks.length+' из '+all.length:'Всего задач · '+all.length}${tasks.length>columnSize?' · до '+columnSize+' карточек на страницу колонки':''}</p>`+
      `<div class="board">${Object.entries(statuses).map(([status,label])=>{
        const column=tasks.filter(t=>t.status===status),last=Math.max(0,Math.ceil(column.length/columnSize)-1),page=boardPages[status]=Math.min(boardPages[status]||0,last),visible=column.slice(page*columnSize,(page+1)*columnSize);
        return `<section class="column" data-status="${status}"><div class="column-title"><span class="dot ${status==='active'?'':'off'}"></span>${label}<span class="count">${column.length}</span></div>${column.length>columnSize?`<div class="column-pagination"><button class="secondary" data-board-page="${status}" data-step="-1" aria-label="Предыдущая страница: ${label}" ${page===0?'disabled':''}>←</button><span class="small muted">${page+1} / ${last+1}</span><button class="secondary" data-board-page="${status}" data-step="1" aria-label="Следующая страница: ${label}" ${page===last?'disabled':''}>→</button></div>`:''}${visible.map(t=>`<article class="task-card" draggable="true" data-task="${t.id}" tabindex="0" role="button"><div class="task-meta"><span>${esc(t.type)}</span>${t.parentId?'<span>↳ Подзадача</span>':''}</div><h3>${esc(t.title)}</h3>${t.description?`<p>${esc(t.description.slice(0,220))}${t.description.length>220?'…':''}</p>`:''}<div class="task-meta"><span class="priority-${t.priority}">${priorities[t.priority]}</span><span>${t.comments.length?'◌ '+t.comments.length:''} ${t.attachments?.length?'▱ '+t.attachments.length:''}</span></div></article>`).join('')}${!column.length?'<p class="small muted column-empty">Задач нет</p>':''}<button class="column-add" data-add-status="${status}">＋ Добавить задачу</button></section>`;
      }).join('')}</div>`;
  };
  filesView=function(){
    const key=state.project.id+':'+state.folder;if(key!==folderKey){folderKey=key;fileQuery='';fileKind='all';filePage=0;}
    const all=state.files,filtered=all.filter(f=>(!fileQuery||f.name.toLocaleLowerCase('ru').includes(fileQuery.toLocaleLowerCase('ru')))&&isKind(f));
    const last=Math.max(0,Math.ceil(filtered.length/pageSize)-1);filePage=Math.min(filePage,last);
    let html;state.files=filtered.slice(filePage*pageSize,(filePage+1)*pageSize);try{html=baseFilesView();}finally{state.files=all;}
    if(!filtered.length&&all.length)html=html.replace('Папка пуста','Нет файлов по фильтру');
    const controls=`<div class="file-filters"><input id="file-filter" aria-label="Поиск в текущей папке" placeholder="Имя файла в текущей папке" value="${esc(fileQuery)}"><select id="file-kind-filter" aria-label="Тип файлов">${options(fileKinds,fileKind)}</select>${fileQuery||fileKind!=='all'?'<button class="secondary" id="clear-file-filters">Сбросить фильтры</button>':''}</div><div class="file-pagination"><span class="small muted" role="status">${filtered.length?filePage*pageSize+1:0}–${Math.min(filtered.length,(filePage+1)*pageSize)} из ${filtered.length} · всего в папке: ${all.length}</span><div class="toolbar"><button class="secondary" id="files-prev" ${filePage===0?'disabled':''}>Назад</button><span class="small muted">${filePage+1} / ${last+1}</span><button class="secondary" id="files-next" ${filePage===last?'disabled':''}>Дальше</button></div></div>`;
    return html.replace('<div class="file-layout">',controls+'<div class="file-layout">');
  };
  bind=function(){baseBind();
    on('#task-type-filter','change',e=>{taskType=e.target.value;render();});
    on('#clear-board-filters','click',()=>{state.filter='';state.priority='all';taskType='';render();});
    on('[data-board-page]','click',(_e,el)=>{boardPages[el.dataset.boardPage]=(boardPages[el.dataset.boardPage]||0)+Number(el.dataset.step);render();});
    on('#file-filter','input',e=>{const position=e.target.selectionStart;fileQuery=e.target.value;filePage=0;render();$('#file-filter').focus();$('#file-filter').setSelectionRange(position,position);});
    on('#file-kind-filter','change',e=>{fileKind=e.target.value;filePage=0;render();});
    on('#clear-file-filters','click',()=>{fileKind='all';fileQuery='';filePage=0;render();});
    on('#files-prev','click',()=>{filePage=Math.max(0,filePage-1);render();});on('#files-next','click',()=>{filePage++;render();});
  };
})();
