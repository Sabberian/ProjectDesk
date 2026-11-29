(()=>{
 const baseRender=render,baseBind=bind,cache=new Map(),pending=new Set();let saving=false;
 const efforts={none:'Без рассуждений',minimal:'Минимальная',low:'Низкая · быстрее',medium:'Средняя',high:'Высокая',xhigh:'Очень высокая',max:'Максимальная',ultra:'Ultra'};
 async function load(root,force=false){if(pending.has(root))return;pending.add(root);try{cache.set(root,await api('models',root,force));}catch(e){cache.set(root,{error:e.message});}finally{pending.delete(root);if(state.project?.root===root&&state.page==='chat')render();}}
 render=function(){baseRender();const form=$('#chat-form');if(!form)return;const root=state.project.root,data=cache.get(root),box=document.createElement('div');box.className='model-controls';form.prepend(box);
 if(!data){box.textContent='Загружаем модели…';void load(root);return;}
 if(data.error){box.innerHTML='<span class="small muted">Не удалось загрузить модели</span><button type="button" id="models-retry" class="secondary">Повторить</button>';box.querySelector('button').onclick=()=>load(root,true);return;}
 const selected=data.selection,m=data.catalog.find(m=>m.model===selected?.model)||data.catalog.find(m=>m.isDefault)||data.catalog[0];if(!m){box.textContent='Codex не вернул доступных моделей';return;}
 const unavailable=selected&&!data.catalog.some(m=>m.model===selected.model),effort=selected?.model===m.model?selected.effort:((m.supportedReasoningEfforts||[]).some(e=>e.reasoningEffort==='medium')?'medium':m.defaultReasoningEffort),tier=selected?.model===m.model?selected.serviceTier:'default',disabled=busy()||saving?'disabled':'';
 const opts=(items,value)=>items.map(([id,label])=>'<option value="'+esc(id)+'" '+(id===value?'selected':'')+'>'+esc(label)+'</option>').join('');
 box.innerHTML='<label>Модель<select id="agent-model" '+disabled+'>'+opts(data.catalog.map(m=>[m.model,m.displayName]),m.model)+'</select></label><label>Скорость<select id="agent-speed" '+disabled+'>'+opts([['default','Обычная'],...(m.serviceTiers||[]).map(t=>[t.id,t.name])],tier)+'</select></label><label>Рассуждения<select id="agent-effort" '+disabled+'>'+opts((m.supportedReasoningEfforts||[]).map(e=>[e.reasoningEffort,efforts[e.reasoningEffort]||e.reasoningEffort]),effort)+'</select></label><span class="small muted model-note">'+(unavailable?'Сохранённая модель недоступна — выберите другую':tier!=='default'?'Fast может быстрее расходовать лимиты':'Применяется к следующему сообщению')+'</span>';
 async function save(model,effort,serviceTier){saving=true;box.querySelectorAll('select').forEach(e=>e.disabled=true);try{data.selection=await api('modelSave',root,{model,effort,serviceTier});}catch(e){error(e);}finally{saving=false;if(root===state.project?.root)render();}}
 box.querySelector('#agent-model').onchange=e=>{const next=data.catalog.find(m=>m.model===e.target.value);void save(next.model,next.defaultReasoningEffort,'default');};
 box.querySelector('#agent-speed').onchange=e=>save(m.model,effort,e.target.value);
 box.querySelector('#agent-effort').onchange=e=>save(m.model,e.target.value,tier);
 };
})();
