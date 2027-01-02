const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { atomic, json } = require('./store.cjs');
const { executionPlan, pathsOverlap } = require('./task-plan.cjs');

const separator = '::worker:';
function sessionInfo(key) {
  const index = key.lastIndexOf(separator);
  return index < 0 ? { root: key, workerId: null } : { root: key.slice(0, index), workerId: key.slice(index + separator.length) };
}
function sessionKey(root, workerId) {
  if (!/^[a-f0-9-]{36}$/.test(workerId)) throw Error('Некорректный ID агента');
  return root + separator + workerId;
}

const manualHold = 'Запуск исполнителей приостановлен вручную.';
function bindQueueControl(state) {
  let enabled = false; // Restoring a queue never starts it or invents a hold.
  state.startHold ??= null;
  Object.defineProperties(state, {
    enabled: {
      enumerable: true,
      get() { return enabled; },
      set(value) {
        if (value === false) {
          state.startHold ??= 'Запуск остановлен приложением. Возобновите очередь вручную.';
        }
        enabled = value === true && !state.startHold;
      }
    },
    // Stopping workers or unloading a project is distinct from a start hold.
    disableUntilDispatch: { value() { enabled = false; } }
  });
}

function heavy(plan){return plan.gpuMemoryMB>0||plan.exclusive.some(v=>['asset-pipeline','build','game','game-test'].includes(v));}
class Orchestrator {
  constructor({ auditDeferral, heavyCapacity, preflight, store, start, interrupt, changed, active, review, reviewPending, blocked, weeklyBlock, supervise, resources, priority, globalLimit, cancellation }) {
    Object.assign(this, { auditDeferral, heavyCapacity, preflight, store, start, interrupt, changed, active, review, reviewPending, blocked, weeklyBlock, supervise, priority, globalLimit, cancellation });
    this.resources = resources || (() => ({ freeMB: Math.floor(os.freemem() / 1048576), cpu: Math.max(1, os.availableParallelism() - 1) }));
    this.projects = new Map();
    this.pumping = false;
    this.closed = false;
    this.cancelling = new Map();
  }

  state(root) {
    if (this.projects.has(root)) return this.projects.get(root);
    const s = this.store(root);
    const value = json(s.resolve('.orchestrator/state.json'), { version: 1, enabled: false, maxAgents: 3, autoAgents:true, jobs: [] });
    if (value.version !== 1 || !Array.isArray(value.jobs)) throw Error('Повреждена очередь оркестратора');
    bindQueueControl(value);
    for (const job of value.jobs) {
      job.explicitResume=false;
      if (['running', 'starting'].includes(job.status)) {
        job.status = 'paused';job.explicitResume=false;
        job.reason = 'Приложение перезапущено. Прогресс сохранён, требуется продолжение.';
      }
    }
    this.projects.set(root, value);
    this.save(root);
    return value;
  }

  save(root, { notify = true } = {}) {
    for(const job of this.projects.get(root).jobs)require('./job-metrics.cjs').observe(job);
    const store=this.store(root),current=this.projects.get(root),next=JSON.parse(JSON.stringify(current));
    try{
      store.transaction(()=>{
        require('./workspace-scope-sync.cjs').refreshJobs(store,next.jobs);
        atomic(store.resolve('.orchestrator/state.json'),next);
      });
      for(const saved of next.jobs){
        const job=current.jobs.find(j=>j.id===saved.id);
        if(job?.workspacePath&&!job.reviewId&&!job.followUp){
          for(const key of ['projectId','plan','workspaceWritePaths','workspaceScope','workspaceScopeError']){
            if(Object.hasOwn(saved,key))job[key]=saved[key];else delete job[key];
          }
        }
      }
    }catch(error){
      for(const job of current.jobs)if(job.workspacePath&&!job.reviewId&&!job.followUp)require('./workspace-scope-sync.cjs').revoke(job,error);
      throw error;
    }
    if (notify) this.changed(root);
  }

  job(root, workerId) {
    const job = this.state(root).jobs.find(j => j.id === workerId);
    if (!job) throw Error('Агент не найден');
    return job;
  }

  dispatch(root, taskIds, metadata = {}, compact = false, complexTaskIds=[]) {
    if (this.closed)throw Error('Приложение закрывается');
    if (!Array.isArray(taskIds) || !taskIds.length || taskIds.length > 100) throw Error('Выберите от 1 до 100 задач');
    const state = this.state(root), store = this.store(root);
    if(!Array.isArray(complexTaskIds)||complexTaskIds.length>100||complexTaskIds.some(id=>!taskIds.includes(id)))throw Error('Сложность задаётся только для переданных задач');
    const tasks = [...new Set(taskIds)].map(id => store.task(id));
    if (tasks.some(t => ['done','cancelled','superseded'].includes(t.status))) throw Error('Завершённую задачу сначала нужно открыть заново');
    if(!metadata.reviewId&&!metadata.followUp)this.preflight?.(root,tasks);
    const assigned=[];
    for (const task of tasks) {
      const existing=state.jobs.find(j => j.taskId === task.id && !['done','failed','cancelled'].includes(j.status));
      if(existing){
        assigned.push({job:existing,reused:true});
        if(existing.cancellation)throw Error('Отмена ещё не подтверждена; сначала проверьте её состояние');
        if(['paused','waiting'].includes(existing.status)){existing.status='queued';existing.reason=null;}
        continue;
      }
      state.jobs.push({ ...metadata,...(complexTaskIds.includes(task.id)?{complexity:'complex'}:{}), id: randomUUID(), projectId:store.project().id, taskId: task.id, title: task.title, workId:task.workId||null, status: 'queued', createdAt: new Date().toISOString(), inbox: [] });
      assigned.push({job:state.jobs.at(-1),reused:false});
    }
    if (!state.startHold) state.enabled = true;
    this.save(root);
    this.tick();
    if(compact)return {enabled:state.enabled,jobs:assigned.map(({job,reused})=>({
      taskId:job.taskId,id:job.id,workerId:job.id,workId:job.workId,status:job.status,reused
    }))};
    return this.snapshot(root);
  }

  running() {
    return [...this.projects].flatMap(([root, state]) => state.jobs.filter(j => ['running', 'starting', 'cancelling'].includes(j.status) || this.active(sessionKey(root, j.id))).map(job => ({ root, job })));
  }

  reason(root, job, reserved = this.running()) {
    const hold = this.state(root).startHold;
    if (hold) return hold;
    const blocked=this.weeklyBlock?.(root)||this.blocked?.(root);if(blocked)return blocked;
    const task = this.store(root).task(job.taskId);
    if (['cancelled','superseded'].includes(task.status))return 'Задача отменена или заменена';
    if (task.status === 'done' && !job.followUp) return 'Задача уже завершена';
    const missing = (task.dependsOn || []).map(id => this.store(root).task(id)).filter(t => t.status !== 'done');
    if (missing.length) return 'Зависимости: ' + missing.map(t => t.title).join(', ');
    const limits = this.resources(), plan = executionPlan(job.followUp?{writePaths:[]}:task.execution);
    const others = reserved.filter(r => r.job.id !== job.id);
    if (limits.cpuUsage > 95) return 'CPU занят более чем на 95%';
    if(plan.gpuMemoryMB>0 && !limits.gpu)return 'Нет данных о свободной видеопамяти NVIDIA';
    if(plan.gpuMemoryMB>0 && (limits.gpu.freeMB<plan.gpuMemoryMB+512||limits.gpu.usage>95))return 'Недостаточно свободных ресурсов GPU';
    const state=this.state(root),local=others.filter(r=>r.root===root);
    const shared=plan.exclusive.find(resource=>others.some(r=>r.job.plan.exclusive.includes(resource)));
    if(shared)return 'Ресурс занят: '+shared;
    if(heavy(plan)&&others.some(r=>heavy(r.job.plan))&&(state.autoAgents||state.preparationSlots||others.some(r=>this.projects.get(r.root)?.preparationSlots||this.projects.get(r.root)?.autoAgents)))return 'Занят слот сборки или игрового запуска';
    if(others.length>=(this.globalLimit?.()||4))return 'Все места исполнителей заняты';
    if(state.preparationSlots){
      if(!heavy(plan)&&local.filter(r=>!heavy(r.job.plan)).length>=state.preparationSlots)return 'Заняты места подготовки';
    }else if(!state.autoAgents&&local.length>=state.maxAgents)return 'Все места исполнителей заняты';
    if (others.reduce((n, r) => n + r.job.plan.cpu, 0) + plan.cpu > limits.cpu) return 'Недостаточно свободного бюджета CPU';
    const admission=require('./memory-admission.cjs'), peak=heavy(plan)?admission.peak(plan,state.jobs):plan.memoryMB;
    const used=admission.reserved(others);
    if(limits.workerBudgetMB && peak+used>limits.workerBudgetMB){
      if(peak>limits.workerBudgetMB)return 'Задаче нужно '+peak+' МиБ. Увеличьте бюджет исполнителей в разделе «Служба и проекты» до '+peak+' МиБ или больше.';
      return 'Ждём освобождения памяти исполнителей. Нужно '+peak+' МиБ, свободно '+Math.max(0,limits.workerBudgetMB-used)+' из '+limits.workerBudgetMB+' МиБ.';
    }
    const requiredMB=admission.requirement(limits.floorMB,peak,used);
    if(!Number.isFinite(limits.freeMB)||limits.freeMB<requiredMB)return 'Недостаточно свободной памяти. Доступно '+limits.freeMB+' МиБ, требуется '+requiredMB+' МиБ с учётом резерва 1 ГиБ. Выбранный порог '+(limits.floorMB??500)+' МиБ';
    if(heavy(plan)&&this.heavyCapacity){
      const reason=require('./memory-admission.cjs').forecast(this.heavyCapacity(),requiredMB,peak);
      if(reason)return reason;
    }
    for (const other of others) {
      if(root===other.root&&([...(job.readPaths||[]),...(plan.readPaths||[])].some(a=>other.job.plan.writePaths.some(b=>pathsOverlap(a,b)))||[...(other.job.readPaths||[]),...(other.job.plan.readPaths||[])].some(a=>plan.writePaths.some(b=>pathsOverlap(a,b)))))return 'Проверяемые файлы заняты реализацией или ревью';
      if (root === other.root && plan.writePaths.some(a => other.job.plan.writePaths.some(b => pathsOverlap(a, b)))) return 'Рабочие файлы заняты другим агентом';
    }
    return null;
  }

  ordered(root,state){
    const ordered = state.jobs.filter(j => j.status === 'queued'&&(state.enabled||j.explicitResume));
    const source=this.store(root);
    if(ordered.length<2)return ordered;
    const summaries=source.taskSummaries?.({context:true})||[];
    const weights=require('./queue-insights.cjs').pathWeights(summaries);
    const priority=new Map(summaries.map(t=>[t.id,t.priority]));
    const rank=id=>({urgent:0,high:1,normal:2,low:3})[priority.get(id)??source.task(id).priority];
    // Only change ties within the approved queue. Mandatory reviews and explicit resumes keep their place.
    const defer=state.autoAgents&&state.enabled&&!state.startHold&&this.auditDeferral?.(root);
    const delayed=j=>Number(!!defer&&defer===j.taskId&&!j.reviewId&&!j.explicitResume&&!j.followUp);
    ordered.sort((a, b) => {
      return rank(a.taskId)-rank(b.taskId) || delayed(a)-delayed(b) || (weights.get(b.taskId)||0)-(weights.get(a.taskId)||0);
    });
    return ordered;
  }

  nextBatch(root){
    const held=this.running(),selected=[],state=this.state(root);
    if((!state.autoAgents&&!state.preparationSlots)||state.startHold||!state.enabled)return selected;
    for(const job of this.ordered(root,state)){
      if(this.reason(root,job,held))continue;
      const task=this.store(root).task(job.taskId),plan=executionPlan(job.followUp?{writePaths:[]}:task.execution);
      held.push({root,job:{...job,plan,reservedPeakMB:heavy(plan)?require('./memory-admission.cjs').peak(plan,state.jobs):plan.memoryMB}});
      selected.push({taskId:job.taskId,lane:heavy(plan)?'exclusive':'preparation'});
      if(selected.length>=(this.globalLimit?.()||4))break;
    }
    return selected;
  }

  snapshot(root) {
    const state = this.state(root);
    return {
      autoAgents:!!state.autoAgents,preparationSlots:state.preparationSlots||0,nextBatch:this.nextBatch(root),startHold: state.startHold,
      reviewError:state.reviewError||null,enabled: state.enabled, maxAgents: state.maxAgents, globalMaxAgents: this.globalLimit?.()||4, resources: this.resources(),
      jobs: state.jobs.map(job => ({ ...job, reason: job.status === 'queued' ? this.reason(root, job) : job.reason || null }))
    };
  }

  async tick() {
    if (this.closed || this.pumping) return;
    this.pumping = true;
    try {
      for (const [root, state] of [...this.projects].sort(([a,sa],[b,sb])=>((this.priority?.(b)||2)+Math.min(4,(Date.now()-(sb.lastScheduledAt||Date.parse(sb.jobs.find(j=>j.status==='queued')?.createdAt)||Date.now()))/300000))-((this.priority?.(a)||2)+Math.min(4,(Date.now()-(sa.lastScheduledAt||Date.parse(sa.jobs.find(j=>j.status==='queued')?.createdAt)||Date.now()))/300000)))) {
        for(const j of state.jobs)if(j.status==='running'&&Number.isFinite(j.freeAtStartMB))j.pressureMB=Math.max(j.pressureMB||0,j.freeAtStartMB-this.resources().freeMB);
        if(this.weeklyBlock?.(root))continue;
        if(this.review && state.pendingReports?.length && !state.reviewError && !this.active(root)){
          const reports=state.pendingReports.slice();
          try{await this.review(root,reports);state.pendingReports.splice(0,reports.length);this.save(root);}
          catch(error){state.reviewError=error.message;this.save(root);}
        }else if(this.supervise&&!this.active(root))await this.supervise(root);
        if (state.startHold) continue;
        if (!state.enabled&&!state.jobs.some(j=>j.explicitResume&&j.status==='queued')) continue;
        const ordered=this.ordered(root,state);
        for (const job of ordered) {
          if (job.status !== 'queued' || state.startHold) continue;
          if ((!state.enabled&&!job.explicitResume) || this.closed || this.reason(root, job)) continue;
          const task = this.store(root).task(job.taskId);
          job.plan = executionPlan(job.followUp?{writePaths:[]}:task.execution);
          job.status = 'starting';
          job.reason = null;
          this.save(root);
          try {
            const queuedMessages=job.inbox.slice();
            // Early supervisor notes supplement a review. They must not replace its pinned assignment.
            const initialReview=job.reviewId&&job.assignment&&!job.attempt&&!job.followUp;
            const text = initialReview&&queuedMessages.length ? [job.assignment,...queuedMessages].join('\n\n') :
              job.assignment&&!queuedMessages.length ? job.assignment : queuedMessages.length ? (job.followUp?'Обсуждение результата завершённой задачи. Запись в файлы закрыта, даже если task_read показывает прежние writePaths. Ответь по сохранённому контексту. Для правок нужно новое назначение. Не запрашивай у пользователя доступ.\n':'')+queuedMessages.join('\n\n') :
              'Выполни назначенную задачу ' + task.id + ' «' + task.title + '». Прочитай task_read и комментарии. ' +
              'Зависимости уже завершены. Рабочие пути для записи: ' + JSON.stringify(job.plan.writePaths) + '. ' +
              'Эксклюзивные ресурсы: ' + JSON.stringify(job.plan.exclusive) + '. ' +
              'Не выходи за эти рабочие пути и ресурсы. Если нужна другая область, сохрани прогресс и запроси перепланирование у оркестратора. ' +
              'Поставь done только после проверки результата. Если требуется ответ, оставь waiting и задай вопрос.';
            // save() notifies listeners synchronously. A hold may arrive during admission.
            if (job.status !== 'starting') continue;
            if (this.weeklyBlock?.(root) || state.startHold || this.closed || (!state.enabled && !job.explicitResume)) {
              job.status = 'queued';
              this.save(root);
              continue;
            }
            // Commit only admitted attempts. Persist before spawning without
            // reopening the synchronous notification window.
            if (task.status !== 'done') {
              this.store(root).saveTask({ id: task.id, revision: task.revision, status: 'active' }, 'agent');
            }
            job.updatedAt = new Date().toISOString();
            job.attempt = (job.attempt || 0) + 1;
            job.attemptId = randomUUID();
            job.reservedPeakMB=heavy(job.plan)?require('./memory-admission.cjs').peak(job.plan,state.jobs):job.plan.memoryMB;
            job.admittedAt=Date.now();delete job.elapsedMs;
            delete job.freeAtStartMB;delete job.pressureClass;delete job.pressureMB;
            if(heavy(job.plan)){job.freeAtStartMB=this.resources().freeMB;job.pressureClass=require('./memory-admission.cjs').category(job.plan);}
            state.lastScheduledAt = Date.now();
            this.save(root, { notify: false });
            await this.start(sessionKey(root, job.id), text);
            job.inbox.splice(0,queuedMessages.length);
            if (job.status === 'starting') job.status = 'running';
          } catch (error) {
            if(!job.cancellation){job.status = 'failed'; job.reason = error.message;}
            if(error.code==='PD_REFRESH_STAGED_INPUT'&&!job.cancellation&&!job.replaces&&!job.reviewId&&!job.replacedBy&&
               !state.startHold&&state.enabled&&!this.closed&&!this.active(sessionKey(root,job.id))&&
               !state.jobs.some(j=>j!==job&&j.taskId===job.taskId&&!['done','cancelled','failed'].includes(j.status))){
              const replacement={id:randomUUID(),complexity:job.complexity,projectId:job.projectId,taskId:job.taskId,workId:job.workId,title:job.title,
               status:'queued',createdAt:new Date().toISOString(),inbox:job.inbox.slice(),replaces:job.id};
              job.replacedBy=replacement.id;job.inbox=[];state.jobs.push(replacement);
            }
            const latest=this.store(root).task(job.taskId);
            if(latest.status==='active')this.store(root).saveTask({id:latest.id,revision:latest.revision,status:'waiting'},'agent');
          }
          this.save(root);
        }
      }
    } finally { this.pumping = false; }
  }

  completed(key, status, reason) {
    const { root, workerId } = sessionInfo(key);
    if (!workerId) return;
    const job = this.job(root, workerId);
    const task = this.store(root).task(job.taskId);
    if(!['running','starting'].includes(job.status))return;
    if(job.admittedAt)job.elapsedMs=Math.max(0,Date.now()-job.admittedAt);
    job.status = status === 'completed' ? (task.status === 'done' ? 'done' : 'waiting') : 'paused';
    job.reason = reason || (job.status === 'waiting' ? 'Исполнитель завершил ответ. Открой его чат или уточни задачу через оркестратора.' : null);
    const followUp=status==='completed'&&job.inbox.length>0;
    if(followUp)job.status='queued';else job.explicitResume=false;
    if(task.status==='active' && job.status!=='queued'){
      this.store(root).saveTask({id:task.id,revision:task.revision,status:'waiting'},'agent');
    }
    const state=this.state(root);
    state.pendingReports??=[];
    // A structured verdict in the same unsent batch already describes the
    // finished review. Preserve interruptions, follow-ups and late completions.
    if(!(job.status==='done'&&job.reviewId&&!job.followUp&&!job.reason&&this.reviewPending?.(root,job.reviewId)))
      state.pendingReports.push({reportId:randomUUID(),workerId,title:job.title,status:job.status,reason:job.reason});
    job.followUp=!!(followUp&&task.status==='done');
    job.updatedAt = new Date().toISOString();
    this.save(root);
    this.changed(root, job);
    setImmediate(() => this.tick().catch(e => this.changed(root, { error: e.message })));
  }

  reply(root, workerId, text, messageId=null) {
    if (typeof text !== 'string' || !text.trim() || text.length > 100000) throw Error('Введите сообщение до 100000 символов');
    const job = this.job(root, workerId);
    const receipts=require('./event-receipts.cjs'),s=this.store(root);
    if(messageId!==null&&(typeof messageId!=='string'||!messageId||messageId.length>1000))throw Error('Некорректный ID сообщения');
    const receiptId=messageId?'worker-message-'+workerId+'-'+messageId:null,messageHash=require('node:crypto').createHash('sha256').update(text.trim()).digest('hex');
    const previous=receiptId&&(receipts.read(s,receiptId)||(job.pendingReplyReceipts||[]).find(item=>item.id===receiptId));
    if(previous&&previous.messageHash!==messageHash)throw Error('ID сообщения уже связан с другим текстом');
    const flush=()=>{for(const pending of job.pendingReplyReceipts||[])receipts.record(s,pending.id,{messageHash:pending.messageHash});if(job.pendingReplyReceipts){delete job.pendingReplyReceipts;this.save(root);}};
    const discussion=job.followUp||job.status==='done'?{discussionOnly:true}:{};
    if(previous){flush();return {queued:true,reused:true,...discussion};}flush();
    if(job.status==='cancelled'||job.cancellation)throw Error('Агент отменён или ожидает подтверждения отмены');
    if(job.status==='done')job.followUp=true;
    if (this.active(sessionKey(root, workerId))) {
      job.inbox.push(text.trim());
    } else {
      job.inbox.push(text.trim());
      job.status = 'queued'; job.reason = null;
      job.explicitResume=true;
    }
    if(receiptId)job.pendingReplyReceipts=[{id:receiptId,messageHash}];
    this.save(root);
    flush();
    this.tick();
    return { queued: true, ...discussion };
  }

  async pause(root, workerId) {
    const state = this.state(root);
    if (!workerId) state.disableUntilDispatch();
    const jobs = workerId ? [this.job(root, workerId)] : state.jobs;
    for (const job of jobs) {
      if (['done', 'cancelled', 'failed'].includes(job.status)||job.cancellation) continue;
      if (this.active(sessionKey(root, job.id))) await this.interrupt(sessionKey(root, job.id));
      const task=this.store(root).task(job.taskId);
      if(task.status==='active')this.store(root).saveTask({id:task.id,revision:task.revision,status:'waiting'},'agent');
      job.explicitResume=false;job.status = 'paused'; job.reason = 'Остановлен пользователем. Можно продолжить в чате исполнителя.';
    }
    this.save(root);
  }

  cancel(root, workerId, {requestId, reason} = {}) {
    if(typeof requestId!=='string'||!/^[a-f0-9-]{36}$/.test(requestId)||typeof reason!=='string'||!reason.trim()||reason.length>2000)throw Error('Для отмены нужны ID запроса и причина до 2000 символов');
    const job=this.job(root,workerId),state=this.state(root),key=root+':'+workerId;
    if(state.jobs.some(other=>other.id!==workerId&&other.cancellation?.requestId===requestId))throw Error('ID отмены уже связан с другим исполнителем');
    if(job.cancellation&&(job.cancellation.requestId!==requestId||job.cancellation.reason!==reason.trim()))throw Error('Используйте исходный запрос отмены для сверки результата');
    if(job.status==='cancelled')return Promise.resolve(job.cancellation);
    if(this.cancelling.has(key))return this.cancelling.get(key);
    if(!this.cancellation)throw Error('Проверка завершения исполнителя недоступна');
    const operation=(async()=>{
      if(!job.cancellation){
        job.plan??=executionPlan(this.store(root).task(job.taskId).execution);
        job.cancellation={requestId,reason:reason.trim(),requestedAt:new Date().toISOString(),owned:null,status:'pending',scope:'captured-worker-and-build-process-tree'};
        job.status='cancelling';job.explicitResume=false;job.reason='Ожидается подтверждение завершения процессов';this.save(root);
      }
      const record=job.cancellation;
      try{
        if(!record.owned){record.owned=await this.cancellation.capture(sessionKey(root,workerId));this.save(root);}
        if(!record.stopIssuedAt){
          record.stopIssuedAt=new Date().toISOString();this.save(root);
          await this.cancellation.stop(sessionKey(root,workerId),record.owned);
        }
        const proof=await this.cancellation.verify(sessionKey(root,workerId),record.owned);
        record.checkedAt=new Date().toISOString();record.proof=proof;
        if(proof?.terminal!==true){job.reason='Завершение процессов не подтверждено. Требуется сверка отмены';this.save(root);return record;}
        record.status='confirmed';record.confirmedAt=record.checkedAt;
        job.status='cancelled';job.reason=record.reason;job.updatedAt=record.checkedAt;
        // Retain task history and queued messages; only this job is cancelled.
        this.save(root);return record;
      }catch(error){record.error=error.message;job.reason='Отмена требует сверки: '+error.message;this.save(root);return record;}
    })().finally(()=>this.cancelling.delete(key));
    this.cancelling.set(key,operation);return operation;
  }

  holdForQuota(root, reason) {
    // Maintenance can mask quota in blocked(). Persist the event itself.
    const state = this.state(root);
    if (state.startHold !== manualHold) state.startHold = reason;
    state.enabled = false;
    this.save(root);
  }

  configure(root, { enabled, maxAgents, preparationSlots, autoAgents }) {
    if(autoAgents!==undefined&&(typeof autoAgents!=='boolean'||autoAgents&&(maxAgents!==undefined||preparationSlots)))throw Error('Выберите автоматический режим или фиксированный лимит');
    if(preparationSlots!==undefined&&(!Number.isInteger(preparationSlots)||preparationSlots<0||preparationSlots>3))throw Error('Для подготовки выберите от 1 до 3 мест или общий режим');
    const state = this.state(root);
    if (maxAgents !== undefined) {
      if (!Number.isInteger(maxAgents) || maxAgents < 1 || maxAgents > 4) throw Error('Допустимо от 1 до 4 исполнителей');
      state.maxAgents = maxAgents;
    }
    if(preparationSlots!==undefined)state.preparationSlots=preparationSlots;
    if(maxAgents!==undefined||preparationSlots)state.autoAgents=false;
    if(autoAgents!==undefined)state.autoAgents=autoAgents;
    if(state.autoAgents)state.preparationSlots=0;
    if (enabled !== undefined) {
      if (typeof enabled !== 'boolean') throw Error('Некорректное состояние очереди');
      state.startHold = enabled ? null : manualHold;
      state.enabled = enabled;
      if(enabled)state.reviewError=null;
    }
    this.save(root); this.tick();
    return this.snapshot(root);
  }

  forget(root) {
    const state=this.projects.get(root);
    if(state){state.disableUntilDispatch();this.save(root);this.projects.delete(root);}
  }

  close() { this.closed = true; }
}
module.exports = { Orchestrator, sessionInfo, sessionKey };
