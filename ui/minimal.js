/* Presentation only. Existing controls keep their original handlers. */
(() => {
  const baseRender = render;
  const disclosureStates = new Map();
  let renderedRoot='home';
  let showTeam = localStorage.getItem('desk-show-team') !== 'false';

  function disclosure(key, label, content) {
    const element = document.createElement('details');
    element.dataset.uiDetail = key;
    element.className = key;
    const summary = document.createElement('summary');
    summary.textContent = label;
    element.append(summary);
    content.forEach(node => { if (node) element.append(node); });
    return element;
  }

  function simplifyChat() {
    const layout = $('.orchestration-main > .chat-layout');
    if (!layout) return;
    const historySearch = $('#chat-history-search');
    if (historySearch) {
      const controls = $('.chat-history-controls');
      const history = disclosure('conversation-history', 'Поиск и история переписки', [historySearch, controls]);
      history.id = 'conversation-history';
      layout.prepend(history);
      if (state.chatArchive) history.open = true;
    }
    const composer = $('#chat-form');
    const controls = [...composer.querySelectorAll('.model-controls,.permission-controls')];
    if (controls.length) {
      const settings = disclosure('composer-settings', 'Модель и доступ', controls);
      const model=$('#agent-model')?.selectedOptions[0]?.textContent;
      if(model){const current=document.createElement('span');current.className='composer-current-model';current.textContent=model;settings.querySelector('summary').append(current);}
      composer.append(settings);
    }
    document.querySelectorAll('.chat-messages .message.system .message-text').forEach(text=>{
      if(!text.textContent.startsWith('Получены отчёты исполнителей.'))return;
      const report=disclosure('team-report-'+text.textContent.slice(-100), 'Отчёты команды', []);
      report.className='assignment-details';
      text.before(report);report.append(text);
    });
    const input = $('#chat-input');
    input.placeholder = 'Опиши задачу или спроси оркестратора…';
    input.setAttribute('aria-label', 'Сообщение оркестратору');
    const empty = $('.chat-messages .empty');
    if (empty && $('.chat-messages .message')) empty.remove();
    else if (empty && !state.chatArchive) {
      empty.className = 'empty chat-welcome';
      empty.innerHTML = '<span class="welcome-symbol" aria-hidden="true">✳</span><h2>Над чем работаем?</h2><p>Опиши цель. Оркестратор составит план,<br>подключит команду и проследит за результатом.</p><div class="welcome-prompts"><button type="button" data-prompt="Изучи проект и предложи следующий шаг.">Разобрать проект</button><button type="button" data-prompt="Помоги составить план разработки. Сначала уточни цель и ограничения.">Составить план</button><button type="button" data-prompt="Проверь текущие задачи и контрольные точки. Предложи, с чего продолжить работу.">Продолжить работу</button></div>';
      empty.querySelectorAll('[data-prompt]').forEach(button => {
        button.onclick = () => {
          input.value = button.dataset.prompt;
          state.draft[state.project.id] = input.value;
          saveDrafts();
          input.focus();
        };
      });
    }
  }

  function simplifyHeader() {
    const bar = $('.top-actions');
    if (!bar) return;
    const extra = [...bar.querySelectorAll('button')].filter(button => button.id === 'project-folder');
    if (extra.length) {
      const menu = disclosure('project-actions', 'Действия', extra);
      menu.setAttribute('aria-label', 'Действия проекта');
      bar.append(menu);
    }
  }

  function teamVisibility() {
    const shell = $('.orchestration-workspace'), tabs = $('.orchestration-tabs');
    if (!shell || !tabs) return;
    const toggle = document.createElement('button');
    toggle.id = 'team-visibility';
    toggle.type = 'button';
    toggle.className = 'team-visibility';
    const active=$('.team-live-count')?.textContent;
    toggle.textContent = 'Команда'+(active&&!active.startsWith('0')?' · '+active.split(' ')[0]:'');
    toggle.setAttribute('aria-controls', 'project-team-panel');
    const panel = $('.team-rail');
    panel.id = 'project-team-panel';
    function paint() {
      toggle.setAttribute('aria-expanded', String(showTeam));
      panel.hidden = !showTeam;
      shell.classList.toggle('team-hidden', !showTeam);
    }
    toggle.onclick = () => {
      showTeam = !showTeam;
      localStorage.setItem('desk-show-team', String(showTeam));
      paint();
    };
    tabs.append(toggle);
    paint();
  }

  document.addEventListener('click',event=>{
    if(!event.target.closest('.project-actions'))$('.project-actions')?.removeAttribute('open');
  });
  document.addEventListener('keydown',event=>{
    const menu=$('.project-actions[open]');
    if(event.key==='Escape'&&menu){menu.open=false;menu.querySelector('summary').focus();}
  });

  render = function() {
    const root = state.project?.root || 'home';
    document.querySelectorAll('details[data-ui-detail]').forEach(detail => {
      disclosureStates.set(renderedRoot + ':' + detail.dataset.uiDetail, detail.open);
    });
    const focused = document.activeElement;
    const focus = focused?.id && /INPUT|TEXTAREA|SELECT/.test(focused.tagName)
      ? { id: focused.id, start: focused.selectionStart, end: focused.selectionEnd } : null;
    baseRender();
    renderedRoot=root;
    simplifyHeader();
    if (state.page === 'chat') {
      simplifyChat();
      teamVisibility();
    }
    document.querySelectorAll('details[data-ui-detail]').forEach(detail => {
      const key = root + ':' + detail.dataset.uiDetail;
      if (disclosureStates.has(key)) detail.open = disclosureStates.get(key);
      if (detail.dataset.uiDetail === 'conversation-history' && state.chatArchive) detail.open = true;
      if (detail.querySelector('.team-worker.selected')) detail.open = true;
    });
    document.querySelectorAll('.sidebar .nav').forEach(button => { button.title = button.textContent.trim();button.setAttribute('aria-label',button.textContent.trim()); });
    if (focus) {
      const input = document.getElementById(focus.id);
      if (input && !input.closest('details:not([open])')) {
        input.focus({ preventScroll: true });
        if (typeof focus.start === 'number' && /TEXTAREA|INPUT/.test(input.tagName) && !['number','checkbox'].includes(input.type)) input.setSelectionRange(focus.start, focus.end);
      }
    }
  };
})();
/* Keep routine task editing short while retaining the complete execution plan. */
(() => {
  const baseTaskDialog = taskDialog;
  taskDialog = function(task = null, status = 'planned') {
    baseTaskDialog(task, status);
    const section = $('.task-execution-fields');
    if (!section) return;
    const details = document.createElement('details');
    details.className = 'task-planning';
    const summary = document.createElement('summary');
    const count = task?.dependsOn?.length || 0;
    summary.textContent = 'Зависимости и ресурсы' + (count ? ' · ' + count : '');
    details.append(summary);
    section.before(details);
    details.append(section);
    details.open = count > 0;
  };
})();
