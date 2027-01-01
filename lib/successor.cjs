'use strict';
const fs=require('node:fs');
const {digest}=require('./backups.cjs');
const {json}=require('./store.cjs');
const {hash}=require('./runner-receipts.cjs');
const fail=message=>{throw Error(message);};
function inspect({store,state,works,goals,source,targets,pending,assertAccepted}){
 if(!['paused','superseded'].includes(source.status)||!Array.isArray(targets)||!targets.length||targets.length>8||new Set(targets).size!==targets.length||targets.includes(source.id))fail('Выберите один принятый результат и его зависимости');
 const involved=new Set([source.id,...targets]);
 if([...involved].some(pending))fail('Есть активные назначения или неизвестный исход доставки');
 function manifest(run){
  if(!run?.nativeManifest||!/^\.reviews\/source-manifests\/[a-f0-9-]+\.json$/.test(run.nativeManifest))fail('Нет манифеста проверки');
  const doc=json(store.resolve(run.nativeManifest));
  if(!doc||doc.baseline!==run.baseline||!Array.isArray(doc.files)||!doc.files.length||doc.files.length>12000)fail('Проверьте манифест проверки');
  return doc.files;
 }
 const sourceRun=state.runs.findLast(r=>r.workId===source.id&&r.status==='submitted');
 const old=manifest(sourceRun);
 const origin=goals.find(g=>g.workId===source.id);
 if(!origin?.baseline)fail('Нет исходной области работы');
 const initial=new Map(origin.baseline.map(f=>[f.path,f.hash]));
 const changed=old.filter(f=>initial.get(f.path)!==f.sha256);
 if(!changed.length||new Set(old.map(f=>f.path)).size!==old.length)fail('Не определена область изменений');
 const accepted=targets.map(id=>{
  const w=works.find(x=>x.id===id),g=goals.find(x=>x.workId===id);
  const a=state.acceptances.findLast(x=>x.workId===id);
  if(w?.status!=='done'||!a?.reviewIds?.length||!g?.integratedCommit||g.status!=='integrated'||g.excludedTransfers?.length)fail('Нет полной приёмки и переноса результата');
  const live=assertAccepted(id);
  const runs=a.reviewIds.map(rid=>state.runs.find(r=>r.id===rid&&r.workId===id&&r.baseline===a.hash&&r.verdict==='pass'&&r.status==='submitted'));
  if(runs.some(r=>!r))fail('Не все вердикты подтверждены');
  const files=manifest(runs[0]);
  if(!Array.isArray(live)||hash(live)!==hash(files))fail('Состав приёмки изменился');
  if(runs.some(r=>hash(manifest(r))!==hash(files)))fail('У ревьюеров разные входы');
  const plan=state.plans.find(p=>p.workId===id);
  return {id,title:w.title,commit:g.integratedCommit,acceptance:a.hash,reviewIds:a.reviewIds,criteria:plan?.criteria||'',files};
 });
 const files=new Map(old.map(row=>[row.path,{...row,workId:source.id}]));
 for(const [index,result] of accepted.entries()){
  let overlaps=0;
  for(const row of result.files){
   if(!files.has(row.path))continue;
   if(index&&files.get(row.path).sha256!==row.sha256)fail('Уточните, какая приёмка подтверждает '+row.path);
   files.set(row.path,{...row,workId:result.id});overlaps++;
  }
  if(index===0&&!changed.some(row=>files.get(row.path).workId===result.id))fail('Нет принятых файлов источника');
  if(!overlaps&&index===0)fail('Нет совпадения с областью старого направления');
  if(index){
   const links=result.files.filter(row=>accepted[0].files.some(x=>x.path===row.path));
   if(!links.length)fail('Нет общей зависимости');
   for(const row of links){
    const prior=files.get(row.path);
    if(prior&&prior.workId!==result.id&&prior.sha256!==row.sha256)fail('Неоднозначная зависимость '+row.path);
    files.set(row.path,{...row,workId:result.id});
   }
  }
 }
 if(changed.some(f=>files.get(f.path).workId===source.id))fail('Часть изменений не подтверждена. Создайте задачу на остаток');
 let bytes=0;
 for(const row of files.values()){
  if(!/^files\//.test(row.path)||row.path.split('/').some(s=>!s||s==='.'||s==='..')||row.path.includes('\\'))fail('Недопустимый путь результата');
  const file=store.resolve(row.path);
  if(!fs.existsSync(file))fail('Нет файла '+row.path);
  const st=fs.lstatSync(file);
  if(!st.isFile()||st.size!==row.size||(bytes+=st.size)>512*1024**2||digest(file)!==row.sha256)fail('Содержимое изменилось: '+row.path);
 }
 const criteria=state.plans.find(p=>p.workId===source.id)?.criteria||'';
 const report={source:source.id,previous:sourceRun.baseline,criteria,targets:accepted.map(({files,...result})=>result),files:[...files.values()],runtimeAccepted:false};
 return {...report,token:hash(report)};
}
module.exports={inspect};
