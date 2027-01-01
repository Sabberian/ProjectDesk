/* Navigate through the original controls, including their unsaved-change guards. */
(()=>{
  const draw=render;
  const dialog=document.createElement('dialog');
  dialog.id='section-picker';
  dialog.setAttribute('aria-labelledby','section-heading');
  dialog.innerHTML='<header><h2 id="section-heading">Перейти к разделу</h2><button type="button" class="secondary">Закрыть</button></header>'+
    '<input type="search" aria-label="Найти раздел или проект" placeholder="Название раздела или проекта">'+
    '<p role="status" class="muted"></p><div class="section-links"></div>';
  document.body.append(dialog);
  const input=dialog.querySelector('input'), list=dialog.querySelector('.section-links');
  dialog.querySelector('button').onclick=()=>dialog.close();
  function entries(){
    const items=[];
    for(const control of document.querySelectorAll('.sidebar button.nav:not(:disabled)')){
      if(control.hidden||control.id==='new-side')continue;
      const label=control.cloneNode(true);
      label.querySelectorAll('.symbol,.badge,.request-count,svg').forEach(el=>el.remove());
      const name=label.textContent.trim()||control.title;
      if(name)items.push({name,control,kind:control.dataset.project?'Проект':'Раздел'});
    }
    return items;
  }
  function search(){
    const query=input.value.trim().toLocaleLowerCase('ru');
    list.replaceChildren();
    for(const {name,control,kind} of entries()){
      if(!name.toLocaleLowerCase('ru').includes(query))continue;
      const button=document.createElement('button'), hint=document.createElement('small');
      button.type='button';
      button.textContent=name;
      hint.textContent=control.classList.contains('active')?'Открыто':kind;
      button.append(hint);
      button.onclick=()=>{
        const current=entries().find(e=>e.name===name&&e.kind===kind&&e.control.id===control.id&&e.control.dataset.project===control.dataset.project);
        if(!current){search();return;}
        dialog.close();current.control.click();
      };
      list.append(button);
    }
    dialog.querySelector('[role=status]').textContent=list.childElementCount?'Найдено · '+list.childElementCount:'Ничего не найдено. Измените запрос.';
  }
  function open(){
    if(document.querySelector('dialog[open]'))return;
    input.value='';search();dialog.showModal();input.focus();
  }
  input.oninput=search;
  dialog.addEventListener('keydown',e=>{
    e.stopPropagation();
    if(e.isComposing)return;
    if(e.key==='Enter'&&e.target===input){e.preventDefault();list.firstElementChild?.click();}
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){
      e.preventDefault();
      const down=e.key==='ArrowDown';
      if(e.target!==input&&!list.contains(e.target))return;
      const next=e.target===input?(down?list.firstElementChild:list.lastElementChild):
        (down?e.target.nextElementSibling:e.target.previousElementSibling);
      (next||input).focus();
    }
  });
  document.addEventListener('keydown',e=>{
    if(e.ctrlKey&&e.shiftKey&&!e.altKey&&e.code==='KeyP'){e.preventDefault();open();}
  });
  render=function(){
    draw();
    const brand=$('.sidebar .brand');
    if(!brand)return;
    const jump=document.createElement('button');
    jump.id='open-sections';jump.type='button';
    jump.title='Разделы и проекты (Ctrl+Shift+P)';
    jump.setAttribute('aria-label','Разделы и проекты');
    jump.setAttribute('aria-keyshortcuts','Control+Shift+P');
    jump.setAttribute('aria-haspopup','dialog');
    jump.innerHTML='<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/></svg><span>Перейти к…</span>';
    jump.onclick=open;
    brand.after(jump);
    const content=$('.content');
    if(content)content.dataset.section=state.page;
    const active=$('.sidebar .nav.active:not(.project-nav)');
    if(active)active.setAttribute('aria-current','page');
    if(state.page==='board'){
      const board=$('.board');
      if(board){
        const shortcuts=document.createElement('nav');
        shortcuts.className='column-jumps';shortcuts.setAttribute('aria-label','Перейти к колонке');
        board.querySelectorAll('.column').forEach(column=>{
          const button=document.createElement('button');
          button.type='button';
          button.textContent=statuses[column.dataset.status]+' · '+column.querySelector('.count').textContent;
          button.onclick=()=>{
            column.tabIndex=-1;
            column.focus({preventScroll:true});
            column.scrollIntoView({block:'nearest',inline:'center'});
          };
          shortcuts.append(button);
        });
        board.before(shortcuts);
      }
    }
    if(state.page!=='settings')return;
    const sections=[...document.querySelectorAll('.settings-panel > .setting-box, #content > .setting-box')];
    if(sections.length<3)return;
    const shortcuts=document.createElement('nav');
    shortcuts.className='settings-jumps';shortcuts.setAttribute('aria-label','Разделы настроек');
    const names={'update-panel':'Обновления','resource-memory':'Оперативная память'};
    for(const heading of sections){
      const label=names[heading.id]||heading.querySelector('h2,h3')?.textContent;
      if(!label)continue;
      const button=document.createElement('button');
      button.type='button';button.textContent=label;
      button.onclick=()=>{
        const parent=heading.closest('details');if(parent)parent.open=true;
        heading.tabIndex=-1;heading.focus({preventScroll:true});heading.scrollIntoView({block:'start'});
      };
      shortcuts.append(button);
    }
    $('.settings-panel').before(shortcuts);
  };
})();
