const fs = require('node:fs');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {digest} = require('./backups.cjs');
const {execute, inspectPlan, pin} = require('./access-policy.cjs');
const {hash} = require('./runner-receipts.cjs');

function target(store, name, scope) {
  if (typeof name !== 'string' || name.length > 800 || !/^(files|specs|notes)(\/|$)/.test(name) ||
      name.split('/').some(s=>!s || s==='.' || s==='..' || /[. ]$|[\\:*?"<>|\x00-\x1f]|~\d/i.test(s) ||
        ['.git','.history','.reviews','.orchestrator','.builds'].includes(s.toLowerCase()))) {
    throw Error('Укажите точный путь внутри files/, specs/ или notes/');
  }
  if (scope && !scope.some(p=>p==='.' || p===name || name.startsWith(p+'/'))) throw Error('Путь вне назначения');
  return store.resolve(name);
}
function fileInfo(store, name, scope) {
  const file=target(store,name,scope);
  const stat=fs.statSync(file);
  if (!stat.isFile() || stat.size>128*1024**2) throw Error('Ожидается файл до 128 МБ');
  return {path:name,size:stat.size,sha256:digest(file)};
}
function validText(s) {
  return typeof s==='string' && !/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(s);
}
const {createHash}=require('node:crypto');
const {performance}=require('node:perf_hooks');
let hashing=0;
function policy({bytes=256*1024**2,seconds=60,parallel=1}={}){
 if(!Number.isSafeInteger(bytes)||bytes<1||bytes>1024**3||!Number.isInteger(seconds)||seconds<1||seconds>300||!Number.isInteger(parallel)||parallel<1||parallel>3)throw Error('Недопустимый бюджет SHA-256');
 return {bytes,seconds,parallel};
}
function same(s,t){
 return s.isFile()&&t.isFile()&&['size','mtimeNs','ctimeNs','dev','ino'].every(k=>s[k]===t[k]);
}
async function hashes({paths,store,scope,entry,validate,budget}){
 const {bytes,seconds,parallel}=policy(budget);
 if(hashing>=parallel)throw Error('Дождитесь завершения текущей проверки SHA-256');
 hashing++;
 try{
   const until=performance.now()+seconds*1000;
   const check=()=>{
     if(entry.cancelled)throw Error('Выполнение остановлено');
     if(performance.now()>until)throw Error('Время проверки SHA-256 истекло');
   };
   let total=0n;
   const plan=paths.map(name=>{
     const file=target(store,name,scope),stat=fs.lstatSync(file,{bigint:true});
     if(!stat.isFile())throw Error('Ожидается обычный файл');
     total+=stat.size;
     if(total>BigInt(bytes))throw Error('Общий размер превышает бюджет SHA-256 в байтах — '+bytes);
     return {name,file,stat};
   });
   const chunk=Buffer.alloc(256*1024),files=[];
   for(const {name,file,stat} of plan){
     check();
     const fd=await fs.promises.open(file,'r');
     try{
       if(!same(stat,await fd.stat({bigint:true})))throw Error('Файл изменился');
       const digest=createHash('sha256'),size=Number(stat.size);
       for(let at=0;at<size;){
         check();
         const {bytesRead}=await fd.read(chunk,0,Math.min(chunk.length,size-at),at);
         if(!bytesRead)throw Error('Файл изменился');
         digest.update(chunk.subarray(0,bytesRead));at+=bytesRead;
       }
       if(!same(stat,await fd.stat({bigint:true})))throw Error('Файл изменился');
       files.push({path:name,size,sha256:digest.digest('hex')});
     }finally{await fd.close();}
   }
   validate();check();
   for(const {name,stat} of plan)if(!same(stat,fs.lstatSync(target(store,name,scope),{bigint:true})))throw Error('Файл изменился');
   return files;
 }finally{hashing--;}
}
async function run({assignment,route,args,store,scope,hashBudget,nodePath,entry,confirm,validate,identity,audit,receipts,holds}) {
  let record;
  const actionId=randomUUID();
  const action=args.action;
  const event={actionId,action,at:new Date().toISOString(),...identity};
  validate();
  try {
    if (action==='sha256') {
      if (!Array.isArray(args.paths)||!args.paths.length||args.paths.length>128) throw Error('Укажите от 1 до 128 файлов');
      const files=await hashes({paths:args.paths,store,scope,entry,validate,budget:hashBudget});
      audit({...event,status:'completed',count:files.length,resultHash:hash(files)});
      return {actionId,files};
    }
    let recipe, executable, input, proof;
    if (action==='syntax') {
      input=fileInfo(store,args.path,scope);
      if (!/\.[cm]?js$/i.test(input.path)) throw Error('Выберите файл JavaScript');
      const file=target(store,input.path,scope);
      entry.stage=path.dirname(file);
      executable=nodePath;
      recipe={command:'$node',args:['--check',file],timeoutSec:30};
    } else if (action==='run'||action==='preflight') {
      if (!validText(args.program)||!path.isAbsolute(args.program)||/^[\\/]{2}/.test(args.program)||
          !Array.isArray(args.argv)||args.argv.length>60||!args.argv.every(validText)||
          !validText(args.reason)||!args.reason.trim()||args.reason.length>400) throw Error('Нужны полный путь к программе, массив аргументов и цель');
      entry.stage=target(store,args.cwd,scope);
      if(!fs.statSync(entry.stage).isDirectory())throw Error('Рабочая папка не найдена');
      recipe={command:args.program,args:args.argv,timeoutSec:120};
      const binary=pin(recipe,nodePath);
      executable=binary.file;
      const profile=()=>require('./gradle-profile.cjs').prepare({store,plan:assignment?.(),identity,args,binary});
      if(args.environment!==undefined||assignment?.()?.environment){
        const env=profile();
        event.environment=env.summary;
        recipe.args=env.argv;
        recipe.timeoutSec=env.summary.timeoutSec;
      }
      if(args.requireStandard!==undefined&&typeof args.requireStandard!=='boolean')throw Error('Укажите логическое requireStandard');
      if(route)event.hostRoute=route.inspect(executable,recipe.args,args.requireStandard);
      if(action==='preflight'){
        if(!event.hostRoute)throw Error('Не подключена проверка токена');
        audit({...event,status:'checked'});
        return {actionId,hostRoute:event.hostRoute,binary,environment:event.environment,executed:false};
      }
      if(args.recordExecution===true){
        if(!identity.workId||!receipts)throw Error('Укажите активное направление для квитанции');
        proof={cwd:args.cwd,source:require('./local-proof.cjs').observe(store,args.cwd),binary,argv:recipe.args};
        entry.localOutput={stdout:'',stderr:'',truncated:false};
      }
      const command=JSON.stringify([executable,...recipe.args]);
      const risks=inspectPlan(command+' '+args.reason,'extended').risks;
      const detail=[store.root,...(event.hostRoute?[event.hostRoute.description]:[]),entry.stage,command,'SHA-256: '+binary.sha256,
        'Запуск от имени пользователя Windows с доступом к данным, сети и другим папкам.',
        ...(proof?['Сохранить аргументы и оба потока вывода локально в квитанции. Не разрешайте, если команда содержит или выводит секреты.','Входы SHA-256 '+proof.source]:[]),
        ...(event.environment?['Gradle · JDK 21.0.7 · отдельные HOME, TEMP и кэш: '+event.environment.relative,
          event.environment.preparation==='cold'?'Кэш зависимостей пуст. Возможна полная подготовка.':'В кэше есть данные. Совместимость проверьте через gradle-seed check.',
          'Лимит 360 с. Это локальная команда с доступом к сети и файлам. Профиль не ограничивает права исполняемого кода.','Профиль SHA-256: '+event.environment.fingerprint]:[]),
        ...risks,'Цель со слов агента: '+args.reason].join('\n');
      if(detail.length>3200)throw Error('Слишком длинная команда для полного показа');
      event.commandHash=hash([binary,recipe.args,entry.stage,...(event.environment?[event.environment]:[])]);
      record=holds?.begin(event,binary,args.cwd);
      audit({...event,status:'awaiting_permission'});
      let answer;try{answer=await confirm({type:'warning',buttons:['Отклонить','Разрешить один раз'],cancelId:0,defaultId:0,
        title:'Project Desk · Команда агента',message:'Разрешить локальную команду агента?',detail});
      }catch(error){event.reason=error.message==='Истекло время ожидания диалога'?'permission_timeout':'permission_unavailable';throw error;}
      if(answer?.response!==1){event.reason='declined';throw Error('Пользователь отклонил команду');}
      if(proof&&require('./local-proof.cjs').observe(store,args.cwd)!==proof.source)throw Error('Входы изменились до запуска');
      validate();
      if(entry.cancelled || target(store,args.cwd,scope)!==entry.stage || hash(pin(recipe,nodePath))!==hash(binary))throw Error('Команда или контекст изменились');
      if(event.environment){
        const current=profile();
        if(hash(current.summary)!==hash(event.environment))throw Error('Профиль Gradle изменился до старта');
        current.activate();entry.gradleProfile=current;
      }else if(assignment?.()?.environment)throw Error('Изменился профиль задания');
      if(route)route.verify(event.hostRoute,executable,recipe.args,args.requireStandard);
      event.confirmed=true;
    } else throw Error('Неизвестное действие');
    validate();
    record?.('running');
    event.reason='execution_unconfirmed';audit({...event,status:'starting'});
    const result=await execute(entry,executable,recipe);
    if(entry.cancelled)throw Error('Выполнение остановлено');
    if(input && fileInfo(store,input.path,scope).sha256!==input.sha256)throw Error('Файл изменился во время проверки');
    let receiptId;
    if(proof){
      validate();
      if(proof.source!==require('./local-proof.cjs').observe(store,args.cwd)||hash(proof.binary)!==hash(pin(recipe,nodePath)))throw Error('Команда уже завершена, входы изменились. Не повторяйте запуск без сверки.');
      delete event.reason;
      receiptId=require('./local-proof.cjs').issue(receipts,event,proof,result,entry.localOutput);
    }
    delete event.reason;
    audit({...event,status:'completed',exitCode:result.exitCode,input,receiptId});
    record?.('completed');
    return {actionId,input,receiptId,exitCode:result.exitCode,output:entry.job.log.slice(-16000)};
  } catch(error) {
    record?.(event.reason||(event.confirmed?'execution_unconfirmed':'cancelled'));
    audit({...event,status:'stopped'});
    throw error;
  }
}
module.exports={run,target,policy};
