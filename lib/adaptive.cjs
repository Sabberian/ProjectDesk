'use strict';
const {selection}=require('./models.cjs');
function workflow(mode,{title,goal,kind='code',complexity,scopeSize,risk}){
 if(mode!=='auto')return {workflowMode:mode};
 if(complexity!==undefined&&!['simple','normal','complex'].includes(complexity)||
    scopeSize!==undefined&&(!Number.isSafeInteger(scopeSize)||scopeSize<1||scopeSize>10000)||
    risk!==undefined&&!['low','normal','high'].includes(risk))throw Error('Проверьте оценку объёма, сложности и риска');
 const elevated=risk==='high'||/миграц|прав[ао] доступа|безопасност|аутентификац|удалени[ея] данных|платеж|платёж|security|migration|authentication|permission|production/i.test(title+' '+goal);
 const large=scopeSize>=8||String(goal||'').length>3500;
 const strict=elevated||large||complexity==='complex';
 const light=!strict&&kind==='general'&&scopeSize<=2&&risk==='low'&&complexity==='simple';
 const workflowMode=strict?'strict':light?'light':'standard';
 const workflowReason=elevated?'Повышенный риск':large?'Большой объём':strict?'Сложное изменение':light?'Небольшая задача без изменения кода':'Краткий план и проверка результата';
 return {workflowMode,workflowReason,assessment:{complexity:complexity||'normal',scopeSize:scopeSize??null,risk:elevated?'high':risk||'normal'}};
}
function latest(catalog,family){
 const version=m=>new RegExp('^gpt-(\\d+(?:\\.\\d+)*)-'+family+'$','i').exec(m.model)?.[1];
 return catalog.filter(version).sort((a,b)=>version(b).localeCompare(version(a),'en',{numeric:true}))[0];
}
function policy(catalog,raw){
 if(!raw||typeof raw.enabled!=='boolean'||!Number.isInteger(raw.threshold)||raw.threshold<0||raw.threshold>100)throw Error('Порог экономии от 0 до 100%');
 const pick=value=>value==null?null:selection(catalog,value);
 return {enabled:raw.enabled,threshold:raw.threshold,simple:pick(raw.simple),complex:pick(raw.complex)};
}
function route(catalog,rule,job,task,remaining){
 const plan=task.execution||{};
 const complex=['integration','code','domain'].includes(job.role)||job.complexity==='complex'||
   (plan.writePaths||[]).length>=4||plan.gpuMemoryMB>0||plan.environment||plan.exclusive?.length||
   (task.dependsOn||[]).length>=3||/миграц|архитектур|безопасност|авторизац|интеграци|migration|security|architecture/i.test(task.title);
 const saving=rule.threshold>0&&(!Number.isFinite(remaining)||remaining<=rule.threshold);
 const level=complex&&!saving?'complex':'simple';
 const chosen=rule[level]||latest(catalog,level==='complex'?'astra':'sol');
 if(!chosen&&level==='complex'){
  const fallback=route(catalog,{...rule,threshold:100},job,task,0);
  return {...fallback,reason:'Astra недоступна'};
 }
 if(!chosen)throw Error('Нет доступной экономичной модели. Выберите её в настройках проекта.');
 return {selected:selection(catalog,chosen),reason:saving?'Экономия недельного лимита':level==='complex'?'Сложное задание':'Обычное задание'};
}
module.exports={workflow,policy,route,latest};
