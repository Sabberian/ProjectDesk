(()=>{
  state.backups={copies:[],enabled:true,folder:'',job:null};const checks=new Map();let lastPaint=0;
  const baseContent=content,baseBind=bind,baseRender=render,baseNavigate=navigate;
  const phases={storage:'Анализ хранилища',optimize:'Объединяем дубликаты',estimate:'Оцениваем размер',compare:'Сравниваем с предыдущей копией',copy:'Копируем файлы',verify:'Проверяем контрольные суммы',restore:'Восстанавливаем проект',cleanupPlan:'Считаем объём копий',cleanupVerify:'Проверяем копии перед очисткой',cleanup:'Удаляем старые автоматические копии'};
  const size=n=>n>=1024**3?(n/1024**3).toFixed(2)+' ГиБ':n<1024?`${n} Б`:n<1024**2?`${(n/1024).toFixed(1)} КБ`:`${(n/1024**2).toFixed(1)} МБ`;
  navigate=async function(page,project=state.project,request){if(page==='backups'&&project){const result=await api('backupState',project.root);if(request!==undefined&&request!==navigationVersion)return;state.backups=result;}await baseNavigate(page,project,request);};
  content=function(){if(state.page!=='backups')return baseContent();const b=state.backups,busy=!!b.job;
    return heading('Резервные копии','Проверяем файлы по контрольным суммам. Восстановление создаёт отдельный проект.',`<button class="secondary" id="restore-backup-folder" ${busy?'disabled':''}>Восстановить из папки</button><button class="primary" id="create-backup" ${busy?'disabled':''}>Создать копию</button><button class="secondary" id="create-full-backup" ${busy?'disabled':''}>Полная копия</button>`)+
      `<section class="setting-box backup-settings"><label class="setting-row"><div><h3>Автоматическая копия раз в сутки</h3><p>Создаётся при открытом приложении, когда агент и сборки не работают, либо перед следующим поручением.</p></div><input type="checkbox" id="auto-backup" ${b.enabled?'checked':''}></label><div class="setting-row"><div><label>Папка копий</label><p class="path-code">${esc(b.folder)}</p></div><button class="secondary" id="backup-folder" ${busy?'disabled':''}>Изменить папку</button></div><p class="small muted">Это локальные копии. Можно выбрать другой диск или папку, которую ты резервируешь отдельно.</p></section>`+
      `${busy?`<section class="setting-box backup-progress" role="status"><strong>${phases[b.job.phase]||'Подготовка'}</strong><p class="muted">${b.job.total?`${b.job.done} из ${b.job.total} файлов`:'Определяем состав проекта…'}</p>${b.job.logicalBytes!=null?'<p>Объём проекта '+size(b.job.logicalBytes)+(b.job.plannedBytes!=null?' · новых данных '+size(b.job.plannedBytes)+' · свободно до копирования '+size(b.job.availableBytes)+' · резерв '+size(b.job.reserveBytes):'')+'</p>':''}<progress max="${b.job.total||1}" value="${b.job.done||0}"></progress></section>`:''}${b.error?`<p class="error-text">${esc(b.error)}</p>`:''}`+
      `<section class="setting-box"><h3>Хранилище проекта</h3>
      <p class="small muted">Анализ различает отдельные файлы и ссылки. Оптимизация сохраняет все снимки. Общие данные могут повредиться сразу в нескольких снимках, поэтому сохраняйте независимую копию на другом носителе.</p>
      <div class="setting-row"><label>Лимит данных автоматического копирования, ГиБ (0 — без лимита) <input id="storage-limit" type="number" min="0" max="65536" step="1" value="${b.policy?.limit||0}"></label>
      <button class="secondary" id="storage-save" ${busy?'disabled':''}>Сохранить</button></div>
      <label class="setting-row"><span>Удалять старые автоматические снимки после успешного копирования. Хранить 7 дневных, 4 недельных и 3 месячных. Сохранять все ручные и точки отката.</span><input type="checkbox" id="storage-rotate" ${b.policy?.rotate?'checked':''}></label>
      <label class="setting-row"><span>Архивировать чистые рабочие копии принятых задач после проверенного полного снимка</span><input type="checkbox" id="storage-work" ${b.policy?.work?'checked':''}></label>
      <p id="storage-summary" role="status">${esc(b.analysis||'')}</p><button id="storage-analyze" class="secondary" ${busy?'disabled':''}>Рассчитать объём</button>
      <button class="secondary" id="storage-apply" ${busy||!b.ticket?'disabled':''}>Оптимизировать хранилище</button></section>`+
      `<section class="setting-box"><div class="setting-row"><div><h3>Хранение копий</h3><p>${b.copies.length} распознанных копий · ${size(b.copies.reduce((n,c)=>n+(c.bytes||0),0))} данных</p><p class="small muted">Очистка старых автоматических копий с предпросмотром. Ручные копии сохраняются.</p></div><button class="secondary" id="cleanup-backups" ${busy||!b.copies.some(c=>c.reason==='automatic')?'disabled':''}>Подготовить очистку</button></div></section>`+
      `<h2>Копии этого проекта</h2>${b.copies.map((c,i)=>`<article class="setting-box backup-copy"><div class="setting-row"><h3>${new Date(c.createdAt).toLocaleString('ru-RU')}</h3><span class="badge">${c.full?'Полная · с рабочими копиями':c.reason==='automatic'?'Автоматическая':'Вручную'}</span></div><p class="small muted">${c.files} файлов · ${size(c.bytes||0)}</p><p class="small muted">${esc(c.name)}</p><div class="toolbar"><button class="secondary" data-verify-backup="${i}" ${busy?'disabled':''}>Проверить</button><button data-restore-backup="${i}" ${busy?'disabled':''}>Восстановить как новый проект</button></div>${checks.has(c.path)?`<p class="saved-label">Проверено: ${new Date(checks.get(c.path)).toLocaleString('ru-RU')}</p>`:''}</article>`).join('')||'<div class="empty"><h2>Первая копия ещё не создана</h2><p>Создай её сейчас или оставь автоматическое копирование включённым.</p></div>'}`;
  };
  render=function(){baseRender();if(state.project&&state.page==='history'){const b=document.createElement('button');b.id='backups-nav';b.className='secondary';b.textContent='Резервные копии';b.onclick=()=>navigate('backups').catch(error);$('.page-heading .toolbar')?.prepend(b);}if(state.page==='backups')$('.breadcrumbs strong').textContent='Резервные копии';if(state.project&&state.page==='overview'){const b=document.createElement('button');b.id='backups-overview';b.className='secondary';b.textContent='Резервные копии';b.onclick=()=>navigate('backups').catch(error);$('.page-heading .toolbar')?.prepend(b);}};
  async function reload(root=state.project?.root,live=false){if(!root)return;const result=await api('backupState',root);if(state.project?.root!==root)return;state.backups=result;if(live)requestLiveRender();else render();}
  function cleanupDialog(){const root=state.project.root;let preview=null;
    modal(`<form id="cleanup-form"><div class="dialog-top"><h2>Очистка резервных копий</h2><button type="button" id="close-dialog" aria-label="Закрыть">×</button></div><p>Ручные копии сохранятся. Две новейшие оставляемые автоматические копии проверяются перед удалением.</p><label for="cleanup-keep">Сколько последних автоматических копий оставить</label><input id="cleanup-keep" type="number" min="2" max="365" value="7" required><button type="button" id="cleanup-preview">Показать предпросмотр</button><div id="cleanup-preview-result" aria-live="polite"></div><p class="error-text" id="cleanup-error" role="alert"></p><div class="dialog-actions"><button type="button" id="cancel-dialog">Отмена</button><button type="submit" id="cleanup-confirm" class="danger" disabled>Удалить выбранные копии</button></div></form>`,m=>{
      const keep=m.querySelector('#cleanup-keep'),result=m.querySelector('#cleanup-preview-result'),confirm=m.querySelector('#cleanup-confirm'),prepare=m.querySelector('#cleanup-preview'),message=m.querySelector('#cleanup-error');
      m.querySelector('#close-dialog').onclick=closeModal;m.querySelector('#cancel-dialog').onclick=closeModal;
      keep.oninput=()=>{preview=null;confirm.disabled=true;result.innerHTML='';message.textContent='';};
      prepare.onclick=async()=>{if(!keep.reportValidity())return;prepare.disabled=true;keep.disabled=true;confirm.disabled=true;preview=null;message.textContent='';result.textContent='Считаем копии…';try{const p=await api('backupCleanupPlan',root,Number(keep.value));if(!m.open)return;preview=p;result.innerHTML=p.copies.length?`<h3>Будет удалено: ${p.copies.length} · ${size(p.bytes)} данных</h3><p class="small muted">Объём без учёта манифестов и особенностей файловой системы. Предпросмотр действует 10 минут.</p><div class="cleanup-list" tabindex="0" role="region" aria-label="Копии для удаления">${p.copies.map(c=>`<p class="small">${esc(c.name)} · ${size(c.bytes)}</p>`).join('')}</div><label class="setting-row"><span>Подтверждаю безвозвратное удаление этих копий</span><input id="cleanup-consent" type="checkbox"></label>`:'<p>Старых автоматических копий для очистки нет.</p>';const consent=m.querySelector('#cleanup-consent');if(consent)consent.onchange=()=>{confirm.disabled=!consent.checked;};}catch(e){result.textContent='';message.textContent=e.message;}finally{prepare.disabled=false;keep.disabled=false;}};
      m.querySelector('form').onsubmit=async e=>{e.preventDefault();if(!preview||!m.querySelector('#cleanup-consent')?.checked)return;confirm.disabled=true;prepare.disabled=true;keep.disabled=true;message.textContent='Проверяем копии и выполняем очистку…';try{const r=await api('backupCleanup',root,preview.token);preview=null;if(!m.open)return;result.innerHTML=`<p role="status">Удалено копий: ${r.removed} · ${size(r.bytes)} данных.</p>`;message.textContent=r.errors.map(e=>e.message+' ('+e.name+')').join('\n');m.querySelector('#cancel-dialog').textContent='Закрыть';await reload(root);}catch(err){preview=null;message.textContent=err.message;result.textContent='Подготовьте новый предпросмотр перед повторной попыткой.';}finally{prepare.disabled=false;keep.disabled=false;}};
    });
  }
  async function restoreCopy(p){const result=await api('backupRestore',state.project.root,p);if(result){await refresh();await navigate('overview',result);toast('Копия восстановлена как отдельный проект. Оригинал сохранён.');}}
  bind=function(){baseBind();
    on('#storage-save','click',async()=>{
      const limit=$('#storage-limit');if(!limit.reportValidity())return;
      try{state.backups.policy=await api('backupPolicy',state.project.root,{limit:limit.valueAsNumber,rotate:$('#storage-rotate').checked,work:$('#storage-work').checked});$('#storage-summary').textContent='Настройки сохранены.';}catch(e){error(e);}
    });
    const inspect=async apply=>{
      const root=state.project.root,ticket=apply?state.backups.ticket:null;
      if(apply&&!ticket)return;
      $('#storage-apply').disabled=true;$('#storage-analyze').disabled=true;
      try{
        const r=await api('backupStorage',root,ticket);
        if(state.project?.root!==root)return;
        await reload(root);
        if(state.project?.root!==root)return;
        const b=state.backups;
        b.analysis=apply?'Объединено файлов: '+r.replaced+' · данных '+size(r.bytes):
          'Объём снимков '+size(r.logical)+' · уникальные физические файлы '+size(r.unique)+' · из них сборки '+size(r.builds)+' и доказательства '+size(r.evidence)+' · можно объединить '+size(r.savings)+'. Без метаданных и округления до кластеров.';
        b.ticket=!apply&&r.duplicates?r.token:null;render();
      }catch(e){await reload(root);error(e);}
    };
    on('#storage-analyze','click',()=>inspect(false));
    on('#storage-apply','click',()=>inspect(true));
    on('#cleanup-backups','click',cleanupDialog);
    on('#auto-backup','change',async e=>{state.backups.enabled=await api('backupEnabled',e.target.checked);});
    on('#backup-folder','click',async()=>{await api('backupFolder');await reload();});
    on('#create-full-backup','click',async()=>{try{await api('backupCreate',state.project.root,{full:true});toast('Полная копия создана и проверена');}finally{await reload();}});
    on('#create-backup','click',async()=>{try{const result=await api('backupCreate',state.project.root);checks.set(result.path,new Date().toISOString());toast('Резервная копия создана и проверена');}finally{await reload();}});
    on('[data-verify-backup]','click',async(_e,el)=>{const c=state.backups.copies[Number(el.dataset.verifyBackup)];try{const r=await api('backupVerify',state.project.root,c.path);checks.set(c.path,r.verifiedAt);toast('Контрольные суммы совпадают');}finally{await reload();}});
    on('[data-restore-backup]','click',(_e,el)=>restoreCopy(state.backups.copies[Number(el.dataset.restoreBackup)].path));
    on('#restore-backup-folder','click',()=>restoreCopy());
  };
  window.desk.on('backup',({root,job})=>{if(root!==state.project?.root)return;state.backups.job=job;if(state.page==='backups'&&!$('#modal').open&&(Date.now()-lastPaint>150||!job)){lastPaint=Date.now();if(job)requestLiveRender();else reload(root,true).catch(error);}});
})();
