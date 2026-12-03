(() => {
  const draw = render;
  let renderedPage;
  const scrollAreas = [
    ['.sidebar-scroll', '[data-project]'],
    ['.content', '[data-runtime-root],[data-task],[data-project],[data-decision]'],
    ['.team-rail', '[data-worker],[data-portfolio-project],[data-ui-detail]'],
    ['.chat-messages', '[data-message]'],
    ['.worker-messages', '[data-worker-message]'],
    ['.inbox-container', '[data-decision]'],
    ['.work-strip', '[data-work]'],
    ['.file-browser', '[data-file],[data-doc]'],
    ['.archive-list', '[data-archive-chat]'],
    ['.global-list', '[data-global-skill]'],
    ['.board'], ['.tabs'], ['.preview-body'], ['.markdown'], ['.archive-conversation'],
    ['.agent-question-card'], ['.decision-context p'], ['.approval pre'],
    ['.chat-markdown pre,.markdown pre'], ['.chat-table-scroll'], ['.build-log'],
    ['textarea']
  ];
  const ownerSelector = '[data-scroll-scope],[data-message],[data-worker-message],[data-decision],[data-approval],[data-job]';
  const anchorKeys = ['runtimeRoot','task','project','decision','worker','portfolioProject','uiDetail',
    'message','workerMessage','work','file','doc','archiveChat','globalSkill','job'];

  function anchorKey(element) {
    const key = anchorKeys.find(name => element.dataset[name] !== undefined);
    return JSON.stringify([key, element.dataset[key]]);
  }

  function identity(element, selector) {
    if (element.dataset.scrollScope !== undefined) return element.dataset.scrollScope;
    const owner = element.closest(ownerSelector);
    if (!owner) return element.id;
    const ownerId = owner.dataset.scrollScope ?? owner.dataset.approval ?? anchorKey(owner);
    return JSON.stringify([ownerId, [...owner.querySelectorAll(selector)].indexOf(element)]);
  }

  function capture(element, itemSelector, follow = false) {
    if (!element.clientHeight) return null;
    const {scrollTop: top, scrollLeft: left} = element;
    const selection = element.tagName === 'TEXTAREA' && document.activeElement === element
      ? [element.value, element.selectionStart, element.selectionEnd, element.selectionDirection] : null;
    if (!top && !left && !follow && !selection) return null;
    const bottom = follow && element.scrollHeight - top - element.clientHeight <= 2;
    let anchor, offset;
    if ((top > 0 || follow) && !bottom && itemSelector) {
      const bounds = element.getBoundingClientRect();
      for (const item of element.querySelectorAll(itemSelector)) {
        const rect = item.getBoundingClientRect();
        if (rect.height && rect.bottom > bounds.top && rect.top < bounds.bottom) {
          anchor = anchorKey(item);
          offset = rect.top - bounds.top;
          break;
        }
      }
    }
    return {top, left, bottom, anchor, offset, selection};
  }

  function restore(element, saved, itemSelector) {
    if (!element.clientHeight) return;
    const follow = element.matches('.chat-messages,.worker-messages');
    const request = element.dataset.scrollRequest;
    if (follow && (request || !saved || saved.bottom)) {
      element.scrollTop = request === 'top' ? 0 : element.scrollHeight;
      delete element.dataset.scrollRequest;
      return;
    }
    if (!saved) return;
    if (saved.selection && saved.selection[0] === element.value) {
      element.setSelectionRange(...saved.selection.slice(1));
    }
    const anchor = saved.anchor && [...element.querySelectorAll(itemSelector)].find(item =>
      anchorKey(item) === saved.anchor && item.getBoundingClientRect().height);
    element.scrollTop = anchor
      ? element.scrollTop + anchor.getBoundingClientRect().top - element.getBoundingClientRect().top - saved.offset
      : saved.top;
    element.scrollLeft = saved.left;
  }

  function entries(root, selector) {
    const counts = new Map();
    return [...root.querySelectorAll(selector)].map(element => {
      const id = identity(element, selector);
      const index = counts.get(id) || 0;
      counts.set(id, index + 1);
      return [JSON.stringify([id, index]), element];
    });
  }

  function retainFilePreview(app) {
    if (state.page !== 'files' || !app.moveBefore) return () => {};
    const view = app.querySelector('.preview-body');
    const original = view?.querySelector('iframe,object');
    if (!original || view.dataset.scrollScope !== state.tab) return () => {};
    // Keep the embedded browsing context connected while the surrounding screen rebuilds.
    const holder = document.createElement('div');
    holder.hidden = true;
    document.body.append(holder);
    holder.moveBefore(original, null);
    return () => {
      const view = app.querySelector('.preview-body');
      const replacement = view?.querySelector('iframe,object');
      if (replacement?.tagName === original.tagName) {
        view.moveBefore(original, replacement);
        replacement.remove();
      }
      holder.remove();
    };
  }

  render = function () {
    clearTimeout(liveRenderTimer);
    liveRenderTimer = null;
    const page = JSON.stringify([state.page, state.project?.id]);
    const app = $('#app');
    const saved = scrollAreas.map(([selector, items]) => {
      const view = new Map();
      if (page !== renderedPage && selector !== '.sidebar-scroll') return view;
      const follow = selector === '.chat-messages' || selector === '.worker-messages';
      for (const [id, element] of entries(app, selector)) {
        const position = capture(element, items, follow);
        if (position) view.set(id, position);
      }
      return view;
    });
    const restorePreview = page === renderedPage ? retainFilePreview(app) : () => {};
    try {
      draw();
    } finally {
      restorePreview();
    }
    renderedPage = page;
    scrollAreas.forEach(([selector, items], index) => {
      if (!saved[index].size && !['.chat-messages','.worker-messages'].includes(selector)) return;
      for (const [id, element] of entries(app, selector)) restore(element, saved[index].get(id), items);
    });
  };

  const pending = new Map();
  window.desk.on('delta', ({root, itemId, delta}) => {
    if (root !== state.project?.root) return;
    const key = state.project.id + ':' + itemId;
    state.streams[key] = (state.streams[key] || '') + delta;
    if (state.page !== 'chat' || state.chatArchive) return;
    if (!pending.size) requestAnimationFrame(() => {
      const box = $('.chat-messages');
      if(hasActiveSelection(box)){pending.clear();requestLiveRender();return;}
      if (box?.clientHeight && !state.chatArchive) {
        const position = capture(box, '[data-message]', true);
        for (const [id, streamKey] of pending) {
          const text = state.streams[streamKey];
          if (!text || streamKey !== state.project.id + ':' + id) continue;
          const stream = document.getElementById('stream-' + id);
          if (!stream) {
            requestLiveRender();
            continue;
          }
          const selector = 'pre,.chat-table-scroll';
          const nested = [...stream.querySelectorAll(selector)].map(el => capture(el));
          stream.innerHTML = chatMarkdownHTML(text);
          stream.querySelectorAll(selector).forEach((el, index) => restore(el, nested[index]));
        }
        restore(box, position, '[data-message]');
      }
      pending.clear();
    });
    pending.set(itemId, key);
  });
})();
