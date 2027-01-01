(()=>{
 const baseRender=render,baseTaskDialog=taskDialog,cache=new Map(),pending=new Set();let saving=false;
 const efforts={none:'Без рассуждений',minimal:'Минимальная',low:'Низкая · быстрее',medium:'Средняя',high:'Высокая',xhigh:'Очень высокая',max:'Максимальная',ultra:'Ultra'};
 async function load(root,force=false){if(pending.has(root))return;pending.add(root);try{cache.set(root,await api('models',root,force));}catch(e){cache.set(root,{error:e.message});}finally{pending.delete(root);if(state.project?.root===root&&state.page==='chat')render();}}

 const labels={executor:'Исполнитель по умолчанию',code:'Ревью кода',integration:'Интеграционное тестирование',ux:'Ревью UX/UI',requirements:'Проверка требований',domain:'Профильное ревью'};
 const option=(value,label,selected)=>'<option value="'+esc(value)+'" '+(value===selected?'selected':'')+'>'+esc(label)+'</option>';
 function choice(target,data,initial,onChange,inherit){
   const catalog=data.catalog;
   target.innerHTML='<label>Модель<select data-choice-model>'+option('',inherit,initial?.model||'')+
     (initial&&!catalog.some(m=>m.model===initial.model)?option(initial.model,initial.model+' · недоступна',initial.model):'')+
     catalog.map(m=>option(m.model,m.displayName||m.model,initial?.model)).join('')+'</select></label>'+
     '<label>Скорость<select data-choice-speed></select></label><label>Рассуждения<select data-choice-effort></select></label>';
   const model=target.querySelector('[data-choice-model]'),speed=target.querySelector('[data-choice-speed]'),effort=target.querySelector('[data-choice-effort]');
   function sync(value){
     const m=catalog.find(x=>x.model===model.value);
     speed.disabled=effort.disabled=!m;
     speed.innerHTML=[['default','Обычная'],...(m?.serviceTiers||[]).map(t=>[t.id,t.name||t.id])].map(([id,label])=>option(id,label,value?.serviceTier||'default')).join('');
     effort.innerHTML=(m?.supportedReasoningEfforts||[]).map(e=>option(e.reasoningEffort,efforts[e.reasoningEffort]||e.reasoningEffort,value?.effort||m.defaultReasoningEffort)).join('');
   }
   function change(){if(model.value&&!catalog.some(m=>m.model===model.value))return;onChange(model.value?{model:model.value,effort:effort.value,serviceTier:speed.value}:null);}
   model.onchange=()=>{sync();change();};
   speed.onchange=effort.onchange=change;
   sync(initial);
 }
 function routingDialog(root,data){
   const rule=data.policy||{enabled:false,threshold:0};
   let simple=rule.simple||null,complex=rule.complex||null;
   formModal('Выбор модели по задаче',
     '<label><input id="route-enabled" type="checkbox" '+(rule.enabled?'checked':'')+'> Выбирать модель автоматически</label>'+
     '<p class="muted">Явный выбор для задачи или роли имеет приоритет. Модель супервизора не меняется.</p>'+
     '<h3>Обычные задачи</h3><div id="route-simple"></div><h3>Сложные задачи</h3><div id="route-complex"></div>'+
     '<label>Переходить на обычную модель при недельном остатке не выше, %<input id="route-threshold" type="number" min="0" max="100" step="1" required value="'+esc(String(rule.threshold))+'"></label>'+
     '<p class="muted">0 отключает экономию. При включённой экономии без свежего остатка используется обычная модель. Если Astra недоступна, автоматический выбор использует обычную модель. Если нет выбранной вручную модели или обычной модели, запуск остановится.</p>',
     async()=>{
       const value={enabled:$('#route-enabled').checked,threshold:$('#route-threshold').valueAsNumber,simple,complex};
       data.policy=await api('workerModelSave',root,'routing',value);
       toast('Выбор моделей сохранён');
     });
   choice($('#route-simple'),data,simple,x=>{simple=x},'Последняя Sol');
   choice($('#route-complex'),data,complex,x=>{complex=x},'Последняя Astra');
 }
 function roleDialog(root,data){
   let role='executor',value=data.roles[role]||null;
   formModal('Модели субагентов','<p class="muted">Порядок выбора: задача → роль → исполнитель по умолчанию → автоматический выбор, если включён, или супервизор проекта. Настройки действуют со следующего хода.</p><label>Роль<select id="worker-model-role">'+Object.entries(labels).map(([id,name])=>option(id,name,role)).join('')+'</select></label><div id="worker-model-fields"></div>',async()=>{
     data.roles=await api('workerModelSave',root,role,value);
     toast('Модель роли сохранена');
   });
   const select=$('#worker-model-role'),fields=$('#worker-model-fields');
   function show(){role=select.value;value=data.roles[role]||null;choice(fields,data,value,next=>{value=next;},role==='executor'?'Как у супервизора':'Как у исполнителя');}
   select.onchange=show;
   show();
 }
 taskDialog=function(task=null,status='planned'){
   baseTaskDialog(task,status);
   const project=state.project,form=$('#dialog-form');
   if(!project||project.root===state.coordinator?.root||!form)return;
   const details=document.createElement('details');
   details.className='task-model-field';
   const heading=document.createElement('summary');heading.textContent='Модель исполнителя'+(task?.agentModel?' · '+task.agentModel.model:'');
   const fields=document.createElement('div');details.append(heading,fields);
   const input=document.createElement('input');input.type='hidden';input.name='agentModel';input.disabled=true;form.append(input);
   form.querySelector('.dialog-actions')?.before(details);
   let ready=false;
   details.ontoggle=async()=>{
     if(!details.open||ready)return;
     ready=true;fields.textContent='Загружаем модели…';
     try{const data=await api('models',project.root);if(!details.isConnected)return;choice(fields,data,task?.agentModel,value=>{input.disabled=false;input.value=JSON.stringify(value);},'По роли');}
     catch(e){fields.textContent=e.message;ready=false;}
   };
 };
 render=function(){baseRender();const form=$('#chat-form');if(!form)return;const root=state.project.root,data=cache.get(root),box=document.createElement('div');box.className='model-controls';form.prepend(box);
 if(!data){box.textContent='Загружаем модели…';void load(root);return;}
 if(data.error){box.innerHTML='<span class="small muted">Не удалось загрузить модели</span><button type="button" id="models-retry" class="secondary">Повторить</button>';box.querySelector('button').onclick=()=>load(root,true);return;}
 const selected=data.selection,m=data.catalog.find(m=>m.model===selected?.model)||data.catalog.find(m=>m.isDefault)||data.catalog[0];if(!m){box.textContent='Codex не вернул доступных моделей';return;}
 const unavailable=selected&&!data.catalog.some(m=>m.model===selected.model),effort=selected?.model===m.model?selected.effort:((m.supportedReasoningEfforts||[]).some(e=>e.reasoningEffort==='medium')?'medium':m.defaultReasoningEffort),tier=selected?.model===m.model?selected.serviceTier:'default',disabled=busy()||saving?'disabled':'';
 const opts=(items,value)=>items.map(([id,label])=>'<option value="'+esc(id)+'" '+(id===value?'selected':'')+'>'+esc(label)+'</option>').join('');
 box.innerHTML='<label>'+(data.scope==='coordinator'?'Модель оркестратора':'Модель супервизора')+'<select id="agent-model" '+disabled+'>'+opts(data.catalog.map(m=>[m.model,m.displayName]),m.model)+'</select></label><label>Скорость<select id="agent-speed" '+disabled+'>'+opts([['default','Обычная'],...(m.serviceTiers||[]).map(t=>[t.id,t.name])],tier)+'</select></label><label>Рассуждения<select id="agent-effort" '+disabled+'>'+opts((m.supportedReasoningEfforts||[]).map(e=>[e.reasoningEffort,efforts[e.reasoningEffort]||e.reasoningEffort]),effort)+'</select></label><span class="small muted model-note">'+(unavailable?'Сохранённая модель недоступна — выберите другую':tier!=='default'?'Fast может быстрее расходовать лимиты':'Применяется к следующему сообщению')+'</span>';
 async function save(model,effort,serviceTier){saving=true;box.querySelectorAll('select').forEach(e=>e.disabled=true);try{data.selection=await api('modelSave',root,{model,effort,serviceTier});}catch(e){error(e);}finally{saving=false;if(root===state.project?.root)render();}}
 if(data.scope==='project'){const button=document.createElement('button');button.type='button';button.className='secondary';button.textContent='Модели субагентов';button.onclick=()=>roleDialog(root,data);box.append(button);const routing=document.createElement('button');routing.type='button';routing.className='secondary';routing.textContent='Выбор по задаче';routing.onclick=()=>routingDialog(root,data);box.append(routing);}
 box.querySelector('#agent-model').onchange=e=>{const next=data.catalog.find(m=>m.model===e.target.value);void save(next.model,next.defaultReasoningEffort,'default');};
 box.querySelector('#agent-speed').onchange=e=>save(m.model,effort,e.target.value);
 box.querySelector('#agent-effort').onchange=e=>save(m.model,e.target.value,tier);
 };
})();
