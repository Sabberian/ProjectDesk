const { randomUUID } = require('node:crypto');
const { atomic, json } = require('./store.cjs');
const { sessionInfo } = require('./orchestrator.cjs');

class Pipeline {
  constructor({ store, changed, deliver, specHash, reviewEvidence, pendingWork, acceptanceGate, workflowMode }) {
    Object.assign(this, { store, changed, deliver, specHash, reviewEvidence, pendingWork, acceptanceGate, workflowMode });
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
      if(decision.answerDelivery?.status==='sending'){decision.answerDelivery.status='unknown';decision.answerDelivery.error='Приложение завершилось до подтверждения доставки. Не повторять ответ без сверки.';}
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
    for(const work of this.state(root).works)work.continuationAttempts=0;
    this.save(root);
  }

  suspend(root) {
    this.state(root).suspended = true;
    this.save(root);
  }

  enqueue(root, event) {
    const state = this.state(root);
    const id = event.id || randomUUID();
    if (require('./event-receipts.cjs').has(this.store(root),id)||state.processed.includes(id) || state.inbox.some(item => item.id === id)) return id;
    state.inbox.push({ ...event, id, createdAt: new Date().toISOString() });
    this.save(root);
    return id;
  }

  pending(root) {
    const state = this.state(root);
    if(state.suspended)return [];if(state.activeDispatch)return state.inbox.filter(event=>state.activeDispatch.eventIds.includes(event.id));
    return state.inbox.filter(e=>!require('./event-receipts.cjs').has(this.store(root),e.id)).slice(0, 30);
  }

  acknowledge(root, events) {
    const state = this.state(root), ids = new Set(events.map(event => event.id));
    for(const id of ids)require('./event-receipts.cjs').record(this.store(root),id);
    state.inbox = state.inbox.filter(event => !ids.has(event.id));
    state.processed = [...new Set([...state.processed, ...ids])].slice(-2000);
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
    const workflowMode=this.workflowMode?.(root)||'strict';
    const work = {
      id: randomUUID(), number, title: title.trim(), goal: goal.trim(), kind,
      workflowMode,status: 'active', phase: kind === 'code'&&workflowMode==='strict' ? 'specify' : workflowMode==='light'?'tasks':'plan',
      specDir: 'specs/' + String(number).padStart(3, '0') + '-work-' + randomUUID().slice(0, 8),
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    };
    state.works.push(work);
    this.save(root);
    return work;
  }

  supersedeWork(root, id, summary) {
    const work = this.work(root, id);
    if (typeof summary !== 'string' || !summary.trim() || summary.length > 12000) throw Error('Укажите, чем заменено направление');
    summary = summary.trim();
    if (work.status === 'superseded' && work.summary === summary) return work;
    if (work.status !== 'paused') throw Error('Заменить можно только направление на паузе');
    const tasks = this.store(root).list('tasks').filter(t => t.workId === id);
    if (tasks.some(t => !['done','cancelled','superseded'].includes(t.status)) || this.pendingWork?.(root, id)) throw Error('В направлении осталась незавершённая работа');
    const state = this.state(root);
    if (state.decisions.some(d => d.workId === id && (d.status === 'open' || d.answerDelivery?.status === 'unknown'))) throw Error('Сначала разрешите открытые вопросы направления');
    const index = state.works.indexOf(work), now = new Date().toISOString();
    const closed = {...work, status:'superseded', summary, completedAt:now, updatedAt:now};
    state.works[index] = closed;
    try { this.save(root); } catch (error) { state.works[index] = work; throw error; }
    return closed;
  }

  updateWork(root, id, data) {
    const work = this.work(root, id);
    if (work.status === 'superseded') throw Error('Направление заменено и находится в истории');
    const status = data.status ?? work.status, phase = data.phase ?? work.phase;
    if (!['active','waiting_user','paused','done'].includes(status) ||
        !['specify','plan','tasks','implement','review','done'].includes(phase)) throw Error('Некорректный этап работы');
    if (work.kind === 'code' && ['implement','review','done'].includes(phase)) {
      this.assertApproved(root, id);
    }
    if(data.summary!==undefined&&(typeof data.summary!=='string'||data.summary.length>12000))throw Error('Итог должен быть текстом до 12000 символов');
    if (status === 'done') {
      this.acceptanceGate?.(root,work);
      const tasks = this.store(root).list('tasks').filter(task => task.workId === id&&!(task.type?.startsWith('review:')&&['cancelled','superseded'].includes(task.status)));
      if(work.kind==='code'&&(!tasks.length||!this.reviewEvidence?.(root,work)))throw Error('Для завершения кода нужны выполненные задачи, report.md и review.md');
      if(this.pendingWork?.(root,id))throw Error('В направлении ещё есть работающие или ожидающие исполнители');
      if (tasks.some(task => task.status !== 'done')) throw Error('В направлении остались незавершённые задачи');
      if (!data.summary && !work.summary) throw Error('Запишите итог работы');
      if (this.state(root).decisions.some(decision => decision.workId === id && (decision.status === 'open'||decision.answerDelivery?.status==='unknown'))) {
        throw Error('Сначала разрешите открытые вопросы этого направления');
      }
    }
    const updatedAt=new Date().toISOString();
    if(status==='done'&&work.status!=='done')work.completedAt=updatedAt;
    else if(status!=='done')delete work.completedAt;
    Object.assign(work, { status, phase, updatedAt });
    if (data.summary !== undefined) {
      work.summary = data.summary;
    }
    this.save(root);
    return work;
  }

  assertApproved(root, id) {
    const work = this.work(root, id);
    if (work.kind !== 'code'||work.workflowMode==='light') return;
    if (!work.approvedHash || work.approvedHash !== this.specHash(root, work)) {
      throw Error('Для реализации нужно утверждение актуальных spec.md и plan.md в разделе запросов');
    }
  }

  request(root, input) {
    if (input.workId && this.work(root,input.workId).status === 'superseded') throw Error('Направление заменено и находится в истории');
    const questions = input.questions || [{
      id: 'answer', question: input.question,
      options: input.kind === 'plan' ? [{ label: 'Утвердить план' }, { label: 'Нужны изменения' }] : input.options || []
    }];
    if (!Array.isArray(questions) || !questions.length || questions.length > 20 ||
        questions.some(question => typeof question.id !== 'string' || !question.id || question.id.length>1000 || /[\x00-\x1f]/.test(question.id) || ['__proto__','constructor','prototype'].includes(question.id) ||
          typeof question.question !== 'string' || !question.question.trim() || question.question.length > 12000 ||
          question.options && (!Array.isArray(question.options) || question.options.some(option => typeof option.label !== 'string'))) ||
        new Set(questions.map(question => question.id)).size !== questions.length) throw Error('Некорректный запрос решения');
    const bindings=require('./decision-bindings.cjs'),binding=bindings.proposal(this,root,input);
    const state = this.state(root), id = input.id || randomUUID();
    const grant=binding&&(state.delegations||[]).find(item=>bindings.matches(item,binding));
    if(grant)return {id:grant.sourceDecisionId,kind:'question',status:'delegated',bindingId:grant.id,sourceDecisionId:grant.sourceDecisionId,binding,response:{action:'delegate'},instruction:'Выбери техническое решение в указанной области. Это не утверждение плана, сборки, установки или разрешение внешних действий.'};
    const existing = state.decisions.find(decision => decision.id === id);
    if(existing?.binding)throw Error('Прежняя область делегирования изменилась или отозвана; создайте новый запрос');
    if (existing) return existing;
    if (input.workId) this.work(root, input.workId);
    const decision = {
      id, kind: input.kind || 'question', status: 'open', questions,...(binding?{binding,technicalScope:input.technicalScope}:{}),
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
    const decision = this.state(root).decisions.find(item => item.id === id),key=root+':'+id;
    if(this.answering.has(key))throw Error('Ответ уже отправляется');
    if(decision?.status==='answered'&&decision.answerDelivery?.status==='sent'&&JSON.stringify(decision.response)===JSON.stringify(response))return {answered:true,reused:true};
    if (!decision || decision.status !== 'open') throw Error('Запрос уже обработан или требует сверки доставки; ответ повторно не отправлен');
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
    const delegated=!!decision.binding&&require('./decision-bindings.cjs').requested(response);
    if(response.action==='delegate'&&!decision.binding)throw Error('Этот запрос не предлагает ограниченное техническое делегирование');
    if(delegated){const current=require('./decision-bindings.cjs').proposal(this,root,decision);if(current.fingerprint!==decision.binding.fingerprint)throw Error('Область решения изменилась; нужен актуальный запрос');}
    this.answering.add(key);
    try {
      if(decision.recovery&&response.action!=='pause')await this.deliver(root,decision,response);
      decision.status = 'answered';
      decision.response = decision.kind==='permission'?{action:response.action}:response;
      decision.answeredAt = new Date().toISOString();
      if(delegated){const state=this.state(root);state.delegations??=[];state.delegations.push({id:randomUUID(),sourceDecisionId:decision.id,...decision.binding,grantedAt:decision.answeredAt});}
      if (decision.workId) {
        const work = this.work(root, decision.workId);
        if(decision.recovery&&decision.id.startsWith('stalled-')&&response.action!=='pause')work.lastStallAnswer=work.continuationFingerprint;
        if (decision.kind === 'plan' && response.action === 'approve') {
          work.approvedHash = decision.specHash;
          work.phase = 'tasks';
        }
        work.status = decision.kind==='review-budget'&&response.answers?.answer==='Оставить на паузе'?'paused':'active';
      }
      if(!decision.native&&!decision.workerId&&!(decision.recovery&&decision.workId&&response.action==='pause'))this.state(root).suspended = !!(decision.recovery&&response.action==='pause');
      if(decision.recovery)decision.workIds.forEach(id=>{this.work(root,id).status=response.action==='pause'?'paused':'active';});
      this.state(root).continuations = 0;
      for(const work of this.state(root).works)if(work.id===decision.workId||decision.workIds.includes(work.id))work.continuationAttempts=0;
      decision.answerDelivery={status:decision.recovery?'not-required':'sending',startedAt:decision.answeredAt};
      this.save(root);
      if(!decision.recovery){await this.deliver(root,decision,response);decision.answerDelivery.status='sent';decision.answerDelivery.completedAt=new Date().toISOString();this.save(root);}
      return { answered: true };
    } catch(error){if(decision.answerDelivery?.status==='sending'){decision.answerDelivery.status='unknown';decision.answerDelivery.error=error.message;this.state(root).suspended=true;this.save(root);}throw error;} finally { this.answering.delete(key); }
  }

  resolveAnswerDelivery(root,id,observation){
    const decision=this.state(root).decisions.find(item=>item.id===id);
    if(decision?.answerDelivery?.status!=='unknown')throw Error('Нет неопределённой доставки для сверки');
    if(typeof observation!=='string'||observation.trim().length<10||observation.length>2000)throw Error('Опишите результат ручной сверки: от 10 до 2000 символов');
    decision.answerDelivery={...decision.answerDelivery,status:'manually-reconciled',observation:observation.trim(),observedBy:'user',observedAt:new Date().toISOString(),replayed:false};
    this.save(root);return decision.answerDelivery;
  }

  revokeDelegation(root,id) {
    const grant=(this.state(root).delegations||[]).find(item=>item.id===id);if(!grant)throw Error('Делегирование не найдено');
    if(!grant.revokedAt){grant.revokedAt=new Date().toISOString();this.save(root);}return grant;
  }

  afterSupervisor(root, jobs) {
    const state = this.state(root);
    if (state.suspended || state.inbox.length || state.decisions.some(decision=>(decision.status==='open'||decision.answerDelivery?.status==='unknown')&&!decision.workId)) return;
    const unfinished = state.works.filter(work => work.status === 'active');
    const ready = unfinished.filter(work =>
      !state.decisions.some(decision => (decision.status === 'open'||decision.answerDelivery?.status==='unknown') && decision.workId === work.id) &&
      !jobs.some(job => job.workId === work.id && ['queued','starting','running','cancelling'].includes(job.status)));
    if (!ready.length) return;
    const continuing=[];
    for(const work of ready){
      const fingerprint=JSON.stringify([work.phase,work.approvedHash,jobs.filter(j=>j.workId===work.id).map(j=>[j.id,j.status])]);
      if(work.scopeWait)continue;
      if(work.continuationFingerprint!==fingerprint){delete work.waitReason;delete work.lastStallAnswer;work.continuationFingerprint=fingerprint;work.continuationAttempts=0;}
      work.continuationAttempts=(work.continuationAttempts||0)+1;
      if(work.continuationAttempts>4){
        if(work.lastStallAnswer===fingerprint){
          work.waitReason='Ожидает изменения этапа или заданий после уточнения плана';
          continue;
        }
        this.request(root,{id:'stalled-'+randomUUID(),session:root,kind:'question',recovery:true,workId:work.id,workIds:[work.id],question:'Нет изменения этапа или задач за четыре шага. Как продолжить?',context:work.title,options:[{label:'Продолжить с уточнением плана'},{label:'Приостановить это направление'}]});
        work.status='waiting_user';
      }else continuing.push(work);
    }
    this.save(root);
    if(!continuing.length)return;
    this.enqueue(root, {
      kind: 'continue',
      text: 'Продолжи конвейер по активным направлениям: ' + continuing.map(work => work.id + ' ' + work.title).join(', ') +
        '. Выполни следующий этап, передай готовые задачи исполнителям, зарегистрируй необходимое решение через decision_request или зафиксируй завершение через work_update. Другие направления веди параллельно.'
    });
  }

  snapshot(root) {
    const state = this.state(root),bindingCache=(state.delegations||[]).some(item=>!item.revokedAt)?{tasks:this.store(root).taskSummaries({context:true}),works:new Map()}:null;
    return {
      works: state.works.map(work=>({...work,status:state.decisions.some(decision=>decision.workId===work.id&&decision.status==='open')?'waiting_user':work.status})), decisions: state.decisions.filter(decision => decision.status === 'open'||decision.answerDelivery?.status==='unknown'),
      delegations: (state.delegations||[]).map(item=>{let current=false;try{if(item.revokedAt)return {...item,current};const bindings=require('./decision-bindings.cjs');current=bindings.matches(item,bindings.proposal(this,root,{workId:item.scope.workId,taskId:item.scope.taskId,technicalScope:item.scope.description},bindingCache));}catch{}return {...item,current};}),
      dispatch:state.activeDispatch?{...state.activeDispatch}:null,
      pendingMessages: state.inbox.filter(event => event.kind === 'user').length,
      suspended: state.suspended
    };
  }
}
module.exports = { Pipeline };
