'use strict';
const fs=require('node:fs'),path=require('node:path');
const {digest}=require('./backups.cjs');
const files=['engine.cjs','mcp.cjs','desktop.cjs','lib/store.cjs','lib/orchestrator.cjs','lib/builds.cjs','ui/app.js'];
function create(dir,revision){
 if(!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision))throw Error('Missing Git revision');
 const {name,version}=JSON.parse(fs.readFileSync(path.join(dir,'package.json'),'utf8'));
 if(name!=='project-desk')throw Error('Wrong runtime');
 return {schema:1,name,version,revision,files:files.map(file=>({path:file,sha256:digest(path.join(dir,file))}))};
}
function installed(dir=path.join(__dirname,'..')){
 const file=path.join(dir,'release-base.json');if(!fs.existsSync(file))return null;
 const value=JSON.parse(fs.readFileSync(file,'utf8'));
 if(JSON.stringify(create(dir,value.revision))!==JSON.stringify(value))throw Error('Файлы приложения отличаются от манифеста выпуска');
 return value;
}
function assess(store,data,release=installed){
 if(!data)return null;
 const file=store.resolve('files/codebase/package.json');
 if(!fs.existsSync(file)||fs.statSync(file).size>1048576)return null;
 let pkg;try{pkg=JSON.parse(fs.readFileSync(file,'utf8'));}catch{return null;}
 if(pkg.name!=='project-desk')return null;
 let current;try{current=release();}catch(e){return {status:'unknown',message:e.message};}
 if(!current)return {status:'unknown',message:'Нет привязки установленной версии к коммиту'};
 const base=data.repo.head;
 const rows=new Map(data.files.map(f=>[f.path,f.sha256]));
 const mismatch=current.files.find(f=>rows.get(f.path)!==f.sha256);
 const matches=base===current.revision&&!mismatch&&pkg.version===current.version;
 return {status:matches?'matched':'different',version:current.version,revision:current.revision,base,mirrorVersion:pkg.version,
  message:matches?'Версия базы соответствует выпуску '+current.version:
  'База '+pkg.version+' ('+base.slice(0,12)+'), установлен Project Desk '+current.version+' ('+current.revision.slice(0,12)+'). '+(mismatch?'Различается '+mismatch.path+'. ':'')+'Выберите чистую копию коммита выпуска и заново подготовьте затронутые задания.'};
}
function touches(value){return typeof value==='string'&&/^files\/codebase(?:\/|$)/i.test(value.replaceAll('\\','/'));}
function check(store,data,paths,release=installed){
 if(!paths.some(touches))return;
 const view=assess(store,data,release);
 if(view&&view.status!=='matched')throw Error(view.message);
}
function replan(tasks,before,after,revision){
 const {executionPlan,pathsOverlap}=require('./task-plan.cjs');
 const old=new Map(before.map(f=>[f.path,f.sha256])),next=new Map(after.map(f=>[f.path,f.sha256]));
 const changed=[...new Set([...old.keys(),...next.keys()])].filter(k=>old.get(k)!==next.get(k));
 const steps=[];
 for(const t of tasks){
  if(!['planned','waiting','active'].includes(t.status)||t.type?.startsWith('review:'))continue;
  const plan=executionPlan(t.execution);
  const scope=[...plan.readPaths,...plan.writePaths].filter(touches).map(p=>p.toLowerCase().replace(/\/$/,''));
  if(!scope.length)continue;
  const impact=changed.filter(k=>scope.some(p=>pathsOverlap(p,'files/codebase/'+k.toLowerCase())));
  steps.push({taskId:t.id,taskRevision:t.revision,affected:impact.length,example:impact[0],next:impact.length?'refresh-inputs':'preflight'});
 }
 return {revision,steps};
}
function assertBaseline(data,goal,paths){
 if(!data?.previousBases?.length||!goal||goal.archivedAt)return;
 const {pathsOverlap}=require('./task-plan.cjs');
 const selected=paths.filter(touches).map(p=>p.toLowerCase().replace(/\/$/,''));
 if(!selected.length)return;
 const relevant=k=>selected.some(p=>pathsOverlap(p,k.toLowerCase()));
 const captured=new Map(goal.baseline.filter(f=>relevant(f.path)).map(f=>[f.path,f.hash]));
 const current=new Map(data.files.map(f=>['files/codebase/'+f.path,f.sha256]).filter(([k])=>relevant(k)));
 if(captured.size!==current.size||[...captured].some(([k,v])=>current.get(k)!==v))
  throw Error('Рабочая копия направления осталась на прежней базе. Сохраните изменения и подготовьте новую копию для '+data.repo.head.slice(0,12));
}
module.exports={replan,assertBaseline,create,installed,assess,touches,check};
