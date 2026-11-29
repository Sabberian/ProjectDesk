(()=>{
  const baseRender=render,baseBind=bind;let projectId=null,page=null,cursors=[null],position=0,query='',input='',loading=false,problem=null,generation=0,scrollMode=null;
  state.chatArchive=false;
  function reset(){page=null;cursors=[null];position=0;query='';input='';loading=false;problem=null;generation++;state.chatArchive=false;}
  function latest(paint=true){reset();scrollMode='bottom';if(paint)render();}
  async function load(beforeId,newQuery=query,newPosition=position){
    if(beforeId===null&&!newQuery){latest();return;}
    const root=state.project.root,request=++generation;loading=true;problem=null;input=newQuery;render();
    try{const result=await api('chatPage',root,{beforeId,query:newQuery,limit:40});if(request!==generation||root!==state.project?.root)return;
      query=newQuery;position=newPosition;page=result;state.chatArchive=!!beforeId||!!query;scrollMode='top';
    }catch(e){if(request===generation)problem=e.message;}
    finally{if(request===generation){loading=false;if(state.page==='chat')render();}}
  }
  const role=m=>m.role==='user'?'Ты':m.role==='assistant'?'Агент':'Система';
  chatView=function(){
    if(projectId!==state.project.id){projectId=state.project.id;reset();}
    const entries=page?page.entries:state.snapshot.chat,total=page?page.total:(state.snapshot.chatHistory?.total||entries.length),next=page?page.nextBeforeId:state.snapshot.chatHistory?.nextBeforeId;
    const archive=state.chatArchive,newCount=page?Math.max(0,(state.snapshot.chatHistory?.total||0)-page.totalMessages):0;
    return `<div class="chat-layout">${approvals()}<form id="chat-history-search" class="chat-history-search"><input id="chat-history-query" aria-label="Поиск в переписке" placeholder="Поиск по переписке" maxlength="300" value="${esc(input)}"><button class="secondary" ${loading?'disabled':''}>Найти</button>${page||input?'<button type="button" class="secondary" id="chat-latest">К последним</button>':''}</form><div class="chat-history-controls"><span class="small muted" role="status">${loading?'Загружаем историю…':query?`Совпадений: ${total} · на странице: ${entries.length}`:`На странице: ${entries.length} из ${total}`}${archive?` · Архив${newCount?' · новых сообщений: '+newCount:''}`:''}</span><div class="toolbar"><button class="secondary" id="chat-older" ${!next||loading?'disabled':''}>Раньше</button><button class="secondary" id="chat-newer" ${position===0||loading?'disabled':''}>Позже</button></div></div>${problem?`<p class="error-text" role="alert">${esc(problem)}</p>`:''}<div class="chat-messages" data-chat-project="${esc(state.project.id)}">${loading?'<p class="muted">Читаем сообщения…</p>':entries.length?entries.map((m,i)=>`<article class="message ${esc(m.role)}"><div class="role">${role(m)}${m.createdAt?` <span class="small muted">${esc(new Date(m.createdAt).toLocaleString('ru-RU'))}</span>`:''}</div><div class="message-text chat-markdown">${chatMarkdownHTML(m.text)}</div>${m.truncated?`<button class="secondary" data-chat-full="${i}">Читать полный текст · ${m.totalChars} символов</button>`:''}</article>`).join(''):query?'<div class="empty"><h2>Совпадений нет</h2><p>Попробуй другую фразу или вернись к последним сообщениям.</p></div>':'<div class="empty"><h2>С чего начнём?</h2><p>Расскажи агенту о проекте или укажи задачу для выполнения.</p></div>'}${!archive?Object.entries(state.streams).filter(([key])=>key.startsWith(state.project.id+':')).map(([key,text])=>`<article class="message assistant"><div class="role">Агент</div><div class="message-text chat-markdown" id="stream-${esc(key.split(':')[1])}">${chatMarkdownHTML(text)}</div></article>`).join(''):''}</div><div class="activity" id="activity">${esc(state.activity[state.project.id]||'')}</div><form class="composer" id="chat-form"><textarea id="chat-input" aria-label="Сообщение агенту" placeholder="Поручи агенту работу по проекту…">${esc(state.draft[state.project.id]||'')}</textarea><div class="composer-footer"><span class="chat-hint">${esc(quotaText())} · ${state.settings.limitEnabled?'остановка при 10%':'ограничитель выключен'}</span>${busy()?'<button type="button" class="secondary" id="stop-agent">■ Остановить</button><button class="primary" type="submit" id="send-message">В очередь ↑</button>':'<button class="primary" type="submit" id="send-message">Отправить ↑</button>'}</div></form><p class="small muted chat-keyboard-hint">Enter — отправить · Shift + Enter — новая строка</p></div>`;
  };
  render=function(){
    const old=$('.chat-messages'),same=old?.dataset.chatProject===state.project?.id,top=old?.scrollTop||0,atEnd=!old||old.scrollHeight-top-old.clientHeight<80;
    const active=document.activeElement,focus=['chat-input','chat-history-query'].includes(active?.id)?{id:active.id,start:active.selectionStart,end:active.selectionEnd}:null;
    baseRender();const box=$('.chat-messages');if(box){if(scrollMode==='top')box.scrollTop=0;else if(scrollMode!=='bottom'&&same&&!atEnd)box.scrollTop=top;scrollMode=null;}
    if(focus){const el=document.getElementById(focus.id);el?.focus({preventScroll:true});el?.setSelectionRange(focus.start,focus.end);}
  };
  async function full(id,offset=0){
    const root=state.project.root,m=await api('chatRead',root,id,offset);if(root!==state.project?.root)return;
    modal(`<div class="dialog-top"><h2>Сообщение · ${role(m)}</h2><button id="close-full-chat" aria-label="Закрыть">×</button></div><p class="small muted">${m.offset+1}–${Math.min(m.totalChars,m.offset+m.text.length)} из ${m.totalChars} символов</p><div class="chat-full-text chat-markdown">${chatMarkdownHTML(m.text)}</div><div class="toolbar"><button class="secondary" id="chat-chunk-prev" ${m.offset===0?'disabled':''}>Предыдущая часть</button><button class="secondary" id="chat-chunk-next" ${m.nextOffset===null?'disabled':''}>Следующая часть</button></div>`,el=>{el.querySelector('#close-full-chat').onclick=closeModal;el.querySelector('#chat-chunk-prev').onclick=()=>full(id,Math.max(0,m.offset-24000)).catch(error);el.querySelector('#chat-chunk-next').onclick=()=>full(id,m.nextOffset).catch(error);});
  }
  bind=function(){baseBind();
    on('#chat-history-query','input',e=>{input=e.target.value;});
    on('#chat-history-search','submit',async e=>{e.preventDefault();cursors=[null];await load(null,input.trim(),0);});
    on('#chat-latest','click',()=>latest());
    on('#chat-older','click',async()=>{const next=page?page.nextBeforeId:state.snapshot.chatHistory.nextBeforeId;cursors[position+1]=next;await load(next,query,position+1);});
    on('#chat-newer','click',()=>load(cursors[position-1],query,position-1));
    on('[data-chat-full]','click',(_e,el)=>{const m=(page?page.entries:state.snapshot.chat)[Number(el.dataset.chatFull)];return full(m.id,m.offset||0);});
    $('#chat-form')?.addEventListener('submit',()=>latest(false),{capture:true});
  };
})();
