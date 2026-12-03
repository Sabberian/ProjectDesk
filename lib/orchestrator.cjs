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

class Orchestrator {
  constructor({ store, start, interrupt, changed, active, review, blocked, supervise, resources, priority, globalLimit, cancellation }) {
    Object.assign(this, { store, start, interrupt, changed, active, review, blocked, supervise, priority, globalLimit, cancellation });
    this.resources = resources || (() => ({ freeMB: Math.floor(os.freemem() / 1048576), cpu: Math.max(1, os.availableParallelism() - 1) }));
    this.projects = new Map();
    this.pumping = false;
    this.closed = false;
    this.cancelling = new Map();
  }

  state(root) {
    if (this.projects.has(root)) return this.projects.get(root);
    const s = this.store(root);
    const value = json(s.resolve('.orchestrator/state.json'), { version: 1, enabled: false, maxAgents: 3, jobs: [] });
    if (value.version !== 1 || !Array.isArray(value.jobs)) throw Error('Повреждена очередь оркестратора');
    // Restored work always needs an explicit user or orchestrator restart.
    value.enabled = false;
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

  save(root) {
    for(const job of this.projects.get(root).jobs)require('./job-metrics.cjs').observe(job);
    atomic(this.store(root).resolve('.orchestrator/state.json'), this.projects.get(root));
    this.changed(root);
  }

  job(root, workerId) {
    const job = this.state(root).jobs.find(j => j.id === workerId);
    if (!job) throw Error('Агент не найден');
    return job;
  }

  dispatch(root, taskIds, metadata = {}) {
    if (this.closed)throw Error('Приложение закрывается');
    if (!Array.isArray(taskIds) || !taskIds.length || taskIds.length > 100) throw Error('Выберите от 1 до 100 задач');
    const state = this.state(root), store = this.store(root);
    const tasks = [...new Set(taskIds)].map(id => store.task(id));
    if (tasks.some(t => ['done','cancelled','superseded'].includes(t.status))) throw Error('Завершённую задачу сначала нужно открыть заново');
    for (const task of tasks) {
      const existing=state.jobs.find(j => j.taskId === task.id && !['done','failed','cancelled'].includes(j.status));
      if(existing){
        if(existing.cancellation)throw Error('Отмена ещё не подтверждена; сначала проверьте её состояние');
        if(['paused','waiting'].includes(existing.status)){existing.status='queued';existing.reason=null;}
        continue;
      }
      state.jobs.push({ id: randomUUID(), taskId: task.id, title: task.title, workId:task.workId||null, ...metadata, status: 'queued', createdAt: new Date().toISOString(), inbox: [] });
    }
    state.enabled = true;
    this.save(root);
    this.tick();
    return this.snapshot(root);
  }

  running() {
    return [...this.projects].flatMap(([root, state]) => state.jobs.filter(j => ['running', 'starting', 'cancelling'].includes(j.status) || this.active(sessionKey(root, j.id))).map(job => ({ root, job })));
  }

  reason(root, job, reserved = this.running()) {
    const blocked=this.blocked?.(root);if(blocked)return blocked;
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
    if (others.length >= (this.globalLimit?.()||4) || others.filter(r => r.root === root).length >= this.state(root).maxAgents) return 'Все места исполнителей заняты';
    if (others.reduce((n, r) => n + r.job.plan.cpu, 0) + plan.cpu > limits.cpu) return 'Недостаточно свободного бюджета CPU';
    if (others.reduce((n, r) => n + r.job.plan.memoryMB, 0) + plan.memoryMB > Math.max(0, limits.freeMB - 1024)) return 'Недостаточно свободной памяти с резервом 1 ГБ';
    for (const other of others) {
      if (plan.exclusive.some(r => other.job.plan.exclusive.includes(r))) return 'Ресурс занят: ' + plan.exclusive.find(r => other.job.plan.exclusive.includes(r));
      if(root===other.root&&((job.readPaths||plan.readPaths||[]).some(a=>other.job.plan.writePaths.some(b=>pathsOverlap(a,b)))||(other.job.readPaths||other.job.plan.readPaths||[]).some(a=>plan.writePaths.some(b=>pathsOverlap(a,b)))))return 'Проверяемые файлы заняты реализацией или ревью';
      if (root === other.root && plan.writePaths.some(a => other.job.plan.writePaths.some(b => pathsOverlap(a, b)))) return 'Рабочие файлы заняты другим агентом';
    }
    return null;
  }

  snapshot(root) {
    const state = this.state(root);
    return {
      reviewError:state.reviewError||null,enabled: state.enabled, maxAgents: state.maxAgents, globalMaxAgents: this.globalLimit?.()||4, resources: this.resources(),
      jobs: state.jobs.map(job => ({ ...job, reason: job.status === 'queued' ? this.reason(root, job) : job.reason || null }))
    };
  }

  async tick() {
    if (this.closed || this.pumping) return;
    this.pumping = true;
    try {
      for (const [root, state] of [...this.projects].sort(([a,sa],[b,sb])=>((this.priority?.(b)||2)+Math.min(4,(Date.now()-(sb.lastScheduledAt||Date.parse(sb.jobs.find(j=>j.status==='queued')?.createdAt)||Date.now()))/300000))-((this.priority?.(a)||2)+Math.min(4,(Date.now()-(sa.lastScheduledAt||Date.parse(sa.jobs.find(j=>j.status==='queued')?.createdAt)||Date.now()))/300000)))) {
        if(this.supervise&&!this.active(root))await this.supervise(root);
        if(this.review && state.pendingReports?.length && !state.reviewError && !this.active(root)){
          const reports=state.pendingReports.slice();
          try{await this.review(root,reports);state.pendingReports.splice(0,reports.length);this.save(root);}
          catch(error){state.reviewError=error.message;this.save(root);}
        }
        if (!state.enabled&&!state.jobs.some(j=>j.explicitResume&&j.status==='queued')) continue;
        const ordered = state.jobs.filter(j => j.status === 'queued'&&(state.enabled||j.explicitResume)).sort((a, b) => {
          const ranks = { urgent: 0, high: 1, normal: 2, low: 3 };
          return ranks[this.store(root).task(a.taskId).priority] - ranks[this.store(root).task(b.taskId).priority];
        });
        for (const job of ordered) {
          if ((!state.enabled&&!job.explicitResume) || this.closed || this.reason(root, job)) continue;
          const task = this.store(root).task(job.taskId);
          job.plan = executionPlan(job.followUp?{writePaths:[]}:task.execution);
          if(task.status!=='done')this.store(root).saveTask({id:task.id,revision:task.revision,status:'active'},'agent');
          job.status = 'starting';job.updatedAt=new Date().toISOString();job.attempt=(job.attempt||0)+1;job.attemptId=randomUUID(); job.reason = null;state.lastScheduledAt=Date.now();
          this.save(root);
          try {
            const queuedMessages=job.inbox.slice();
            const text = job.assignment&&!queuedMessages.length ? job.assignment : queuedMessages.length ? (job.followUp?'Обсуждение результата завершённой задачи. Ответь по сохранённому контексту. Для новых изменений обратись к оркестратору.\n':'')+queuedMessages.join('\n\n') :
              'Выполни назначенную задачу ' + task.id + ' «' + task.title + '». Прочитай task_read и комментарии. ' +
              'Зависимости уже завершены. Рабочие пути для записи: ' + JSON.stringify(job.plan.writePaths) + '. ' +
              'Эксклюзивные ресурсы: ' + JSON.stringify(job.plan.exclusive) + '. ' +
              'Не выходи за эти рабочие пути и ресурсы. Если нужна другая область, сохрани прогресс и запроси перепланирование у оркестратора. ' +
              'Поставь done только после проверки результата. Если требуется ответ, оставь waiting и задай вопрос.';
            await this.start(sessionKey(root, job.id), text);
            job.inbox.splice(0,queuedMessages.length);
            if (job.status === 'starting') job.status = 'running';
          } catch (error) {
            if(!job.cancellation){job.status = 'failed'; job.reason = error.message;}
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
    job.status = status === 'completed' ? (task.status === 'done' ? 'done' : 'waiting') : 'paused';
    job.reason = reason || (job.status === 'waiting' ? 'Исполнитель завершил ответ. Открой его чат или уточни задачу через оркестратора.' : null);
    const followUp=status==='completed'&&job.inbox.length>0;
    if(followUp)job.status='queued';else job.explicitResume=false;
    if(task.status==='active' && job.status!=='queued'){
      this.store(root).saveTask({id:task.id,revision:task.revision,status:'waiting'},'agent');
    }
    const state=this.state(root);
    state.pendingReports??=[];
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
    if(previous){flush();return {queued:true,reused:true};}flush();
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
    return { queued: true };
  }

  async pause(root, workerId) {
    const state = this.state(root);
    if (!workerId) state.enabled = false;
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

  configure(root, { enabled, maxAgents }) {
    const state = this.state(root);
    if (maxAgents !== undefined) {
      if (!Number.isInteger(maxAgents) || maxAgents < 1 || maxAgents > 4) throw Error('Допустимо от 1 до 4 исполнителей');
      state.maxAgents = maxAgents;
    }
    if (enabled !== undefined) {
      if (typeof enabled !== 'boolean') throw Error('Некорректное состояние очереди');
      state.enabled = enabled;
      if(enabled)state.reviewError=null;
    }
    this.save(root); this.tick();
    return this.snapshot(root);
  }

  forget(root) {
    const state=this.projects.get(root);
    if(state){state.enabled=false;this.save(root);this.projects.delete(root);}
  }

  close() { this.closed = true; }
}
module.exports = { Orchestrator, sessionInfo, sessionKey };
