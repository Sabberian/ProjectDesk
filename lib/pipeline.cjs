const { randomUUID } = require('node:crypto');
const { atomic, json } = require('./store.cjs');
const { sessionInfo } = require('./orchestrator.cjs');

class Pipeline {
  constructor({ internalWaitProof, runningReviews, resolveStalls=false, store, changed, deliver, specHash, reviewEvidence, pendingWork, acceptanceGate, workflowMode, planAccess, acceptedResult, blockedReview }) {
    Object.assign(this, { internalWaitProof, runningReviews, resolveStalls, store, changed, deliver, specHash, reviewEvidence, pendingWork, acceptanceGate, workflowMode, planAccess, acceptedResult, blockedReview });
    this.projects = new Map();
    this.answering = new Set();this.startupHeld=new WeakSet();
  }

  state(root) {
    if (this.projects.has(root)) return this.projects.get(root);
    const state = json(this.store(root).resolve('.orchestrator/pipeline.json'), {
      version: 1, works: [], decisions: [], inbox: [], processed: [], suspended: true
    });
    if (state.version !== 1 || !['works','decisions','inbox','processed'].every(key => Array.isArray(state[key]))) {
      throw Error('Повреждено состояние конвейера');
    }
    if(state.suspended===false)this.startupHeld.add(state);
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
    this.startupHeld.delete(this.state(root));
    this.state(root).suspended = false;
    this.state(root).continuations = 0;
    for(const work of this.state(root).works)if(!work.reviewHold)work.continuationAttempts=0;
    this.save(root);
  }

  suspend(root) {
    this.startupHeld.delete(this.state(root));
    this.state(root).suspended = true;
    this.save(root);
  }

  enqueue(root, event, continuing = []) {
    const state = this.state(root);
    const id = event.id || randomUUID();
    if (require('./event-receipts.cjs').has(this.store(root),id)||state.processed.includes(id) || state.inbox.some(item => item.id === id)) return id;
    const awaiting=state.works.filter(w=>w.waitForReply&&w.status==='active');
    const handoff=!event.keepWaiting&&['portfolio_assignment','user'].includes(event.kind)?awaiting.filter(w=>
      event.workId?event.workId===w.id:awaiting.length===1&&!w.remediationTaskId):[];
    const entry = { ...event, id, createdAt: new Date().toISOString() };
    // Never debit an unrelated neighbour before the shared inbox write succeeds.
    const released = new Set(continuing);
    const attempts=work=>work.pendingResultTaskId||work.pendingResults?.length?1:(work.continuationAttempts||0)+1;
    if (released.size) {
      // Publish the event and consume its retry markers in the same write.
      const works = state.works.map(work => {
        if (!released.has(work)) return work;
        const next = {...work,continuationAttempts:attempts(work)};
        delete next.pendingResultTaskId;
        delete next.pendingResults;
        return next;
      });
      atomic(this.store(root).resolve('.orchestrator/pipeline.json'),
        {...state, works, inbox:[...state.inbox, entry]});
      for (const work of released) {
        work.continuationAttempts=attempts(work);
        delete work.pendingResultTaskId;
        delete work.pendingResults;
      }
      state.inbox.push(entry);
      this.changed(root);
      return id;
    }
    if(handoff.length){
      const works=state.works.map(w=>handoff.includes(w)?{...w,waitForReply:undefined,waitReason:undefined,continuationAttempts:0}:w);
      atomic(this.store(root).resolve('.orchestrator/pipeline.json'),{...state,works,inbox:[...state.inbox,entry]});
      for(const w of handoff){delete w.waitForReply;delete w.waitReason;w.continuationAttempts=0;}
      state.inbox.push(entry);this.changed(root);return id;
    }
    state.inbox.push(entry);
    this.save(root);
    return id;
  }

  askSupervisor(root,job,args) {
    if(!job?.id||!job.taskId||job.status!=='running'||job.reviewId||
      (args.kind!==undefined&&args.kind!=='question')||
      (args.taskId!==undefined&&args.taskId!==job.taskId)||(args.workId!==undefined&&args.workId!==job.workId))
      throw Error('Канал технических вопросов доступен только исполнителю текущей задачи');
    const question=args.question,context=args.context??'';
    if(typeof question!=='string'||!question.trim()||question.length>2000||typeof context!=='string'||context.length>4000)
      throw Error('Нужен вопрос до 2000 символов и контекст до 4000');
    if(args.technicalScope!==undefined&&(typeof args.technicalScope!=='string'||args.technicalScope.length>2000))
      throw Error('Текст технической области ограничен 2000 символами');
    // Advisory text is never routed through request(), delegation or plan approval.
    const payload={workerId:job.id,taskId:job.taskId,workId:job.workId,question:question.trim(),context,
      ...(args.technicalScope?.trim()?{scopeNote:args.technicalScope.trim()}:{})};
    const id='worker-question-'+require('node:crypto').createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    this.enqueue(root,{id,kind:'worker_question',workerId:job.id,workId:job.workId,
      text:'Технический вопрос исполнителя. Это не согласие пользователя. Проверь актуальность и ответь через team_message. '+JSON.stringify(payload)});
    return {id,target:'supervisor',authorized:false};
  }

  pending(root) {
    const state = this.state(root);
    if(state.suspended||!state.inbox.length)return [];
    if(state.activeDispatch){
      const events=new Map(state.inbox.map(event=>[event.id,event]));
      return state.activeDispatch.eventIds.map(id=>events.get(id)).filter(Boolean);
    }
    const store=this.store(root),receipts=require('./event-receipts.cjs');
    const batch=[];
    let bytes=0;
    const priority=new Set(['user','portfolio_assignment','worker_message','decision','worker_decision','approval','worker_question']);
    const direct=[],background=[];
    // A reviewer submits the verdict before its final turn ends. Keep it in the
    // durable inbox briefly so the ordinary completion can join that same event.
    // Previously claimed events above, direct messages and other jobs never wait.
    let running;
    const now=Date.now();
    for(const event of state.inbox){
      if(event.kind==='review_report'&&event.id.startsWith('review-report-')&&this.runningReviews){
        const age=now-Date.parse(event.createdAt);
        if(age>=0&&age<30000){
          running??=new Set(this.runningReviews(root));
          if(running.has(event.id.slice('review-report-'.length)))continue;
        }
      }
      (priority.has(event.kind)?direct:background).push(event);
    }
    // Keep FIFO in each lane. Leave room for results even during bursts of instructions.
    const ordered=[];
    for(let i=0,j=0;i<direct.length||j<background.length;){
      for(let n=0;n<5&&i<direct.length;n++)ordered.push(direct[i++]);
      if(j<background.length)ordered.push(background[j++]);
    }
    for(const event of ordered){
      if(receipts.has(store,event.id))continue;
      const size=Buffer.byteLength(JSON.stringify([event.kind,event.text]),'utf8');
      if(batch.length&&(batch.length===30||bytes+size>128*1024))break;
      batch.push(event);
      bytes+=size;
    }
    return batch;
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

  createWork(root, input) {
    const {title,goal,kind='code'}=input;
    if (typeof title !== 'string' || !title.trim() || title.length > 240 ||
        typeof goal !== 'string' || !goal.trim() || goal.length > 30000 ||
        !['code','general','visual'].includes(kind)) throw Error('Укажите название, цель и тип работы');
    const state = this.state(root);
    const number = state.works.length + 1;
    const processPlan=require('./adaptive.cjs').workflow(this.workflowMode?.(root)||'strict',input);
    const {workflowMode}=processPlan;
    const work = {
      id: randomUUID(), number, title: title.trim(), goal: goal.trim(), kind,
      ...processPlan,status: 'active', phase: kind === 'code'&&workflowMode==='strict' ? 'specify' : workflowMode==='light'?'tasks':'plan',
      specDir: 'specs/' + String(number).padStart(3, '0') + '-work-' + randomUUID().slice(0, 8),
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    };
    state.works.push(work);
    this.save(root);
    return work;
  }

  supersedeWork(root, id, summary, replacement) {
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
    const closed = {...work, status:'superseded', ...(replacement?{replacement}:{}), summary, completedAt:now, updatedAt:now};
    state.works[index] = closed;
    try { this.save(root); } catch (error) { state.works[index] = work; throw error; }
    return closed;
  }

  // Receipts come only from the host's verified result ledger. Never infer
  // acceptance from a report, task revision, decision answer or message.
  acceptTaskResult(root, taskId) {
    const state = this.state(root);
    const affected = state.works.filter(w => !['done','superseded'].includes(w.status) &&
      w.resultWaits?.some(wait => wait.taskId === taskId));
    if (!affected.length || !this.acceptedResult) return false;
    const receipt = this.currentTaskReceipt(root, taskId);
    if (!receipt) return false;
    const changes = [];
    for (const work of affected) {
      const match = wait => wait.taskId === taskId && wait.version === receipt.version;
      const resolved = work.resultWaits.filter(match);
      if (!resolved.length) continue;
      const remaining = work.resultWaits.filter(wait => !match(wait));
      const proofs = resolved.map(wait => ({...wait, evidenceId:receipt.evidenceId}));
      const history = work.resultHistory || [];
      const fresh = proofs.filter(proof => !history.some(item =>
        item.taskId === taskId && item.version === proof.version &&
        item.condition === proof.condition && item.evidenceId === proof.evidenceId));
      const next = {...work, resultWaits:remaining, updatedAt:new Date().toISOString(),
        resultHistory:[...history, ...fresh], pendingResults:[...this.pendingProofs(work).filter(item => !resolved.some(wait=>match(item)&&item.condition===wait.condition)), ...proofs]};
      if (!remaining.length) {
        next.continuationAttempts = 0;
        next.pendingResultTaskId = taskId;
      }
      changes.push({work, next});
    }
    if (!changes.length) return false;
    // Keep references held by callers, but publish only after persistence.
    const replacements = new Map(changes.map(({work,next}) => [work,next]));
    atomic(this.store(root).resolve('.orchestrator/pipeline.json'),
      {...state, works:state.works.map(work => replacements.get(work) || work)});
    for (const {work,next} of changes) Object.assign(work,next);
    this.changed(root);
    return true;
  }

  pendingProofs(work) {
    if (work.pendingResults) return work.pendingResults;
    if (!work.pendingResultTaskId) return [];
    // Earlier candidates appended the releasing proof last in the same write.
    const last = work.resultHistory?.at(-1);
    if (last?.taskId !== work.pendingResultTaskId || !last.version || !last.condition)
      throw Error('Нет подтверждения отложенного результата');
    return [last];
  }

  validatePendingResults(root, work) {
    const proofs = this.pendingProofs(work);
    if (!proofs.length) return true;
    const valid = [], waits = [];
    for (const proof of proofs) {
      const {taskId,version,condition,evidenceId} = proof;
      const live = this.currentTaskReceipt(root, taskId);
      if (live && live.version === version && live.evidenceId === evidenceId) valid.push(proof);
      else waits.push({taskId,version,condition});
    }
    if (!waits.length) return true;
    // Keep history intact. afterSupervisor persists restored waits with the queue.
    work.resultWaits = waits;
    work.pendingResults = valid;
    delete work.pendingResultTaskId;
    return false;
  }

  currentTaskReceipt(root, taskId) {
    if (!this.acceptedResult) return null;
    let task;
    try { task = this.store(root).task(taskId); }
    catch (error) {
      if (error.message === 'Задача не найдена') return null;
      throw error;
    }
    if (task.id !== taskId || task.status !== 'done') return null;
    const receipt = this.acceptedResult(root, task);
    if (receipt?.taskId !== taskId || receipt.accepted !== true ||
        typeof receipt.evidenceId !== 'string' || !receipt.evidenceId.trim()) return null;
    return receipt;
  }

  resultWait(root, input) {
    const {taskId,version,condition} = input || {};
    if (typeof taskId !== 'string' || !/^[a-zA-Z0-9-]+$/.test(taskId) ||
        typeof version !== 'string' || !/^[a-f0-9]{40}$/.test(version) ||
        typeof condition !== 'string' || !condition.trim() || condition.length > 500 ||
        this.store(root).task(taskId).id !== taskId) throw Error('Укажите задачу, версию результата и условие продолжения');
    return {taskId, version, condition:condition.trim()};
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
    this.expireTaskQuestions(root);
      this.acceptanceGate?.(root,work);
      const related = this.store(root).list('tasks').filter(task=>task.workId===id);
      const tasks=related.filter(task=>!(task.type?.startsWith('review:')&&['cancelled','superseded'].includes(task.status))&&!require('./task-plan.cjs').retiredDiagnostic(task,related));
      if(work.kind==='code'&&(!tasks.length||!this.reviewEvidence?.(root,work)))throw Error('Для завершения кода нужны выполненные задачи, report.md и review.md');
      if(this.pendingWork?.(root,id))throw Error('В направлении ещё есть работающие или ожидающие исполнители');
      if (tasks.some(task => task.status !== 'done')) throw Error('В направлении остались незавершённые задачи');
      if (!data.summary && !work.summary) throw Error('Запишите итог работы');
      if (this.state(root).decisions.some(decision => decision.workId === id && (decision.status === 'open'||decision.answerDelivery?.status==='unknown'))) {
        throw Error('Сначала разрешите открытые вопросы этого направления');
      }
    }
    let resultWaits = work.resultWaits || [], correction, replacementProof;
    if (data.resultWait !== undefined) {
      if (!this.acceptedResult) throw Error('Не подключена проверка приёмки результата');
      if (status !== 'active') throw Error('Укажите ожидание активного направления');
      const wait = this.resultWait(root, data.resultWait);
      const same = item => item.taskId === wait.taskId && item.version === wait.version;
      const previous = data.resultWait.replaceVersion;
      const sourceCondition=data.resultWait.replaceCondition;
      if(sourceCondition!==undefined&&(previous===undefined||typeof sourceCondition!=='string'||!sourceCondition.trim()||sourceCondition.length>500))
        throw Error('Укажите версию и исходное условие заменяемого ожидания');
      const from=sourceCondition?.trim()??wait.condition;
      const generation=data.resultWait.replaceGeneration;
      const history=work.resultCorrections||[];
      if(generation!==undefined&&(previous===undefined||!Number.isSafeInteger(generation)||generation<0||generation>history.length))
        throw Error('Укажите актуальную ревизию замен из work_state');
      let duplicate=false;
      if (previous !== undefined) {
        const applied=history.some((item,index)=>(generation===undefined||generation===index)&&item.taskId===wait.taskId&&item.version===previous&&item.condition===from&&item.replacedBy===wait.version&&(item.newCondition??item.condition)===wait.condition);
        if(generation!==undefined&&generation!==history.length&&!applied)throw Error('Ревизия замен изменилась, перечитайте work_state');
        duplicate=!!applied;
        if(!duplicate){
        const candidates=resultWaits.filter(item=>item.taskId===wait.taskId&&item.version===previous);
        const old=candidates.find(item=>item.condition===from);
        if (typeof previous !== 'string' || previous === wait.version || !old)
          throw Error('Укажите текущую версию заменяемого ожидания этой задачи');
        // A replay is harmless, but removing a different wait requires live proof.
        if (work.resultHistory?.some(same)) {
          const live=this.currentTaskReceipt(root,wait.taskId);
          if(live?.version!==wait.version)throw Error('Приёмка заменяющей версии не подтверждена');
          if(work.resultHistory.some(item=>same(item)&&item.condition===wait.condition))
            replacementProof={...wait,evidenceId:live.evidenceId};
        }
        resultWaits = resultWaits.filter(item => item !== old);
        correction = {...old, replacedBy:wait.version, newCondition:wait.condition, replacedAt:new Date().toISOString()};
        }
      }
      const replay = work.resultHistory?.some(item => same(item) && item.condition === wait.condition)||(!previous&&work.resultCorrections?.some(sameWait=>same(sameWait)&&sameWait.condition===wait.condition));
      // A stale delivery carries an old status, phase and sometimes a blocker.
      // Ignore the envelope as a unit. A new replacement with live proof still applies.
      if(duplicate||(!correction&&(replay||resultWaits.some(item=>same(item)&&item.condition===wait.condition)))) return work;
      // acceptedTaskResult requires an integrated goal. A new wait for this
      // goal's own output would block the work needed for that integration.
      if(!replay&&!previous&&work.kind==='code'&&this.store(root).task(wait.taskId).workId===work.id)
        throw Error('Для результата этого же направления укажите waitForReply с условием продолжения. resultWait требует интеграции другого направления.');
      if (!replay&&!resultWaits.some(item=>same(item)&&item.condition===wait.condition)) resultWaits=[...resultWaits,wait];
    }
    // An integrated work can retire its own obsolete staging dependencies.
    // Never attest the individual revision or notify a downstream consumer.
    let retired=[];
    if(status==='done' && work.kind==='code' && resultWaits.length && this.acceptanceGate && this.internalWaitProof){
      const ids=this.internalWaitProof(root,work,resultWaits);
      retired=resultWaits.filter(item=>ids.has(item));
      resultWaits=resultWaits.filter(item=>!ids.has(item));
    }
    if (status === 'done' && resultWaits.length) throw Error('Ожидается приёмка зависимого результата');
    if(status==='done'&&!this.validatePendingResults(root,work)){
      this.save(root);
      throw Error('Ожидается приёмка зависимого результата');
    }
    const next={...work};
    const updatedAt=new Date().toISOString();
    if(data.blockerKey!==undefined&&(!data.waitForReply?.trim?.()||typeof data.blockerKey!=='string'||!data.blockerKey))throw Error('Укажите код и условие устранения блокера');

    if(data.waitForReply!==undefined&&(typeof data.waitForReply!=='string'||data.waitForReply.length>500||status!=='active'))throw Error('Укажите условие ожидания активной задачи до 500 символов');
    if(data.waitForReply?.trim()){
      const taskId=require('./technical-blocker.cjs').ensure(this.store(root),next,data.waitForReply.trim(),data.blockerKey);
      if(taskId)next.remediationTaskId=taskId;
    }
    if(status==='done'&&next.status!=='done')next.completedAt=updatedAt;
    else if(status!=='done')delete next.completedAt;
    if(data.waitForReply!==undefined||next.phase!==phase||status!=='active'){
      if(next.waitForReply){delete next.waitForReply;delete next.waitReason;}
      if(data.waitForReply?.trim()){
        next.waitForReply=data.waitForReply.trim();next.waitReason='Ожидание ответа — '+next.waitForReply;
      }
    }
    if(replacementProof){
      next.pendingResults=[...this.pendingProofs(next).filter(item=>item.taskId!==replacementProof.taskId||item.version!==replacementProof.version||item.condition!==replacementProof.condition),replacementProof];
    }
    if (correction) next.resultCorrections = [...(next.resultCorrections || []), correction];
    if (data.resultWait !== undefined || retired.length) next.resultWaits = resultWaits;
    if(retired.length)next.retiredInternalWaits=[...(work.retiredInternalWaits||[]),
      ...retired.map(item=>({...item,reason:'superseded-by-final-integration',retiredAt:updatedAt}))];
    Object.assign(next, { status, phase, updatedAt });
    if (data.summary !== undefined) {
      next.summary = data.summary;
    }
    const state=this.state(root);
    const inbox=next.status!=='active'||next.waitForReply||next.resultWaits?.length||next.scopeWait
      ?this.withoutContinuation(state,work.id):state.inbox;
    atomic(this.store(root).resolve('.orchestrator/pipeline.json'),{...state,inbox,works:state.works.map(item=>item===work?next:item)});
    state.inbox=inbox;
    for(const key of Object.keys(work))if(!Object.hasOwn(next,key))delete work[key];
    Object.assign(work,next);
    this.changed(root);
    return work;
  }

  assertApproved(root, id) {
    const work = this.work(root, id);
    if (work.kind !== 'code'||work.workflowMode==='light') return;
    if(this.state(root).decisions.some(d=>d.kind==='plan'&&d.workId===id&&d.status==='open'))throw Error('Нужно утверждение текущего плана');
    if(work.approvedAccess&&this.planAccess&&JSON.stringify(work.approvedAccess)!==JSON.stringify(this.planAccess(root,work,{alreadyApproved:true})))throw Error('Режим или рецепты изменились. Нужна новая проверка плана');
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
      ...(input[require('./portfolio-actions.cjs').field]?{portfolioAction:input[require('./portfolio-actions.cjs').field]}:{}),
      id, kind: input.kind || 'question', status: 'open', questions,...(binding?{binding,technicalScope:input.technicalScope}:{}),
      session: input.session || root, workerId: sessionInfo(input.session || root).workerId,
      workId: input.workId || null, taskId: input.taskId || null,
      context: String(input.context || '').slice(0, 16000),
      token: input.token || null, native: !!input.native, consent: input.consent || null,
      ...(input.kind==='permission'&&input.native&&/^[a-f0-9]{64}$/.test(input.permissionLink)?{permissionLink:input.permissionLink}:{}),
      createdAt: new Date().toISOString(),recovery:!!input.recovery,workIds:input.workIds||[]
    };
    if(input.waitForTaskId){
      if(decision.kind!=='question'||binding||decision.native||decision.recovery||decision.token||!decision.taskId)
        throw Error('Ожидание зависимости доступно только для обычного вопроса по задаче');
      const task=this.store(root).task(decision.taskId);
      if(!task.dependsOn?.includes(input.waitForTaskId)||decision.workId&&decision.workId!==task.workId)
        throw Error('Укажите прямую зависимость этой задачи');
      if(this.store(root).task(input.waitForTaskId).status==='done')throw Error('Зависимость уже выполнена');
      decision.waitForTaskId=input.waitForTaskId;
    }
    if (decision.kind === 'plan') {
      if (!decision.workId) throw Error('Утверждение плана должно относиться к направлению работы');
      decision.specHash = this.specHash(root, this.work(root, decision.workId));
      if(this.planAccess)decision.accessReview=this.planAccess(root,this.work(root,decision.workId));
      if (!decision.specHash) throw Error('Сначала подготовьте spec.md и plan.md');
    }
    if(decision.kind==='plan'){
      const work=this.work(root,decision.workId);
      if(state.decisions.some(d=>d.workId===work.id&&d.kind==='plan'&&d.answerDelivery?.status==='unknown'))throw Error('Сначала сверьте доставку предыдущего решения');
      const pending=state.decisions.filter(d=>d.kind==='plan'&&d.workId===work.id&&d.status==='open');
      const same=pending.find(d=>d.specHash===decision.specHash&&JSON.stringify(d.accessReview)===JSON.stringify(decision.accessReview));
      if(!pending.length&&work.approvedHash===decision.specHash&&JSON.stringify(work.approvedAccess)===JSON.stringify(decision.accessReview)){
        const previous=state.decisions.findLast(d=>d.kind==='plan'&&d.workId===work.id&&d.specHash===decision.specHash&&d.response?.action==='approve'&&d.answerDelivery?.status==='sent'&&JSON.stringify(d.accessReview)===JSON.stringify(decision.accessReview));
        if(previous)return previous;
      }
      for(const d of pending)if(d!==same){
        d.status='expired';
        d.reason='Заменено актуальным запросом плана';
        d.replacedBy=same?.id||id;
      }
      if(same){if(pending.length>1)this.save(root);return same;}
      work.phase='plan';
    }else if(decision.kind==='question'&&!decision.native&&!decision.recovery&&!binding&&!input.id&&!decision.token&&decision.workId){
      const same=state.decisions.find(d=>d.kind==='question'&&d.status==='open'&&!d.native&&!d.recovery&&!d.binding&&!d.token&&
        d.session===decision.session&&d.workId===decision.workId&&d.taskId===decision.taskId&&
        d.waitForTaskId===decision.waitForTaskId&&d.context===decision.context&&JSON.stringify(d.questions)===JSON.stringify(questions));
      if(same)return same;
    }
    state.decisions.push(decision);
    this.save(root);
    return decision;
  }

  expireTaskQuestions(root) {
    let changed=false;
    for(const d of this.state(root).decisions){
      if(d.status==='open'&&d.kind==='question'&&d.recovery&&d.id.startsWith('stalled-')&&!d.native&&!d.token&&!d.binding&&!d.answerDelivery&&!this.answering.has(root+':'+d.id)){
        const w=this.state(root).works.find(w=>w.id===d.workId);
        if(w&&w.status==='active'&&(w.resultWaits?.length||w.scopeWait||w.waitForReply&&w.remediationTaskId)){
          Object.assign(d,{status:'expired',reason:'Зафиксировано конкретное техническое ожидание',expiredAt:new Date().toISOString()});changed=true;
        }
      }
      if(d.status!=='open'||d.kind!=='question'||!d.taskId||d.native||d.recovery||d.token||d.binding||
        d.answerDelivery||this.answering.has(root+':'+d.id))continue;
      let reason;
      try{
        const t=this.store(root).task(d.taskId);
        if(d.workId&&t.workId!==d.workId)continue;
        if(['done','cancelled','superseded'].includes(t.status))reason='Задача завершена, отменена или заменена';
        else if(d.waitForTaskId&&t.dependsOn?.includes(d.waitForTaskId)&&this.store(root).task(d.waitForTaskId).status==='done')
          reason='Зависимость задачи выполнена';
      }catch{continue;} // Missing data does not prove that the question is obsolete.
      if(reason){Object.assign(d,{status:'expired',reason,expiredAt:new Date().toISOString()});changed=true;}
    }
    if(changed)this.save(root);
  }

  async answer(root, id, response) {
    this.expireTaskQuestions(root);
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
    if(decision.kind==='plan'&&!['approve','revise'].includes(response.action))throw Error('Выберите утверждение или доработку плана');
    if (decision.kind === 'plan') {
      const work = this.work(root, decision.workId);
      if(decision.accessReview && this.planAccess && JSON.stringify(this.planAccess(root,work))!==JSON.stringify(decision.accessReview))throw Error('Режим или рецепты изменились. Нужна новая проверка плана');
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
          if(decision.accessReview)work.approvedAccess=decision.accessReview;
          else delete work.approvedAccess;
          work.approvedHash = decision.specHash;
          work.phase = 'tasks';
        }
        if(decision.kind==='plan'&&response.action==='revise'){delete work.approvedHash;delete work.approvedAccess;}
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

  buildFinished(root,job,verify) {
    const state=this.state(root);
    const waiting=state.works.filter(w=>w.waitBuildId===job.id&&(!job.workId||w.id===job.workId));
    if(!waiting.length)return false;
    const ids=waiting.filter(w=>w.status==='active').map(w=>w.id);
    const id='build-result-'+job.id;
    const send=ids.length>0&&!state.processed.includes(id)&&!state.inbox.some(e=>e.id===id)&&
      !require('./event-receipts.cjs').has(this.store(root),id);
    let note='';
    if(send&&job.receiptId&&job.exitCode===0&&job.status==='completed'&&job.workId){
      let receipt;
      try{receipt=verify?.();}catch{} // Obsolete inputs do not invalidate the completion event.
      note=receipt&&receipt.id===job.receiptId&&receipt.jobId===job.id&&receipt.projectId===job.projectId&&
        receipt.exitCode===0&&receipt.version===2&&/^[a-f0-9-]{36}$/.test(receipt.id)
        ?' Квитанция '+receipt.id+' сверена с входами при завершении. Перед приёмкой проверь актуальность.'
        :' Применимость квитанции не подтверждена. Сверь изменения входов до приёмки.';
    }
    const inbox=send?[...state.inbox,{id,kind:'reports',createdAt:new Date().toISOString(),
      text:'Проверка '+job.id+' завершена ('+job.status+'). Сверь результат для '+ids.join(', ')+'.'+note+' Не повторяй тот же запуск.'}]:state.inbox;
    const clear=w=>{
      delete w.waitBuildId;
      if(!w.waitForReply&&!w.scopeWait&&!w.resultWaits?.length)delete w.waitReason;
      w.continuationAttempts=0;
      return w;
    };
    const works=state.works.map(w=>waiting.includes(w)?clear({...w}):w);
    atomic(this.store(root).resolve('.orchestrator/pipeline.json'),{...state,works,inbox});
    waiting.forEach(clear);state.inbox=inbox;this.changed(root);
    return send&&!state.suspended;
  }

  expireRecoveredSupervisorDecisions(root, turnStartedAt) {
    const state=this.state(root);
    if(!Number.isFinite(turnStartedAt)||state.suspended||state.activeDispatch)return;
    const stale=state.decisions.filter(decision=>
      decision.status==='open'&&decision.recovery&&!decision.workId&&!decision.workerId&&
      !decision.native&&decision.answerDelivery?.status!=='unknown'&&
      /^(dispatch-error|turn-error)-/.test(decision.id)&&Date.parse(decision.createdAt)<turnStartedAt);
    if(!stale.length)return;
    for(const decision of stale){
      decision.status='expired';
      decision.reason='Супервизор успешно завершил более поздний ход';
    }
    this.save(root);
  }

  continuationText(works,queued=false) {
    return 'Продолжи конвейер по активным направлениям: ' + works.map(w=>w.id+' '+w.title).join(', ')+
      (this.resolveStalls&&works.some(w=>w.continuationAttempts===(queued?4:3))?'. При отсутствии прогресса не спрашивай «продолжить?». Проверь последнюю ошибку, состояние входов и передачи результата. Назначь одну конкретную техническую задачу либо укажи условие ожидания через work_update. Сохрани ручную паузу, согласования и границы доступа. ':'')+
        '. Выполни следующий этап, передай готовые задачи исполнителям, зарегистрируй необходимое решение через decision_request или зафиксируй завершение через work_update. Другие направления веди параллельно.';
  }

  // Never rewrite a claimed dispatch or infer membership from free-form text.
  withoutContinuation(state, id) {
    return state.inbox.flatMap(event=>{
      if(event.kind!=='continue'||!Array.isArray(event.continuationIds)||!event.continuationIds.includes(id)||
         state.activeDispatch?.eventIds.includes(event.id))return [event];
      const ids=event.continuationIds.filter(key=>key!==id);
      if(!ids.length)return [];
      const remaining=ids.map(key=>state.works.find(w=>w.id===key));
      if(remaining.some(w=>!w))return [event];
      return [{...event,continuationIds:ids,text:this.continuationText(remaining,true)}];
    });
  }

  afterSupervisor(root, jobs, build, releasedIds) {
    this.expireTaskQuestions(root);
    const state = this.state(root);
    if (!releasedIds && !state.suspended && this.acceptedResult) {
      const tasks = new Set(state.works.flatMap(w => w.status === 'active'
        ? (w.resultWaits || []).map(wait => wait.taskId) : []));
      for (const id of tasks) this.acceptTaskResult(root, id);
    }
    if (state.suspended || state.inbox.length || state.decisions.some(decision=>(decision.status==='open'||decision.answerDelivery?.status==='unknown')&&!decision.workId)) return;
    const unfinished = state.works.filter(work => work.status === 'active' && (!releasedIds || releasedIds.has(work.id)));
    const ready = unfinished.filter(work =>
      !state.decisions.some(decision => (decision.status === 'open'||decision.answerDelivery?.status==='unknown') && decision.workId === work.id) &&
      !jobs.some(job => job.workId === work.id && ['queued','starting','running','cancelling'].includes(job.status)));
    if (!ready.length) return;
    const continuing=[];
    for(const work of ready){
      const fingerprint=JSON.stringify([work.phase,work.approvedHash,jobs.filter(j=>j.workId===work.id).map(j=>[j.id,j.status])]);
      if(work.resultWaits?.length||work.scopeWait||work.waitForReply)continue;
      if(build?.id&&(!build.workId||build.workId===work.id)){
        work.waitBuildId=build.id;
        work.waitReason='Ожидание результата проверки '+build.id;
        continue;
      }
      if (!this.validatePendingResults(root, work)) continue;
      if(work.waitBuildId){delete work.waitBuildId;delete work.waitReason;}

      if(work.continuationFingerprint!==fingerprint){delete work.waitReason;delete work.lastStallAnswer;work.continuationFingerprint=fingerprint;work.continuationAttempts=0;}
      // A blocked review and an existing technical ticket give a precise next event.
      // Let the supervisor reconcile it once, then yield until evidence changes.
      const blocked=work.phase==='review'&&work.remediationTaskId&&this.blockedReview?.(root,work);
      if(blocked&&!work.pendingResultTaskId&&!work.pendingResults?.length){
        if(work.reviewHold===blocked&&work.continuationAttempts>0){
          work.waitReason='Ожидается обновление доказательств ревью по задаче '+work.remediationTaskId;
          continue;
        }
        work.reviewHold=blocked;
        work.continuationAttempts=0;
        delete work.waitReason;
      }else if(work.reviewHold){
        delete work.reviewHold;delete work.waitReason;work.continuationAttempts=0;
      }
      if(this.resolveStalls&&!work.pendingResultTaskId&&!work.pendingResults?.length&&work.continuationAttempts>=3){
        if(work.continuationAttempts===3){continuing.push(work);continue;}
        work.waitReason='Без изменений после технической сверки. Ожидается новый результат или изменение плана.';
        continue;
      }
      // Failed writes must not count as delivered continuations.
      if(!work.pendingResultTaskId&&!work.pendingResults?.length&&work.continuationAttempts>=4){
        if(work.lastStallAnswer===fingerprint){
          work.waitReason='Ожидает изменения этапа или заданий после уточнения плана';
          continue;
        }
        this.request(root,{id:'stalled-'+randomUUID(),session:root,kind:'question',recovery:true,workId:work.id,workIds:[work.id],question:'Нет изменения этапа или задач за четыре шага. Как продолжить?',context:work.title,options:[{label:'Продолжить с уточнением плана'},{label:'Приостановить это направление'}]});
        work.status='waiting_user';
      }else continuing.push(work);
    }
    if (!continuing.length) { this.save(root); return; }
    this.enqueue(root, {
      kind: 'continue', continuationIds:continuing.map(w=>w.id),
      text: this.continuationText(continuing)
    }, continuing);
  }

  snapshot(root) {
    this.expireTaskQuestions(root);
    const state = this.state(root),bindingCache=(state.delegations||[]).some(item=>!item.revokedAt)?{tasks:this.store(root).taskSummaries({context:true}),works:new Map()}:null;
    return {
      works: state.works.map(work => {
        const open = state.decisions.some(d => d.workId === work.id && d.status === 'open');
        const wait = work.status === 'active' && work.resultWaits?.[0];
        const view = {...work,executionStatus:work.status,correctionGeneration:work.resultCorrections?.length||0};
        view.attention=open?'decision':wait||work.scopeWait||work.waitForReply&&work.remediationTaskId?'dependency':work.waitForReply?'reply':null;
          if (open || wait) view.status = 'waiting_user';
        if(wait && !open && work.kind==='code'){
          try{
            if(work.resultWaits.every(item=>this.store(root).task(item.taskId).workId===work.id)){
              view.status=work.status;
              view.waitReason='Ожидается итоговая интеграция текущего направления. Ответ пользователя не требуется.';
            }
          }catch{/* Preserve the dependency when its task is unavailable. */}
        }
        if (wait && !view.waitReason && !open)
          view.waitReason = 'Ожидание результата ' + wait.taskId + ' (' + wait.version + ') — ' + wait.condition;
        return view;
      }), decisions: state.decisions.filter(decision => decision.status === 'open'||decision.answerDelivery?.status==='unknown'),
      delegations: (state.delegations||[]).map(item=>{let current=false;try{if(item.revokedAt)return {...item,current};const bindings=require('./decision-bindings.cjs');current=bindings.matches(item,bindings.proposal(this,root,{workId:item.scope.workId,taskId:item.scope.taskId,technicalScope:item.scope.description},bindingCache));}catch{}return {...item,current};}),
      dispatch:state.activeDispatch?{...state.activeDispatch}:null,
      pendingMessages: state.inbox.filter(event => event.kind === 'user').length,
      suspended: state.suspended
    };
  }
}
module.exports = { Pipeline };
