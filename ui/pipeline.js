/* One supervisor chat, multiple work directions, and a durable human decision inbox. */
(() => {
  const baseRender = render, baseContent = content;
  const cache = new ViewCache(3), rendered = new ViewCache(3), loading = new Set(), drafts = new Map(), sending = new Set();
  const observations = new Map();
  const workStates = { active:'В работе', waiting_user:'Нужно решение', paused:'На паузе', superseded:'Заменено', done:'Готово' };
  const phases = { specify:'Спецификация',plan:'План',tasks:'Декомпозиция',implement:'Реализация',review:'Проверка',done:'Готово' };
  let previousRoot = null, nextPoll = 0;
  const inlineState=new Map();

  async function load() {
    const root = state.project?.root;
    if (!root || document.hidden || loading.has(root)) return;
    loading.add(root);
    const started=Date.now();
    try {
      const value = await api('pipelineState', root);
      cache.set(root, value);
      const validObservations=new Set(value.decisions.filter(d=>d.answerDelivery?.status==='unknown').map(d=>root+':'+d.id));
      for(const key of observations.keys())if(key.startsWith(root+':')&&!validObservations.has(key))observations.delete(key);
      const validDrafts=new Set(value.decisions.map(d=>root+':'+d.id));
      for(const key of drafts.keys())if(key.startsWith(root+':')&&!validDrafts.has(key)&&!sending.has(key))drafts.delete(key);
      const signature = JSON.stringify(value);
      if (state.project?.root === root && rendered.get(root) !== signature && !$('#modal').open) {
        requestLiveRender();
        rendered.set(root, signature);
      }
    } catch (e) { if(state.project?.root===root)error(e); }
    finally {
      loading.delete(root);
      if(state.project?.root===root)nextPoll=Date.now()+Math.min(15000,Math.max(500,Date.now()-started));
    }
  }

  function decisionHTML(decision, first = false) {
    const root=state.project.root,work=cache.get(root)?.works.find(work=>work.id===decision.workId);
    const key=root+':'+decision.id;
    const source=(decision.projectName?decision.projectName+' · ':'')+(decision.workerId?'Исполнитель':'Супервизор');
    if(decision.kind==='sourceError')return '<article class="human-decision"><h3>'+esc(decision.projectName)+'</h3><p class="error-text">Не удалось прочитать запросы: '+esc(decision.error)+'</p></article>';
    if(decision.answerDelivery?.status==='unknown')return '<article class="human-decision"><div class="decision-meta">'+esc(source)+'</div><h3>Ответ сохранён; доставка требует сверки</h3><p>'+esc(decision.questions.map(q=>q.question).join(' · '))+'</p><p class="small muted">Проверь сохранённый результат в чате и журнале действий. Ответ или разрешение повторно не отправляются. Ручная сверка не является результатом теста или независимого ревью.</p><textarea id="answer-observation-'+esc(encodeURIComponent(key))+'" data-answer-observation="'+esc(decision.id)+'" aria-label="Результат ручной сверки" maxlength="2000" placeholder="Что проверено в чате или журнале и что произошло">'+esc(observations.get(key)||'')+'</textarea><button type="button" class="secondary" data-resolve-answer="'+esc(decision.id)+'">Сохранить результат ручной сверки</button></article>';
    if(decision.kind==='permission'){
      return '<article class="human-decision permission-decision" data-decision="'+esc(decision.id)+'"><div class="decision-meta">'+esc(source)+(work?' · '+esc(work.title):'')+'</div><h3>Подтверждение действия</h3><p>'+esc(decision.consent?.message||decision.questions[0].question)+'</p><button type="button" class="primary" data-permission="'+esc(decision.id)+'">Посмотреть запрос</button></article>';
    }
    const values=drafts.get(key)||Object.create(null);
    return '<form class="human-decision agent-question-card" '+(first?'id="agent-question-card"':'')+' data-decision="'+esc(decision.id)+'"><fieldset '+(sending.has(key)?'disabled':'')+'><legend>'+esc(source)+(work?' · '+esc(work.title):'')+'</legend>'+
      (decision.accessReview?'<div class="setting-box"><strong>Проверка рисков плана</strong><p>'+
        esc(decision.accessReview.risks.join(' · ')||'По тексту явных рисков не выявлено')+'</p>'+
        decision.accessReview.actions.map(a=>'<p>'+esc(a.id+' · '+a.command+' '+JSON.stringify(a.args))+'</p>').join('')+
        '<small>Утверждение разрешает указанные проверки версий. Для остальных локальных команд потребуется отдельное решение.</small></div>':'')+
      decision.questions.map((question,index)=>'<label for="decision-'+esc(decision.id)+'-'+index+'">'+esc(question.question)+'</label><div class="decision-options">'+(question.options||[]).map((option,choice)=>
        '<button type="button" class="'+(decision.kind==='plan'&&choice===0?'primary':'secondary')+'" data-decision-choice="'+index+':'+choice+'">'+esc(option.label)+(option.description?'<small>'+esc(option.description)+'</small>':'')+'</button>').join('')+'</div><input id="decision-'+esc(decision.id)+'-'+index+'" data-answer-index="'+index+'" placeholder="'+(decision.kind==='plan'?'Уточнение к плану или свой ответ':'Свой ответ')+'" aria-label="Свой ответ" value="'+esc(values[question.id]||'')+'" required>').join('')+
      (decision.context?'<details class="decision-context" data-ui-detail="decision-'+esc(decision.id)+'"><summary>Контекст запроса</summary><p>'+esc(decision.context)+'</p></details>':'')+
      (decision.binding?'<p class="small muted">Область: '+esc(decision.binding.scope.description)+'. Делегирование не разрешает сборку, установку и внешние действия.</p><button class="secondary" type="button" data-delegate>Выбрать техническое решение самостоятельно</button>':'')+
      '<button class="secondary" type="submit">'+(decision.kind==='plan'?'Отправить на доработку':'Отправить ответ')+'</button></fieldset></form>';
  }

  function inboxHTML(decisions, page = false) {
    return '<section class="human-inbox" aria-label="Запросы ко мне"><div class="human-inbox-heading"><h2>'+(page?'Запросы ко мне':'Нужны твои решения')+'</h2><span class="badge">'+decisions.length+'</span></div>'+
      (decisions.length?decisions.map((decision,index)=>decisionHTML(decision,!page&&index===0)).join(''):
        '<div class="empty"><h3>Сейчас решений не требуется</h3><p>Супервизор продолжит работу и добавит сюда вопросы, когда понадобится твой выбор.</p></div>')+'</section>';
  }

  content=function(){
    if(state.page==='requests'){
      const data=cache.get(state.project?.root);
      return heading('Запросы ко мне','Ответы автоматически возвращаются в конвейер.')+(data?inboxHTML(data.decisions,true)+delegationsHTML(data.delegations||[]):'<p role="status">Читаем запросы…</p>');
    }
    return baseContent();
  };

  function delegationsHTML(items){
    const active=items.filter(item=>!item.revokedAt);if(!active.length)return '';
    return '<section aria-label="Делегированные технические решения"><h2>Делегированные решения</h2>'+active.map(item=>'<article class="human-decision"><p>'+esc(item.scope.description)+'</p><p class="small muted">'+(item.current?'Действует в прежней области':'Область изменилась; нужен новый запрос')+' · исходное решение '+esc(item.sourceDecisionId)+'</p><button type="button" class="secondary" data-revoke-delegation="'+esc(item.id)+'">Отозвать делегирование</button></article>').join('')+'</section>';
  }

  async function sendDecision(root,decision,values,action) {
    const key=root+':'+decision.id;
    if(sending.has(key))return;
    sending.add(key);render();
    try {
      await api('decisionAnswer',root,decision.id,{answers:values,action});
      drafts.delete(key);
      await refresh();
      await load();
    } catch(e){error(e);}
    finally{sending.delete(key);if(state.project?.root===root)render();}
  }

  function bindDecisions(root,data) {
    document.querySelectorAll('[data-answer-observation]').forEach(input=>input.oninput=()=>observations.set(root+':'+input.dataset.answerObservation,input.value.slice(0,2000)));
    document.querySelectorAll('[data-resolve-answer]').forEach(button=>button.onclick=async()=>{try{const decision=data.decisions.find(item=>item.id===button.dataset.resolveAnswer),input=button.closest('article').querySelector('[data-answer-observation]');await api('decisionDeliveryResolve',decision.sourceRoot||root,decision.originalId||decision.id,input.value);observations.delete(root+':'+decision.id);await load();render();}catch(e){error(e);}});
    document.querySelectorAll('[data-revoke-delegation]').forEach(button=>button.onclick=async()=>{try{await api('decisionRevoke',root,button.dataset.revokeDelegation);await load();render();}catch(e){error(e);}});
    document.querySelectorAll('form[data-decision]').forEach(form=>{
      const decision=data.decisions.find(item=>item.id===form.dataset.decision);if(!decision)return;
      const key=root+':'+decision.id,values=drafts.get(key)||Object.create(null);
      form.querySelector('[data-delegate]')?.addEventListener('click',()=>sendDecision(root,decision,Object.fromEntries(decision.questions.map(q=>[q.id,'Выбери техническое решение самостоятельно в указанной области.'])),'delegate'));
      form.querySelectorAll('input[data-answer-index]').forEach(input=>{
        input.oninput=()=>{values[decision.questions[Number(input.dataset.answerIndex)].id]=input.value;drafts.set(key,values);};
      });
      form.querySelectorAll('[data-decision-choice]').forEach(button=>button.onclick=()=>{
        const [index,choice]=button.dataset.decisionChoice.split(':').map(Number);
        const value=decision.questions[index].options[choice].label;
        form.querySelector('[data-answer-index="'+index+'"]').value=value;
        values[decision.questions[index].id]=value;drafts.set(key,values);
        if(decision.questions.length===1)sendDecision(root,decision,values,decision.kind==='plan'?(choice===0?'approve':'revise'):decision.recovery&&choice===1?'pause':'answer');
      });
      form.onsubmit=event=>{
        event.preventDefault();
        decision.questions.forEach((question,index)=>{values[question.id]=form.querySelector('[data-answer-index="'+index+'"]').value.trim();});
        if(decision.questions.some(question=>!values[question.id]))return;
        drafts.set(key,values);sendDecision(root,decision,values,decision.kind==='plan'?'revise':'answer');
      };
    });
    document.querySelectorAll('[data-permission]').forEach(button=>{
      button.onclick=()=>permissionDialog(root,data.decisions.find(decision=>decision.id===button.dataset.permission));
    });
  }

  function permissionDialog(root,decision) {
    const view=decision.consent,fields=view.fields||[];
    formModal('Подтверждение действия','<p class="consent-message">'+esc(view.message)+'</p>'+
      fields.map((field,index)=>'<label for="permission-'+index+'">'+esc(field.title)+'</label>'+(
        field.type==='boolean'||field.enum?'<select id="permission-'+index+'" name="'+index+'" '+(field.required?'required':'')+'><option value="">Выбрать…</option>'+
          (field.type==='boolean'?['false','true']:field.enum.map(String)).map(value=>'<option value="'+esc(value)+'">'+esc(field.type==='boolean'?(value==='true'?'Да':'Нет'):value)+'</option>').join('')+'</select>':
          '<input id="permission-'+index+'" name="'+index+'" type="'+(field.type==='string'?'text':'number')+'" '+(field.required?'required':'')+'>'
      )).join('')+(view.sessionAllowed?'<label for="consent-session"><input id="consent-session" name="consent-session" type="checkbox" value="session"> Запомнить разрешение для текущей сессии</label><p class="small muted">Постоянное разрешение не сохраняется.</p>':''),async form=>{
        const content={};
        fields.forEach((field,index)=>{const value=form.get(String(index));if(value!=='')content[field.key]=field.type==='boolean'?value==='true':field.type==='string'?value:Number(value);});
        await api('decisionAnswer',root,decision.id,{action:'accept',content,options:form.get('consent-session')==='session'?{persist:'session'}:undefined});await load();
      });
    const actions=$('#modal .dialog-actions');
    actions.querySelector('[type=submit]').textContent=view.mode==='url'?'Действие завершено':'Подтвердить';
    const decline=document.createElement('button');decline.type='button';decline.className='secondary';decline.textContent='Отклонить';
    decline.onclick=async()=>{try{await api('decisionAnswer',root,decision.id,{action:'decline'});closeModal();await load();}catch(e){error(e);}};
    actions.prepend(decline);
    if(view.mode==='url'){
      const link=document.createElement('button');link.type='button';link.className='secondary';link.textContent='Открыть ссылку';
      link.onclick=()=>api('external',view.url).catch(error);actions.prepend(link);
    }
  }

  async function transferDialog(root,work) {
    try {
      const preview=await api('reviewTransferPreview',root,work.id);
      const rows=preview.files.map((file,i)=>{
        const enabled=file.reviewed&&!file.conflict&&file.source&&file.current!==file.source;
        const reason=file.outsideWorkspace?'Вне области рабочей копии':file.conflict?'Конфликт с текущей версией':!file.reviewed?'Вне области ревью':!file.source?'Удаление':file.source===file.current?'Уже совпадает':'К переносу';
        return '<p><label><input type="checkbox" data-index="'+i+'" '+(enabled?'':'disabled')+'> '+esc(file.path)+' · '+reason+'</label></p>';
      });
      modal('<div class="dialog-top"><h2>Выборочный перенос</h2><button id="close-transfer" aria-label="Закрыть">×</button></div>'+
        '<p>Отметьте файлы для переноса. Остальные файлы сохранят текущую версию.</p>'+rows.join('')+
        '<button id="apply-transfer" disabled>Перенести выбранные</button>',dialog=>{
          dialog.querySelector('#close-transfer').onclick=closeModal;
          const apply=dialog.querySelector('#apply-transfer');
          const selected=()=>Array.from(dialog.querySelectorAll('input:checked'),el=>preview.files[Number(el.dataset.index)].path);
          dialog.onchange=()=>{apply.disabled=!selected().length;};
          apply.onclick=async()=>{apply.disabled=true;try{
            const paths=selected(),result=await api('reviewTransferApply',root,work.id,paths,preview.token,'Выборочный перенос после независимого ревью');
            if(result.waitingUser){closeModal();await load();render();return;}
            closeModal();await load();render();
          }catch(e){error(e);apply.disabled=!selected().length;}};
        });
    } catch(e){error(e);}
  }

  function workLabel(work,data){
    if(work.attention==='decision')return 'Нужно решение';
    const jobs=(data?.jobs||[]).filter(job=>job.workId===work.id);
    const count=jobs.filter(job=>job.status==='running').length;
    if(count)return 'Исполнителей в работе · '+count;
    if(work.attention==='dependency')return 'Ожидание зависимости · '+(work.waitForReply||work.waitReason||'проверка результата');
    if(work.waitReason)return work.waitReason;
    if(work.status!=='active')return workStates[work.status];
    if(data?.suspended)return 'Очередь на паузе';
    if(jobs.some(j=>j.status==='starting'))return 'Запуск исполнителя';
    if(jobs.some(j=>j.status==='queued'))return 'В очереди';
    return 'План активен · нет работающих исполнителей';
  }

  function workDialog(root,work) {
    const tasks=state.snapshot.tasks.filter(task=>task.workId===work.id);
    const completed=(cache.get(root)?.works||[]).filter(w=>w.status==='done'&&w.kind==='code'&&w.id!==work.id);
    const successors=work.replacement?.targets?.map(t=>completed.find(w=>w.id===t.id)).filter(Boolean)||
      completed.filter(w=>work.status==='superseded'&&work.summary?.includes(w.id));
    const links=successors.map(w=>'<button class="secondary" data-successor="'+esc(w.id)+'">'+esc(w.title)+'</button>').join('');
    const choices=completed.map(w=>'<option value="'+esc(w.id)+'">'+esc(w.title)+'</option>').join('');
    const checkForm=work.status==='paused'&&choices?'<label>Принятый результат<select id="successor-id"><option value="">Без привязки к приёмке</option>'+choices+'</select></label>'+
      '<details><summary>Принятые зависимости</summary><select multiple aria-label="Зависимости" id="successor-deps">'+choices+'</select></details>'+
      '<button class="secondary" id="check-successor">Сверить файлы и критерии</button><div id="successor-report" role="status"></div>'+
      '<button class="secondary" id="successor-remainder">Создать задачу по недостающим критериям</button>':'';
    modal('<div class="dialog-top"><h2>'+esc(work.title)+'</h2><button id="close-work" aria-label="Закрыть">×</button></div><p>'+esc(work.goal)+'</p><p class="small muted">'+esc(workLabel(work,cache.get(root)))+' · '+esc(phases[work.phase])+'</p>'+(work.workflowReason?'<p class="small muted">'+esc(({strict:'Spec Kit',standard:'Краткий план',light:'По задачам'})[work.workflowMode])+' · '+esc(work.workflowReason)+'</p>':'')+'<div class="work-documents">'+
      (work.kind==='code'?['spec.md','plan.md','tasks.md','report.md','review.md','handoff.md'].map(file=>'<button class="secondary" data-spec-file="'+file+'">'+esc(file)+'</button>').join(''):'')+
      '</div><div id="work-document" class="chat-markdown"></div><h3>Задачи · '+tasks.length+'</h3>'+tasks.map(task=>'<p>'+taskReference(task.id,task.title)+' · '+esc(statuses[task.status])+'</p>').join('')+
      (work.kind==='code'&&work.phase==='review'?'<button class="secondary" id="preview-transfer">Проверить файлы для переноса</button>':'')+
      (work.status==='paused'?'<details><summary>Пометить как заменённое</summary>'+checkForm+'<label>Сопоставление критериев или оставшаяся работа<textarea id="replacement-summary" maxlength="12000"></textarea></label><button class="secondary" id="replace-work">Перенести в историю</button></details>':'')+
      (links?'<h3>Заменено результатом</h3>'+links+(work.replacement?'<p>Сверено файлов · '+work.replacement.files.length+'. Сведения на момент замены.</p>':'<p>Историческая ссылка из отчёта. Хеши не сверены автоматически.</p>'):'')+
      (work.summary?'<h3>Результат</h3><p>'+esc(work.summary)+'</p>':''),dialog=>{
        dialog.querySelector('#close-work').onclick=closeModal;
        const preview=dialog.querySelector('#preview-transfer');if(preview)preview.onclick=()=>transferDialog(root,work);
        const replace=dialog.querySelector('#replace-work');
        for(const button of dialog.querySelectorAll('[data-successor]'))button.onclick=()=>{
          const next=successors.find(w=>w.id===button.dataset.successor);if(next){closeModal();workDialog(root,next);}
        };
        const selection=dialog.querySelector('#successor-id'),deps=dialog.querySelector('#successor-deps');
        const text=()=>dialog.querySelector('#replacement-summary').value;
        const chosen=()=>[selection.value,...Array.from(deps.selectedOptions).map(o=>o.value)];
        let proof;
        if(selection){
          const report=dialog.querySelector('#successor-report'),check=dialog.querySelector('#check-successor');
          selection.onchange=deps.onchange=()=>{proof=null;report.textContent='';replace.disabled=!!selection.value||deps.selectedOptions.length>0;};
          check.onclick=async()=>{
            const targets=chosen();check.disabled=true;proof=null;replace.disabled=true;
            try{
              const response=await api('workSupersede',root,work.id,'',{action:'preview',targets});
              if(JSON.stringify(targets)!==JSON.stringify(chosen()))return;
              report.innerHTML='<p>Совпали файлы · '+response.files.length+'. Статическая сверка без подтверждения запуска.</p>'+
                '<details><summary>Сравнить критерии</summary><p>'+esc(response.criteria)+'</p>'+
                response.targets.map(x=>'<h4>'+esc(x.title)+'</h4><p>'+esc(x.criteria)+'</p>').join('')+'</details>';
              proof=response.token;replace.disabled=false;
            }catch(e){report.textContent=e.message;}finally{check.disabled=false;}
          };
          dialog.querySelector('#successor-remainder').onclick=async()=>{
            try{await api('workSupersede',root,work.id,text(),{action:'remaining'});closeModal();await load();render();}catch(e){error(e);}
          };
        }
        if(replace)replace.onclick=async()=>{
          replace.disabled=true;
          try{
            const link=selection?.value?{action:'commit',targets:chosen(),token:proof}:null;
            await api('workSupersede',root,work.id,text(),link);closeModal();await load();render();
          }catch(e){error(e);}finally{replace.disabled=false;}
        };
        dialog.querySelectorAll('[data-spec-file]').forEach(button=>button.onclick=async()=>{
          try{const file=await api('specRead',root,work.id,button.dataset.specFile);dialog.querySelector('#work-document').innerHTML=file.text?chatMarkdownHTML(file.text):'<p class="muted">Документ ещё не подготовлен.</p>';}catch(e){error(e);}
        });
      });
  }

  render=function(){
    const previousPanel=document.querySelector('.inline-requests');
    if(previousPanel&&previousPanel.dataset.inboxRoot)inlineState.set(previousPanel.dataset.inboxRoot,previousPanel.open);
    const focused=document.activeElement;
    const focus=focused?.id?.startsWith('decision-')?{id:focused.id,start:focused.selectionStart,end:focused.selectionEnd}:null;
    baseRender();
    const root=state.project?.root;
    if(!root)return;
    const data=cache.get(root);
    const nav=document.createElement('button');nav.className='nav '+(state.page==='requests'?'active':'');
    nav.id='requests-nav';nav.innerHTML='<span class="symbol" aria-hidden="true">?</span>Запросы'+(data?.decisions.length?'<span class="request-count">'+data.decisions.length+'</span>':'');
    nav.title='Запросы ко мне';nav.setAttribute('aria-label','Запросы ко мне'+(data?.decisions.length?', '+data.decisions.length:''));
    nav.onclick=()=>navigate('requests',state.coordinator||state.project);
    $('.nav[data-nav=chat]')?.after(nav);
    if(state.page==='requests')$('.breadcrumbs strong').textContent='Запросы';
    if(data&&state.page==='chat'){
      const layout=$('.orchestration-main > .chat-layout');
      if(layout&&!layout.hidden&&data.decisions.length){
        layout.querySelector('#agent-question-card')?.remove();
        const container=document.createElement('div');container.className='inbox-container';
        const important=d=>d.kind==='permission'||d.kind==='approval'||d.answerDelivery?.status==='unknown';
        const current=data.decisions.find(d=>drafts.has(root+':'+d.id));
        const first=current||data.decisions.find(important)||data.decisions.find(d=>d.kind!=='plan')||data.decisions[0];
        const more=data.decisions.length-1;
        const expanded=inlineState.get(root)??true;
        container.innerHTML='<details class="inline-requests" '+(expanded?'open':'')+'><summary>Запросы ко мне <span class="badge">'+data.decisions.length+'</span></summary>'+
          (more?'<button type="button" class="secondary" data-all-requests>Ещё '+more+' · Показать все запросы</button>':'')+decisionHTML(first,true)+'</details>';
        container.querySelector('details').dataset.inboxRoot=root;
        container.querySelector('details').ontoggle=event=>{if(container.isConnected)inlineState.set(root,event.target.open);};
        const all=container.querySelector('[data-all-requests]');
        if(all)all.onclick=()=>navigate('requests',state.project);
        const messages=layout.querySelector('.chat-messages');messages.before(container);
      }
      const tabs=$('.orchestration-tabs');
      if(tabs&&data.works.length){
        const strip=document.createElement('div');strip.className='work-strip';strip.setAttribute('aria-label','Направления в общем чате');
        strip.innerHTML=data.works.filter(work=>!['done','superseded'].includes(work.status)).map(work=>'<button type="button" class="work-chip" data-work="'+esc(work.id)+'" data-status="'+esc(work.attention==='dependency'?'dependency':work.status)+'"><strong>'+esc(work.title)+'</strong><span>'+esc(workLabel(work,data))+' · '+esc(phases[work.phase])+'</span></button>').join('');
        const completed=data.works.filter(work=>['done','superseded'].includes(work.status));
        if(completed.length){
          const history=document.createElement('button');history.type='button';history.className='work-history-button secondary';history.textContent='Завершённые · '+completed.length;
          history.onclick=()=>modal('<div class="dialog-top"><h2>Завершённые направления</h2><button id="close-works" aria-label="Закрыть">×</button></div>'+completed.map(work=>'<button type="button" class="work-history-entry secondary" data-history-work="'+esc(work.id)+'">'+esc(work.title)+' · '+esc(work.waitReason || workStates[work.status])+'</button>').join(''),dialog=>{
            dialog.querySelector('#close-works').onclick=closeModal;
            dialog.querySelectorAll('[data-history-work]').forEach(button=>button.onclick=()=>{closeModal();workDialog(root,completed.find(work=>work.id===button.dataset.historyWork));});
          });
          strip.append(history);
        }
        tabs.after(strip);
        strip.querySelectorAll('[data-work]').forEach(button=>button.onclick=()=>workDialog(root,data.works.find(work=>work.id===button.dataset.work)));
      }
      if(data.pendingMessages){
        const notice=document.createElement('p');notice.className='supervisor-inbox-notice';notice.setAttribute('role','status');
        notice.textContent='В очереди супервизора · '+data.pendingMessages+'. Новые сообщения будут обработаны на следующем шаге.';
        $('#chat-form')?.after(notice);
      }
    }
    if(data)bindDecisions(root,data);
    if(focus){const input=document.getElementById(focus.id);if(input){input.focus({preventScroll:true});input.setSelectionRange(focus.start,focus.end);}}
    if(previousRoot!==root||!data){previousRoot=root;load();}
  };

  const baseTaskDialog=taskDialog;
  taskDialog=function(task=null,status='planned'){
    baseTaskDialog(task,status);
    const works=cache.get(state.project?.root)?.works;
    if(!works?.length)return;
    const field=document.createElement('div');field.className='task-work-field';
    field.innerHTML='<label for="task-work">Направление</label><select name="workId" id="task-work"><option value="">Без направления</option>'+works.map(work=>'<option value="'+esc(work.id)+'" '+(task?.workId===work.id?'selected':'')+'>'+esc(work.title)+'</option>').join('')+'</select>';
    $('#task-title')?.after(field);
  };

  window.desk.on('orchestration',event=>{if(event.root===state.project?.root)load();});
  setInterval(()=>{if(Date.now()>=nextPoll)load();},1500);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)load();});
})();
(() => {
  const baseRender=render, histories=new ViewCache(2), loading=new Set();
  let lastWorker=null;
  function key(root,id){return root+':'+id;}
  function renderOlder(entries) {
    return entries.map(message=>'<article class="message '+esc(message.role)+'" data-worker-message="'+esc(message.id)+'"><div class="role">'+esc(message.role==='user'?'Ты / оркестратор':message.role==='assistant'?'Исполнитель':'Система')+'</div><div class="chat-markdown message-text">'+chatMarkdownHTML(message.text,message.role)+'</div>'+
      (message.truncated?'<button class="secondary" data-worker-full="'+esc(message.id)+'">Читать полностью</button>':'')+'</article>').join('');
  }
  render=function(){
    baseRender();
    const root=state.project?.root,id=$('.team-worker.selected')?.dataset.worker,container=$('.worker-messages');
    if(!root||!id||!container)return;
    lastWorker=key(root,id);
    const history=histories.get(lastWorker);
    if(history?.entries.length){
      const section=document.createElement('section');section.className='worker-older-messages';
      section.innerHTML=renderOlder(history.entries);container.prepend(section);
    }
    const controls=document.createElement('div');controls.className='worker-history-controls';
    controls.innerHTML='<button class="secondary" type="button" id="worker-older" '+(loading.has(lastWorker)||history?.end?'disabled':'')+'>Раньше</button>'+
      (history?.entries.length?'<span class="small muted">Окно истории · до 160 сообщений</span><button class="secondary" type="button" id="worker-latest">К последним</button>':'<span class="small muted">История исполнителя</span>');
    $('.worker-heading').after(controls);
    controls.querySelector('#worker-older').onclick=async()=>{
      const context=key(root,id);
      if(loading.has(context))return;
      const oldest=container.querySelector('[data-worker-message]')?.dataset.workerMessage;
      if(!oldest)return;
      loading.add(context);
      controls.querySelector('button').disabled=true;
      try{
        const page=await api('workerHistory',root,id,{beforeId:oldest,limit:80});
        const previous=histories.get(context)?.entries||[],known=new Set(previous.map(message=>message.id));
        histories.set(context,{entries:[...page.entries.filter(message=>!known.has(message.id)),...previous].slice(0,160),end:!page.nextBeforeId});
      }catch(e){error(e);}
      finally{loading.delete(context);if(state.project?.root===root)render();}
    };
    controls.querySelector('#worker-latest')?.addEventListener('click',()=>{histories.delete(lastWorker);render();$('.worker-messages').scrollTop=$('.worker-messages').scrollHeight;});
  };
  document.addEventListener('click',async event=>{
    const button=event.target.closest('[data-worker-full]');
    if(!button)return;
    const root=state.project?.root,id=$('.team-worker.selected')?.dataset.worker,messageId=button.dataset.workerFull;
    if(!root||!id)return;
    try{
      let offset=0;
      const paint=async()=>{
        const chunk=await api('workerMessageRead',root,id,messageId,offset);
        modal('<div class="dialog-top"><h2>Сообщение исполнителя</h2><button id="close-worker-message" aria-label="Закрыть">×</button></div><pre class="worker-message-full"></pre><div class="dialog-actions"><button class="secondary" id="worker-chunk-back" '+(!offset?'disabled':'')+'>Назад</button><button class="secondary" id="worker-chunk-next" '+(chunk.nextOffset===null?'disabled':'')+'>Далее</button></div>',dialog=>{
          dialog.querySelector('pre').textContent=chunk.text;
          dialog.querySelector('#close-worker-message').onclick=closeModal;
          dialog.querySelector('#worker-chunk-back').onclick=()=>{offset=Math.max(0,offset-24000);closeModal();paint().catch(error);};
          dialog.querySelector('#worker-chunk-next').onclick=()=>{offset=chunk.nextOffset;closeModal();paint().catch(error);};
        });
      };
      await paint();
    }catch(e){error(e);}
  });
})();
