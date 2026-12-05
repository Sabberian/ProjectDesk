const fs=require('node:fs'),path=require('node:path');
const {randomUUID,createHash}=require('node:crypto');
const {digest}=require('./backups.cjs');
const {atomic,json}=require('./store.cjs');
const {executionPlan,pathsOverlap}=require('./task-plan.cjs');
const stable=value=>Array.isArray(value)?value.map(stable):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,stable(value[key])])):value;
const roles={
 code:{label:'Ревью кода',instructions:'Ищи ошибки логики, безопасность, обработку ошибок и проблемы сопровождения. Читай реальный код и diff; подкрепляй замечания путями, строками и воспроизведением.'},
 integration:{label:'Интеграционное тестирование',instructions:'Проверь полный сценарий на реальных компонентах, сохранение данных, ошибки и перезапуск. Действительно запусти проверки. Сохрани вывод и команды в своём evidence-каталоге. Не объявляй pass по одному чтению кода. Если запуск недоступен, укажи blocked.'},
 ux:{label:'UX/UI-ревью',instructions:'Проверь живой интерфейс: основной сценарий, состояния загрузки/ошибки/пустых данных, иерархию, читаемость, клавиатуру и размеры окна. Сохрани скриншот или HTML-снимок как evidence. Важные визуальные решения принимает пользователь.'},
 requirements:{label:'Проверка требований',instructions:'Сопоставь результат с каждым критерием спецификации, утверждённым планом и задачами. Для каждого критерия укажи проверяемое доказательство. Ищи пропуски и лишние изменения. Не принимай обещания исполнителя за выполненные требования.'},
 domain:{label:'Профильное ревью',instructions:'Проведи проверку по указанной специализации проекта: например Unity/игровые механики/производительность/3D-ассеты. Не выдавай отсутствие инструментов за успех. Unity/Blender/ML-проверки строго последовательно через общий serial_gate, никогда не запускай новый job при таймауте старого.'}
};
const ignored=new Set(['node_modules','.git','.history','.orchestrator','.reviews','.builds','chats','checkpoints','.requests']);
function text(value,label,max=12000){if(typeof value!=='string'||!value.trim()||value.length>max)throw Error('Укажите '+label);return value.trim();}
class Reviews{
 constructor(options){Object.assign(this,options);this.projects=new Map();}
 state(root){if(!this.projects.has(root)){const s=json(this.store(root).resolve('.orchestrator/reviews.json'),{version:1,plans:[],runs:[],findings:[],acceptances:[]});if(s.version!==1||!['plans','runs','findings','acceptances'].every(k=>Array.isArray(s[k])))throw Error('Повреждено состояние ревью');this.projects.set(root,s);}return this.projects.get(root);}
 save(root){atomic(this.store(root).resolve('.orchestrator/reviews.json'),this.state(root));this.changed(root);}
 plan(root,workId){const p=this.state(root).plans.find(p=>p.workId===workId);if(!p)throw Error('Сначала составьте review_plan для направления');return p;}
 run(root,id){const r=this.state(root).runs.find(r=>r.id===id);if(!r)throw Error('Ревью не найдено');return r;}
 admit(root,workerId,relay){
  const job=this.jobs(root).find(j=>j.id===workerId),run=this.run(root,job?.reviewId),plan=this.plan(root,run.workId),host=this.store(root),source=this.store(root,run.workId),N=require('./native-admission.cjs'),collector=new N.NativeAdmission(host,'review');
  try{
   const storage=require('./disk-space.cjs').assertAllocations([{path:host.resolve(run.evidenceDir),bytes:68*1024**2,label:'review evidence and manifests (estimate)'}],{purpose:'доказательств ревью'});
   if(this.fingerprint(root,plan)!==run.baseline)throw Error('Область или критерии ревью изменились до запуска');
   const actual=N.scopedManifest(source,this.scope(root,plan),{exclude:ignored}),expected=run.nativeManifest?json(host.resolve(run.nativeManifest)).files:actual;
   // Legacy queued runs are bound by their existing full-byte fingerprint above.
   const record=collector.admit({jobId:workerId,operation:{role:run.role,baseline:run.baseline,criteria:plan.criteria},expected,actual,relay,timeoutMs:30*60*1000,adaptiveBudget:true,guards:{scope:'current review fingerprint',approval:'existing task approval required',resources:'existing scheduler required',storage,storageBudget:{bytes:68*1024**2,basis:'64MiB evidence plus 4MiB manifest estimate, not quota',stage:'existing read-only worktree; no new copy',temp:'no declared temporary output',backup:'not applicable to read-only review'},legacyManifest:!run.nativeManifest}});
   run.admission={id:record.id,status:record.status,budget:record.budget};this.save(root);return {collector,record};
  }catch(error){run.admission={id:error.admission?.id||null,status:'blocked',reason:error.message};this.save(root);throw error;}
 }
 paths(root,input){if(!Array.isArray(input)||!input.length||input.length>40)throw Error('Укажите от 1 до 40 путей проверяемого результата');const s=this.store(root);return [...new Set(input.map(p=>{text(p,'путь',1000);s.resolve(p);if(p==='.'||p.includes('\\')||path.posix.normalize(p)!==p||p.split('/').some(part=>ignored.has(part)))throw Error('Укажите конкретные файлы или папки результата, без служебных каталогов');return p;}))].sort();}
 scope(root,plan){
  if(!plan.scopeManifest)return plan.paths;
  const manifest=require('./review-scope-manifest.cjs').describe(this.store(root,plan.workId),plan.scopeManifest,plan.workId);
  return manifest.legacy?[...new Set([...plan.paths,...manifest.paths])].sort():manifest.paths.sort();
 }
 fingerprint(root,plan){const s=this.store(root,plan.workId),hash=createHash('sha256'),buffer=Buffer.alloc(1024*1024);let files=0,bytes=0;hash.update(JSON.stringify({workId:plan.workId,criteria:plan.criteria,expertise:plan.expertise,specHash:this.specHash?.(root,this.work(root,plan.workId))}));
  const visit=plan.scopeManifest?require('./native-admission.cjs').scopeVisitor():null;
  const walk=relative=>{const file=s.resolve(relative);if(visit&&!visit(relative,file))return;if(!fs.existsSync(file)){hash.update(relative+'\0MISSING');return;}const stat=fs.lstatSync(file);if(stat.isSymbolicLink())throw Error('Ссылки не поддерживаются в области ревью');if(stat.isDirectory()){for(const entry of fs.readdirSync(file).sort())if(!ignored.has(entry))walk(relative+'/'+entry);return;}if(!stat.isFile())throw Error('Неподдерживаемый файл');if(++files>5000||(bytes+=stat.size)>256*1024*1024)throw Error('Область ревью слишком велика. Укажите более точные пути');hash.update(relative+'\0');const fd=fs.openSync(file,'r');try{let n;while((n=fs.readSync(fd,buffer,0,buffer.length,null)))hash.update(buffer.subarray(0,n));}finally{fs.closeSync(fd);}};
  if(plan.scopeManifest)hash.update(plan.scopeManifest.sha256);for(const p of this.scope(root,plan))walk(p);if(!files)throw Error('В области ревью нет файлов результата');return hash.digest('hex');
 }
 configure(root,args){const work=this.work(root,args.workId),state=this.state(root);if(['done','superseded'].includes(work.status))throw Error('Направление уже завершено');
  if(state.runs.some(r=>r.workId===work.id&&this.jobActive(root,r)))throw Error('Дождитесь текущих ревьюеров');
  const previous=state.plans.find(p=>p.workId===work.id);
  const manifest=args.scopeManifest&&require('./review-scope-manifest.cjs').describe(this.store(root,work.id),args.scopeManifest,work.id);
  if(manifest&&!manifest.legacy&&args.paths!==undefined)throw Error('Передайте либо paths, либо полный scopeManifest');
  const base=previous?.basePaths||previous?.paths;
  const paths=manifest&&!manifest.legacy?(base||[]):this.paths(root,args.paths??(manifest&&base)),criteria=text(args.criteria,'критерии приёмки'),expertise=String(args.expertise||'').slice(0,3000);
  const description=work.title+' '+work.goal+' '+paths.join(' ');const chosen=args.roles??['requirements',...(work.kind==='code'?['code','integration']:[]),...(/ui|ux|интерфейс|экран|\.css|\.html/i.test(description)?['ux']:[]),...(/unity|blender|3d|ассет|игр|game/i.test(description)?['domain']:[])];
  if(!Array.isArray(chosen)||chosen.some(r=>!roles[r]))throw Error('Неизвестная роль ревьюера');const selected=new Set([...chosen,'requirements',...(work.kind==='code'?['code']:[])]);
  if(selected.has('domain')&&!expertise)throw Error('Для профильного ревью укажите expertise');
  const choices=Object.keys(roles).map(role=>{const enabled=selected.has(role),reason=String(args.reasons?.[role]||'');if(!enabled&&!reason.trim())throw Error('Объясните, почему роль '+roles[role].label+' не требуется');return {role,selected:enabled,reason:enabled?reason||'Проверка необходима по типу результата':reason};});
  const plan={workId:work.id,title:work.title,paths,criteria,expertise,roles:choices,visualApprovalRequired:work.kind==='visual'||args.visualApprovalRequired===true,assetPipeline:args.assetPipeline===true||/unity|blender|3d|ассет/i.test(expertise),updatedAt:new Date().toISOString()};
  if(args.scopeManifest){
   plan.scopeManifest={path:args.scopeManifest.path,sha256:args.scopeManifest.sha256};
   plan.basePaths=paths;
   plan.paths=manifest.legacy?[...new Set([...paths,...manifest.paths])].sort():manifest.paths.sort();
  }
  if(previous&&state.runs.some(r=>r.workId===work.id)){
   if(previous.scopeManifest&&!plan.scopeManifest)throw Error('Нельзя удалить закреплённый манифест начатого ревью');
   if(previous.scopeManifest){
    const original=new Set(previous.basePaths);
    if(paths.some(p=>!original.has(p)))throw Error('Дополняйте точные пути чтения манифестом, сохраняя исходную область исправлений');
   }
   const expanded=new Set(plan.paths);
   const previousFiles=manifest&&!manifest.legacy?require('./native-admission.cjs').scopedManifest(this.store(root,work.id),previous.paths,{exclude:ignored}).map(f=>f.path):previous.paths;
   if(previousFiles.some(old=>!expanded.has(old))||previous.roles.some(r=>r.selected&&!selected.has(r.role))||previous.visualApprovalRequired&&!plan.visualApprovalRequired)throw Error('Нельзя сужать область, отключать назначенные роли или визуальную приёмку после начала ревью');
  }
  this.fingerprint(root,plan);const old=state.plans.findIndex(p=>p.workId===work.id);if(old<0)state.plans.push(plan);else state.plans[old]=plan;this.save(root);return plan;
 }
 jobActive(root,run){const job=this.jobs(root).find(j=>j.id===run.workerId);return !!job&&['queued','running','starting','cancelling'].includes(job.status);}
 latest(root,workId,role){return this.state(root).runs.filter(r=>r.workId===workId&&r.role===role).at(-1);}
 budget(root,workId){const state=this.state(root),round=Math.max(0,...state.runs.filter(r=>r.workId===workId).map(r=>r.round));if(!round||round%3)return true;const base='review-budget-'+workId+'-'+round,decision=this.decisions(root).filter(d=>d.id===base||d.id.startsWith(base+'-')).at(-1);if(decision?.status==='answered'&&decision.response?.answers?.answer==='Продолжить исправления')return true;if(decision?.status==='open'||decision?.status==='answered'&&this.work(root,workId).status==='paused')return false;this.request(root,{id:decision?base+'-'+randomUUID():base,kind:'review-budget',workId,question:'Ревью прошло '+round+' раунда. Продолжить исправления?',context:'Есть незакрытые замечания или требуется новая проверка. Текущие отчёты и прогресс сохранены.',options:[{label:'Продолжить исправления'},{label:'Оставить на паузе'}]});return false;}

 evidenceIndex(root,workId){return new (require('./release-evidence.cjs').EvidenceIndex)(this.store(root,workId),this.executionStore?.(root,workId)||this.store(root,workId));}
 executionCurrent(root,run){try{for(const e of run.evidence||[])if(e.kind==='execution'&&e.receiptId){if(!this.verifyExecution?.(root,run,e))return false;if(e.bundleHash){if(!this.executionEvidence)return false;const E=require('./release-evidence.cjs'),current=this.executionEvidence(root,run,e);if(!this.evidenceIndex(root,run.workId).reuse(e.bundleHash,current,()=>true).reusable)return false;}}return true;}catch{return false;}}
 launch(root,workId){this.reconcile(root);const p=this.plan(root,workId),work=this.work(root,workId),state=this.state(root);if(work.kind==='code')this.assertApproved(root,workId);
  const implementations=this.store(root).list('tasks').filter(t=>t.workId===workId&&!t.type.startsWith('review:'));if(implementations.some(t=>t.status!=='done'))throw Error('Сначала завершите реализацию и исправления');
  const baseline=this.fingerprint(root,p),selected=p.roles.filter(r=>r.selected),needed=selected.filter(r=>{const latest=this.latest(root,workId,r.role);return !latest||latest.status!=='submitted'||latest.verdict!=='pass'||latest.baseline!==baseline||!this.executionCurrent(root,latest);});
  if(!needed.length)return this.snapshot(root);if(state.runs.some(r=>r.workId===workId&&this.jobActive(root,r)))throw Error('Дождитесь завершения активных проверок');if(!this.budget(root,workId))return {waitingUser:true};
  for(const old of state.runs.filter(r=>r.workId===workId&&r.status==='queued'&&!this.jobActive(root,r))){old.status='superseded';const job=this.jobs(root).find(j=>j.id===old.workerId);if(job)job.status='cancelled';const task=this.store(root).task(old.taskId);if(task.status!=='done')this.store(root).saveTask({id:task.id,revision:task.revision,status:'superseded'},'agent');this.saveJobs?.(root);}
  const round=Math.max(0,...state.runs.filter(r=>r.workId===workId).map(r=>r.round))+1;
  for(const choice of needed){const id=randomUUID(),evidenceDir='files/.reviews/evidence/'+id,previousFindings=state.findings.filter(f=>f.workId===workId&&f.role===choice.role&&f.status==='open');
   const run={id,workId,role:choice.role,round,baseline,status:'queued',evidenceDir,previousFindingIds:previousFindings.map(f=>f.id),createdAt:new Date().toISOString()};
   run.nativeManifest='.reviews/source-manifests/'+id+'.json';atomic(this.store(root).resolve(run.nativeManifest),{schema:1,baseline,files:require('./native-admission.cjs').scopedManifest(this.store(root,workId),this.scope(root,p),{exclude:ignored})});
   const task=this.store(root).saveTask({title:roles[choice.role].label+' · '+work.title+' · раунд '+round,workId,type:'review:'+choice.role,description:p.criteria,execution:{writePaths:[evidenceDir],memoryMB:512,cpu:1,exclusive:p.assetPipeline&&['integration','domain'].includes(choice.role)?['asset-pipeline']:[]}},'agent');run.taskId=task.id;state.runs.push(run);this.save(root);
   const assignment='Ты независимый ревьюер Project Desk. Роль: '+choice.role+'. reviewId: '+id+'. Твоя задача: '+task.id+'. Не изменяй реализацию и не исправляй найденное сам.\n'+roles[choice.role].instructions+'\nПрочитай review_state и task_read, ТЗ и план своего workId. Область: '+JSON.stringify(p.basePaths||p.paths)+(p.scopeManifest?' + все точные пути в '+p.scopeManifest.path+' SHA256 '+p.scopeManifest.sha256:'')+'. Критерии: '+p.criteria+'. Специализация: '+p.expertise+'.\nПредыдущие замечания, которые необходимо перепроверить: '+JSON.stringify(previousFindings)+'.\nДоказательства записывай только в '+evidenceDir+' через artifact_write. Итог ОБЯЗАТЕЛЬНО отправь через review_submit с verdict=pass/changes/blocked, checks, findings, evidence и resolutions по каждому previousFindingId. Для integration pass нужен существующий execution-артефакт с exitCode=0; для ux — screenshot или html-артефакт. Если инструмент недоступен, verdict=blocked. После отчёта сохрани checkpoint и завершай работу.';
   this.dispatch(root,[task.id],{reviewId:id,role:choice.role,readPaths:this.scope(root,p),assignment});const job=this.jobs(root).find(j=>j.taskId===task.id);run.workerId=job.id;this.save(root);
  }
  return this.snapshot(root);
 }
 submit(root,workerId,args){const run=this.run(root,args.reviewId);if(run.workerId!==workerId)throw Error('Отчёт доступен только назначенному ревьюеру');const submissionHash=createHash('sha256').update(JSON.stringify(stable(args))).digest('hex');if(run.status==='submitted'){if(run.submissionHash===submissionHash)return run;throw Error('Этот отчёт уже принят; повтор с другим содержимым запрещён');}const job=this.jobs(root).find(j=>j.id===workerId);if(!job||!['running','starting'].includes(job.status))throw Error('Ревьюер не работает');
  const plan=this.plan(root,run.workId);
  if(plan.scopeManifest&&this.fingerprint(root,plan)!==run.baseline)throw Error('Область ревью изменилась после запуска');
  if(!['pass','changes','blocked'].includes(args.verdict))throw Error('Некорректный вердикт');const summary=text(args.summary,'итог ревью');
  const checks=args.checks;if(!Array.isArray(checks)||!checks.length||checks.length>100||checks.some(c=>!c||typeof c.description!=='string'||!c.description.trim()||!['pass','fail','blocked'].includes(c.status)||typeof c.evidence!=='string'||!c.evidence.trim()))throw Error('Укажите проверки, статусы и доказательства');
  const evidence=args.evidence||[];if(!Array.isArray(evidence)||evidence.length>40)throw Error('Некорректные доказательства');const stored=evidence.map(item=>{text(item.description,'описание доказательства');if(!['inspection','execution','screenshot','html'].includes(item.kind))throw Error('Некорректный вид доказательства');const result={kind:item.kind,description:item.description,command:item.command,exitCode:item.exitCode,receiptId:item.receiptId};if(item.kind!=='inspection'&&(item.path?!item.path.startsWith(run.evidenceDir+'/'):!(item.kind==='execution'&&item.receiptId)))throw Error('Сохраните доказательство в evidence-каталоге этого ревью');if(item.path){text(item.path,'путь доказательства',1000);if(item.path!==path.posix.normalize(item.path)||item.path.includes('\\'))throw Error('Используйте нормализованный путь доказательства');const s=this.store(root,run.workId),file=s.resolve(item.path),stat=fs.statSync(file);if(!stat.isFile()||!stat.size||stat.size>64*1024*1024)throw Error('Артефакт доказательства пуст или слишком велик');if(item.kind==='html'&&!/\.html?$/i.test(item.path))throw Error('Укажите HTML-снимок');if(item.kind==='screenshot'){const header=Buffer.alloc(16),fd=fs.openSync(file,'r');try{fs.readSync(fd,header,0,16,0);}finally{fs.closeSync(fd);}if(!(header.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))||header[0]===255&&header[1]===216||header.toString('ascii',0,4)==='RIFF'&&header.toString('ascii',8,12)==='WEBP'))throw Error('Файл не является PNG/JPEG/WebP скриншотом');}result.path=item.path;result.hash=digest(file);}return result;});
  for(const item of stored.filter(e=>e.kind==='execution'&&e.receiptId)){if(this.executionEvidence){const E=require('./release-evidence.cjs'),current=this.executionEvidence(root,run,item);item.reuseCoverage=E.requirements(current)?'unknown':'complete';if(item.reuseCoverage==='complete'){const proof=this.evidenceIndex(root,run.workId).accept(current,current,()=>!!this.verifyExecution?.(root,run,item));item.bundleHash=proof.evidenceHash;item.newExecution=false;}}}
  const findings=args.findings||[];if(!Array.isArray(findings)||findings.length>100)throw Error('Слишком много замечаний');const validated=findings.map(f=>{if(!['critical','major','minor'].includes(f.severity))throw Error('Укажите важность замечания');return {id:randomUUID(),runId:run.id,workId:run.workId,role:run.role,status:'open',severity:f.severity,title:text(f.title,'название замечания',500),location:text(f.location,'место проблемы',2000),reproduction:text(f.reproduction,'воспроизведение проблемы'),recommendation:text(f.recommendation,'ожидаемое исправление')};});
  const resolutions=args.resolutions||[];if(!Array.isArray(resolutions)||resolutions.length>100||new Set(resolutions.map(r=>r.findingId)).size!==resolutions.length)throw Error('Некорректные результаты перепроверки');for(const r of resolutions){if(!run.previousFindingIds.includes(r.findingId)||!['fixed','still_open','not_applicable'].includes(r.status))throw Error('Перепроверка чужого замечания');text(r.evidence,'доказательство перепроверки');}
  if(run.previousFindingIds.some(id=>!resolutions.some(r=>r.findingId===id)))throw Error('Перепроверьте каждое предыдущее замечание');
  if(args.verdict==='pass'){
   if(validated.length||checks.some(c=>c.status!=='pass')||resolutions.some(r=>r.status==='still_open')||!stored.length)throw Error('Для pass нужны успешные проверки без открытых замечаний');
   if(run.role==='integration'&&!stored.some(e=>e.kind==='execution'&&e.receiptId&&this.verifyExecution?.(root,run,e)))throw Error('Для интеграционной приёмки нужен вывод реально выполненной проверки: актуальная квитанция встроенного исполнителя (receiptId)');
   if(run.role==='ux'&&!stored.some(e=>['screenshot','html'].includes(e.kind)&&e.path))throw Error('Для UX/UI-приёмки нужен скриншот или HTML-снимок');
  }
  if(args.verdict==='changes'&&!validated.length&&!resolutions.some(r=>r.status==='still_open'))throw Error('Укажите замечания для исправления');
  const p=this.plan(root,run.workId);if(this.fingerprint(root,p)!==run.baseline)throw Error('Результат изменился во время ревью. Требуется новый раунд');
  const state=this.state(root);state.findings.push(...validated);for(const resolution of resolutions){const f=state.findings.find(f=>f.id===resolution.findingId);f.status=resolution.status==='still_open'?'open':resolution.status==='fixed'?'resolved':'dismissed';f.resolution={...resolution,runId:run.id};}
  Object.assign(run,{status:'submitted',submissionHash,verdict:args.verdict,summary,checks,evidence:stored,resolutions,submittedAt:new Date().toISOString()});atomic(this.store(root).resolve('.reviews/reports/'+run.id+'.json'),run);
  const task=this.store(root).task(run.taskId);this.store(root).saveTask({id:task.id,revision:task.revision,status:'done'},'agent');this.save(root);
  this.enqueue(root,{id:'review-report-'+run.id,kind:'review_report',text:'Независимое ревью завершено. '+JSON.stringify({reviewId:run.id,workId:run.workId,role:run.role,verdict:run.verdict,summary,findings:validated,resolutions})+'. Если есть замечания, прочитай review_state, через review_fix передай их исполнителю, дождись исправления и запусти review_recheck. Продолжай до приёмки или запроса пользователю. Для blocked запроси недостающий доступ/решение, не объявляй готово.'});return run;
 }
 fix(root,workId,findingIds,requestedPaths){const state=this.state(root),plan=this.plan(root,workId);if(!Array.isArray(findingIds)||!findingIds.length||new Set(findingIds).size!==findingIds.length)throw Error('Укажите замечания для исправления');const findings=findingIds.map(id=>{const f=state.findings.find(f=>f.id===id&&f.workId===workId&&f.status==='open');if(!f)throw Error('Открытое замечание не найдено');return f;});if(!this.budget(root,workId))return {waitingUser:true};if(findings.some(f=>f.fixTaskId&&this.store(root).task(f.fixTaskId).status==='done'&&f.fixFromReviewId===this.latest(root,workId,f.role)?.id))throw Error('Исправление уже завершено. Сначала выполните review_recheck');if(findings.some(f=>f.fixTaskId&&this.store(root).task(f.fixTaskId).status!=='done'))throw Error('Исправление этих замечаний уже выполняется');if(this.work(root,workId).kind==='code')this.assertApproved(root,workId);
  let writePaths=plan.paths;
  if(plan.scopeManifest){
   if(!Array.isArray(requestedPaths)||!requestedPaths.length)throw Error('Для исправления укажите точные writePaths реализации');
   writePaths=executionPlan({writePaths:requestedPaths}).writePaths;
   const scope=new Set(require('./native-admission.cjs').scopedManifest(this.store(root,workId),this.scope(root,plan),{exclude:ignored}).map(row=>row.path));
   const granted=this.store(root).list('tasks').filter(t=>t.workId===workId&&!t.type?.startsWith('review')&&t.execution?.authority!=='documentary').flatMap(t=>t.execution?.writePaths||[]);
   if(writePaths.some(p=>!scope.has(p)||!granted.some(g=>g==='.'||p===g||p.startsWith(g+'/'))||!fs.statSync(this.store(root,workId).resolve(p)).isFile()))throw Error('Исправление вне области реализации или ревью');
  }
  const task=this.store(root).saveTask({title:'Исправить замечания ревью · '+this.work(root,workId).title,workId,type:'review-fix',description:'Исправь только замечания в утверждённом объёме. Сохрани проверки и отчёт. Ревьюер затем проверит результат.\n'+JSON.stringify(findings),execution:{writePaths,memoryMB:512,cpu:1,exclusive:plan.assetPipeline?['asset-pipeline']:[]}},'agent');findings.forEach(f=>{f.fixTaskId=task.id;f.fixFromReviewId=this.latest(root,workId,f.role)?.id;});this.save(root);this.dispatch(root,[task.id]);return task;
 }
 assertReady(root,workId){this.reconcile(root);const state=this.state(root),plan=this.plan(root,workId),hash=this.fingerprint(root,plan);if(state.findings.some(f=>f.workId===workId&&f.status==='open'))throw Error('Остались открытые замечания ревью');for(const role of plan.roles.filter(r=>r.selected)){const r=this.latest(root,workId,role.role);if(!r||r.status!=='submitted'||r.verdict!=='pass'||r.baseline!==hash||this.jobActive(root,r))throw Error('Нужно успешное актуальное ревью: '+roles[role.role].label);if(!this.executionCurrent(root,r))throw Error('Квитанция проверки больше не актуальна; evidence is no longer reusable');if(role.role==='integration'&&!(r.evidence||[]).some(e=>e.kind==='execution'&&e.receiptId))throw Error('Квитанция интеграционной проверки больше не актуальна');for(const e of r.evidence||[])if(e.path){const file=this.store(root,workId).resolve(e.path);if(!fs.existsSync(file)||digest(file)!==e.hash)throw Error('Доказательство ревью изменилось или удалено');}}
  return {plan,hash};
 }
 accept(root,workId,summary){text(summary,'обоснование приёмки');const {plan,hash}=this.assertReady(root,workId);
  if(plan.visualApprovalRequired){const id='review-visual-'+workId+'-'+hash,decision=this.decisions(root).find(d=>d.id===id);if(decision?.status!=='answered'||decision.response?.answers?.answer!=='Принять визуальный результат'){this.request(root,{id,kind:'visual',workId,question:'Принять визуальный результат «'+this.work(root,workId).title+'»?',context:summary,options:[{label:'Принять визуальный результат'},{label:'Нужны изменения'}]});return {waitingUser:true};}}
  const reviewIds=plan.roles.filter(r=>r.selected).map(r=>this.latest(root,workId,r.role).id),previous=this.state(root).acceptances.findLast(a=>a.workId===workId);if(previous?.hash===hash&&JSON.stringify(previous.reviewIds)===JSON.stringify(reviewIds))return {accepted:true,...previous};
  const acceptance={workId,hash,summary,acceptedAt:new Date().toISOString(),reviewIds};this.state(root).acceptances.push(acceptance);this.save(root);return {accepted:true,...acceptance};
 }
 assertAccepted(root,workId){const {hash}=this.assertReady(root,workId),a=this.state(root).acceptances.findLast(a=>a.workId===workId);if(!a||a.hash!==hash||JSON.stringify(a.reviewIds)!==JSON.stringify(this.plan(root,workId).roles.filter(r=>r.selected).map(r=>this.latest(root,workId,r.role).id)))throw Error('Супервизор должен выполнить review_accept для актуального результата');}
 reconcile(root){let changed=false;for(const run of this.state(root).runs){const job=this.jobs(root).find(j=>j.id===run.workerId);if(run.status==='submitted'&&job&&['paused','waiting','failed'].includes(job.status)&&this.store(root).task(run.taskId).status==='done'){job.status='done';changed=true;}}if(changed)this.saveJobs?.(root);}
 snapshot(root){this.reconcile(root);return {roles,...this.state(root),runs:this.state(root).runs.map(r=>({...r,agentStatus:this.jobs(root).find(j=>j.id===r.workerId)?.status||'paused',waitReason:(()=>{const job=this.jobs(root).find(j=>j.id===r.workerId);return job?.status==='queued'?this.reviewReason?.(root,job)||null:null;})()}))};}

}
module.exports={Reviews,roles};
