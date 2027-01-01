'use strict';
const fs=require('node:fs'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const field=Symbol('portfolio');
const labels={create:'Создать проект',close:'Закрыть проект',reopen:'Вернуть проект',remove:'Убрать из списка'};
const effect={create:'Будет создана новая папка. Задания не запускаются.',close:'Агенты будут остановлены, проект перейдёт в архив. История и файлы сохранятся.',reopen:'Проект вернётся в список открытых. Старые задания не запускаются.',remove:'Проект исчезнет из списка. Все файлы останутся на диске.'};
function text(s,n){
 if(typeof s!=='string'||!s.trim()||s.length>n||/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(s))throw Error('Нужно однострочное описание проекта и причины');
 return s.trim();
}
function proposal(projects,a){
 const {op,projectId}=a;
 if(!Object.hasOwn(labels,op))throw Error('Неизвестная операция');
 const p=projects.find(p=>p.id===projectId);if(!p)throw Error('Проект не найден');
 const reason=text(a.reason??(op==='close'?'Архивировать проект по поручению пользователя':''),500);
 let name=p.name,root=p.root,description='';
 if(op==='create'){
  name=text(a.name,100);description=text(a.description,500);
  if(/[<>:"/\\|?*]|[. ]$/.test(name)||/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name))throw Error('Некорректное название');
  const base=path.dirname(p.root),parent=fs.realpathSync.native(base);
  for(let cur=base;path.dirname(cur)!==cur;cur=path.dirname(cur))if(fs.lstatSync(cur).isSymbolicLink())throw Error('Ссылки на каталоги не поддерживаются');
  if(parent===path.parse(parent).root||parent.startsWith('\\'))throw Error('Недоступная родительская папка');
  root=path.join(parent,name);
  if(projects.some(x=>x.root.toLowerCase()===root.toLowerCase()))throw Error('Проект уже зарегистрирован');
  try{fs.lstatSync(root);throw Error('Папка уже существует');}catch(e){if(e.code!=='ENOENT')throw e;}
 }
 if(op==='reopen'&&!p.closedAt||op==='close'&&p.closedAt)throw Error('Состояние уже достигнуто');
 return {op,projectId,anchor:p.root,anchorId:op==='create'?String(fs.statSync(path.dirname(p.root),{bigint:true}).ino):null,closedAt:p.closedAt||null,name,root,description,reason};
}
function request(pipeline,root,projects,args){
 const plan=proposal(projects,args),existing=pipeline.state(root).decisions.find(d=>d.portfolioAction&&
  (d.status==='open'||['sending','unknown'].includes(d.answerDelivery?.status))&&d.portfolioAction.root.toLowerCase()===plan.root.toLowerCase());
 if(existing){
  if(existing.status!=='open'||JSON.stringify(existing.portfolioAction)!==JSON.stringify(plan))throw Error('Сначала завершите предыдущий запрос по этому проекту');
  return existing;
 }
 return pipeline.request(root,{[field]:plan,id:plan.op+'-project-'+plan.projectId+'-'+randomUUID(),
  question:labels[plan.op]+' «'+plan.name+'»?',context:[plan.root,effect[plan.op],plan.description,plan.reason].filter(Boolean).join('\n'),
  options:[{label:labels[plan.op]},{label:'Отменить'}]});
}
async function apply(projects,plan,response,handlers){
 if(response.answers?.answer!==labels[plan.op])return 'Отменено';
 try{if(JSON.stringify(proposal(projects,plan))!==JSON.stringify(plan))return 'Запрос устарел';}catch{return 'Запрос устарел';}
 return handlers[plan.op](plan);
}
module.exports={field,request,apply};
