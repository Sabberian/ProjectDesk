(()=>{
  const base=render;let value=null,loading=false,processes=null;
  let expanded=false;
  function draw(panel){
    panel.innerHTML='<h2>Оперативная память</h2><p class="muted">Общий бюджет исполнителей и порог свободной памяти действуют во всех проектах.</p><button class="secondary" id="memory-budget-open">Настроить лимиты памяти</button><details class="runtime-more" '+(expanded?'open':'')+'><summary>Диагностика и очистка сессий</summary>'+
      (value?'<p>Служба: '+esc(value.service.rssMB)+' МБ · JS: '+esc(value.service.heapUsedMB)+' МБ</p><p>Сессии: '+esc(value.agents.busy)+' работают, '+esc(value.agents.idle)+' ожидают · SQLite: '+esc(value.sqlite?.open??'—')+'</p>':'')+
      (processes?'<p>Всего в измеренных процессах · '+esc(processes.workingSetMB)+' МБ рабочего набора · '+esc(processes.privateMB)+' МБ выделенной приватной памяти</p><p class="small muted">Измерено '+esc(new Date(processes.sampledAt).toLocaleTimeString())+'. Рабочие наборы могут включать общие страницы; приватная память — объём выделения, а не только занятая ОЗУ. Независимые и неподтверждённые процессы исключены.</p><p>'+Object.entries({ui:'Окно',service:'Служба',agents:'Клиенты Codex',tools:'Дочерние инструменты'}).map(([k,label])=>label+' '+esc(processes.breakdown?.[k]?.workingSetMB??'—')+' МиБ').join(' · ')+'</p><details><summary>Процессы ('+processes.processes.length+')</summary>'+processes.processes.slice(0,100).map(p=>'<p class="small">'+esc(p.name)+' · PID '+p.pid+(p.sessionId?(p.sessionId.startsWith('relay-')?' · ветвь '+esc(p.sessionId.slice(6,14)):' · сессия '+esc(p.sessionId.slice(0,8))):'')+(p.createdAt?' · '+esc(new Date(p.createdAt).toLocaleTimeString()):'')+' · '+p.workingSetMB+' МБ</p>').join('')+'</details>':'')+
      '<div class="toolbar"><button id="memory-refresh">Измерить службу</button><button id="memory-processes">Измерить дочерние процессы</button><button id="memory-trim">Освободить неактивные сессии</button></div><p class="small muted">Основные чаты, активные задачи и ожидающие согласия не закрываются. История сохраняется.</p></details>';
    const details=panel.querySelector('details');
    details.ontoggle=()=>{if(details.isConnected)expanded=details.open;};
    panel.querySelector('#memory-budget-open').onclick=()=>$('#runtime-nav')?.click();
    panel.querySelector('#memory-refresh').onclick=()=>load(false);
    panel.querySelector('#memory-trim').onclick=()=>load(true);
    panel.querySelector('#memory-processes').onclick=async()=>{if(loading)return;loading=true;panel.querySelectorAll('button').forEach(b=>b.disabled=true);try{processes=await api('memoryProcessState');}catch(e){error(e);}finally{loading=false;const current=$('#resource-memory');if(current)draw(current);}};
  }
  async function load(trim){if(loading)return;loading=true;try{if(trim)await api('memoryTrim');value=await api('memoryState');const panel=$('#resource-memory');if(panel)draw(panel);}catch(e){error(e);}finally{loading=false;}}
  render=function(){base();if(state.page!=='settings')return;const panel=document.createElement('section');panel.id='resource-memory';panel.className='setting-box';$('#content')?.append(panel);draw(panel);};
})();
