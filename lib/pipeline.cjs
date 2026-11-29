const { randomUUID } = require('node:crypto');
const { atomic, json } = require('./store.cjs');
const { sessionInfo } = require('./orchestrator.cjs');

class Pipeline {
  constructor({ store, changed, deliver, specHash, reviewEvidence, pendingWork, acceptanceGate }) {
    Object.assign(this, { store, changed, deliver, specHash, reviewEvidence, pendingWork, acceptanceGate });
    this.projects = new Map();
    this.answering = new Set();
  }

  state(root) {
    if (this.projects.has(root)) return this.projects.get(root);
    const state = json(this.store(root).resolve('.orchestrator/pipeline.json'), {
      version: 1, works: [], decisions: [], inbox: [], processed: [], suspended: true
    });
    if (state.version !== 1 || !['works','decisions','inbox','processed'].every(key => Array.isArray(state[key]))) {
      throw Error('Повреждено состояние конвейера');
    }
    state.suspended = true;
    for (const decision of state.decisions) {
      if (decision.status === 'open' && decision.kind === 'permission') {
        decision.status = 'expired';
        decision.reason = 'Сессия завершилась. Инструмент должен повторить запрос разрешения.';
      }
    }
    this.projects.set(root, state);
    return state;
  }

  save(root) {
    atomic(this.store(root).resolve('.orchestrator/pipeline.json'), this.state(root));
    this.changed(root);
  }

  resume(root) {
    this.state(root).suspended = false;
    this.state(root).continuations = 0;
    this.save(root);
  }

  suspend(root) {
    this.state(root).suspended = true;
    this.save(root);
  }

  enqueue(root, event) {
    const state = this.state(root);
    const id = event.id || randomUUID();
    if (state.processed.includes(id) || state.inbox.some(item => item.id === id)) return id;
    state.inbox.push({ ...event, id, createdAt: new Date().toISOString() });
    this.save(root);
    return id;
  }

  pending(root) {
    const state = this.state(root);
    return state.suspended ? [] : state.inbox.slice(0, 30);
  }

  acknowledge(root, events) {
    const state = this.state(root), ids = new Set(events.map(event => event.id));
    state.inbox = state.inbox.filter(event => !ids.has(event.id));
    state.processed = [...state.processed, ...ids].slice(-2000);
    this.save(root);
  }

  work(root, id) {
    const work = this.state(root).works.find(item => item.id === id);
    if (!work) throw Error('Направление работы не найдено');
    return work;
  }

  createWork(root, { title, goal, kind = 'code' }) {
    if (typeof title !== 'string' || !title.trim() || title.length > 240 ||
        typeof goal !== 'string' || !goal.trim() || goal.length > 30000 ||
        !['code','general','visual'].includes(kind)) throw Error('Укажите название, цель и тип работы');
    const state = this.state(root);
    const number = state.works.length + 1;
    const work = {
      id: randomUUID(), number, title: title.trim(), goal: goal.trim(), kind,
      status: 'active', phase: kind === 'code' ? 'specify' : 'plan',
      specDir: 'specs/' + String(number).padStart(3, '0') + '-work-' + randomUUID().slice(0, 8),
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    };
    state.works.push(work);
    this.save(root);
    return work;
  }

  updateWork(root, id, data) {
    const work = this.work(root, id);
    const status = data.status ?? work.status, phase = data.phase ?? work.phase;
    if (!['active','waiting_user','paused','done'].includes(status) ||
        !['specify','plan','tasks','implement','review','done'].includes(phase)) throw Error('Некорректный этап работы');
    if (work.kind === 'code' && ['implement','review','done'].includes(phase)) {
      this.assertApproved(root, id);
    }
    if(data.summary!==undefined&&(typeof data.summary!=='string'||data.summary.length>12000))throw Error('Итог должен быть текстом до 12000 символов');
    if (status === 'done') {
      this.acceptanceGate?.(root,work);
      const tasks = this.store(root).list('tasks').filter(task => task.workId === id);
      if(work.kind==='code'&&(!tasks.length||!this.reviewEvidence?.(root,work)))throw Error('Для завершения кода нужны выполненные задачи, report.md и review.md');
      if(this.pendingWork?.(root,id))throw Error('В направлении ещё есть работающие или ожидающие исполнители');
      if (tasks.some(task => task.status !== 'done')) throw Error('В направлении остались незавершённые задачи');
      if (!data.summary && !work.summary) throw Error('Запишите итог работы');
      if (this.state(root).decisions.some(decision => decision.workId === id && decision.status === 'open')) {
        throw Error('Сначала разрешите открытые вопросы этого направления');
      }
    }
    Object.assign(work, { status, phase, updatedAt: new Date().toISOString() });
    if (data.summary !== undefined) {
      work.summary = data.summary;
    }
    this.save(root);
    return work;
  }

  assertApproved(root, id) {
    const work = this.work(root, id);
    if (work.kind !== 'code') return;
    if (!work.approvedHash || work.approvedHash !== this.specHash(root, work)) {
      throw Error('Для реализации нужно утверждение актуальных spec.md и plan.md в разделе запросов');
    }
  }

  request(root, input) {
    const questions = input.questions || [{
      id: 'answer', question: input.question,
      options: input.kind === 'plan' ? [{ label: 'Утвердить план' }, { label: 'Нужны изменения' }] : input.options || []
    }];
    if (!Array.isArray(questions) || !questions.length || questions.length > 20 ||
        questions.some(question => typeof question.id !== 'string' || !question.id || question.id.length>1000 || /[\x00-\x1f]/.test(question.id) || ['__proto__','constructor','prototype'].includes(question.id) ||
          typeof question.question !== 'string' || !question.question.trim() || question.question.length > 12000 ||
          question.options && (!Array.isArray(question.options) || question.options.some(option => typeof option.label !== 'string'))) ||
        new Set(questions.map(question => question.id)).size !== questions.length) throw Error('Некорректный запрос решения');
    const state = this.state(root), id = input.id || randomUUID();
    const existing = state.decisions.find(decision => decision.id === id);
    if (existing) return existing;
    if (input.workId) this.work(root, input.workId);
    const decision = {
      id, kind: input.kind || 'question', status: 'open', questions,
      session: input.session || root, workerId: sessionInfo(input.session || root).workerId,
      workId: input.workId || null, taskId: input.taskId || null,
      context: String(input.context || '').slice(0, 16000),
      token: input.token || null, native: !!input.native, consent: input.consent || null,
      createdAt: new Date().toISOString(),recovery:!!input.recovery,workIds:input.workIds||[]
    };
    if (decision.kind === 'plan') {
      if (!decision.workId) throw Error('Утверждение плана должно относиться к направлению работы');
      decision.specHash = this.specHash(root, this.work(root, decision.workId));
      if (!decision.specHash) throw Error('Сначала подготовьте spec.md и plan.md');
    }
    if(decision.kind==='plan')this.work(root,decision.workId).phase='plan';
    state.decisions.push(decision);
    this.save(root);
    return decision;
  }

  async answer(root, id, response) {
    const decision = this.state(root).decisions.find(item => item.id === id);
    if (!decision || decision.status !== 'open') throw Error('Запрос уже обработан или устарел');
    const key = root + ':' + id;
    if (this.answering.has(key)) throw Error('Ответ уже отправляется');
    if (decision.kind !== 'permission') {
      if (!response || !response.answers || typeof response.answers!=='object' || Array.isArray(response.answers) || decision.questions.some(question =>
        !Object.hasOwn(response.answers,question.id) ||
        typeof response.answers[question.id] !== 'string' || !response.answers[question.id].trim())) {
        throw Error('Ответьте на все вопросы');
      }
      if (Object.values(response.answers).some(text => text.length > 30000)) throw Error('Ответ слишком длинный');
    }
    if (decision.kind === 'plan' && response.action === 'approve') {
      const work = this.work(root, decision.workId);
      if (decision.specHash !== this.specHash(root, work)) throw Error('План изменился после запроса. Нужен новый запрос утверждения');
    }
    this.answering.add(key);
    try {
      if(!(decision.recovery&&response.action==='pause'))await this.deliver(root, decision, response);
      decision.status = 'answered';
      decision.response = decision.kind==='permission'?{action:response.action}:response;
      decision.answeredAt = new Date().toISOString();
      if (decision.workId) {
        const work = this.work(root, decision.workId);
        if (decision.kind === 'plan' && response.action === 'approve') {
          work.approvedHash = decision.specHash;
          work.phase = 'tasks';
        }
        work.status = decision.kind==='review-budget'&&response.answers?.answer==='Оставить на паузе'?'paused':'active';
      }
      this.state(root).suspended = !!(decision.recovery&&response.action==='pause');
      if(decision.recovery)decision.workIds.forEach(id=>{this.work(root,id).status=response.action==='pause'?'paused':'active';});
      this.state(root).continuations = 0;
      this.save(root);
      return { answered: true };
    } finally { this.answering.delete(key); }
  }

  afterSupervisor(root, jobs) {
    const state = this.state(root);
    if (state.suspended || state.inbox.length || state.decisions.some(decision=>decision.status==='open'&&!decision.workId)) return;
    const unfinished = state.works.filter(work => work.status === 'active');
    const ready = unfinished.filter(work =>
      !state.decisions.some(decision => decision.status === 'open' && decision.workId === work.id) &&
      !jobs.some(job => job.workId === work.id && ['queued','starting','running'].includes(job.status)));
    if (!ready.length) return;
    state.continuations = (state.continuations || 0) + 1;
    if (state.continuations > 4) {
      this.request(root, {
        id: 'stalled-' + randomUUID(), session: root, kind: 'question',recovery:true,workIds:ready.map(work=>work.id),
        question: 'Супервизор не завершил следующий этап за четыре шага. Как продолжить?',
        context: 'Направления: ' + ready.map(work => work.title).join(', '),
        options: [{ label: 'Продолжить с уточнением плана' }, { label: 'Приостановить эти направления' }]
      });
      ready.forEach(work => { work.status = 'waiting_user'; });
      this.save(root);
      return;
    }
    this.enqueue(root, {
      kind: 'continue',
      text: 'Продолжи конвейер по активным направлениям: ' + ready.map(work => work.id + ' ' + work.title).join(', ') +
        '. Выполни следующий этап, передай готовые задачи исполнителям, зарегистрируй необходимое решение через decision_request или зафиксируй завершение через work_update. Другие направления веди параллельно.'
    });
  }

  snapshot(root) {
    const state = this.state(root);
    return {
      works: state.works.map(work=>({...work,status:state.decisions.some(decision=>decision.workId===work.id&&decision.status==='open')?'waiting_user':work.status})), decisions: state.decisions.filter(decision => decision.status === 'open'),
      pendingMessages: state.inbox.filter(event => event.kind === 'user').length,
      suspended: state.suspended
    };
  }
}
module.exports = { Pipeline };
