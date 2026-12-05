// Native-route observations only. This is not the full P1 graph or an approval.
const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
const {atomic,json}=require('./store.cjs'),{hash,manifest}=require('./runner-receipts.cjs');
const {time}=require('./release-metrics.cjs');
// A logical alias may resolve into staging or the project itself.
function scopeVisitor(){
 const visited=new Map();
 return (relative,file)=>{
  const key=relative.toLowerCase(),previous=visited.get(key);
  if(!previous){visited.set(key,{relative,file});return true;}
  if(previous.relative===relative&&previous.file===file)return false;
  if(!fs.existsSync(previous.file)||!fs.existsSync(file)||fs.realpathSync.native(previous.file)!==fs.realpathSync.native(file))throw Error('Неоднозначный путь области ревью: '+relative);
  return false;
 };
}
function scopedManifest(store,paths,{exclude=new Set()}={}){
 const rows=new Map(),visit=scopeVisitor();let bytes=0;
 const walk=(relative,depth=0)=>{if(depth>40)throw Error('Слишком глубокая область проверки');const file=store.resolve(relative);if(!visit(relative,file))return;if(!fs.existsSync(file))throw Error('Файл области проверки отсутствует: '+relative);const stat=fs.lstatSync(file);if(stat.isSymbolicLink())throw Error('Ссылки в области проверки запрещены');if(stat.isDirectory()){for(const name of fs.readdirSync(file).sort())if(!exclude.has(name))walk(relative+'/'+name,depth+1);return;}if(!stat.isFile())throw Error('Неподдерживаемый файл проверки');if(rows.has(relative))return;bytes+=stat.size;if(rows.size>=12000||bytes>512*1024**2)throw Error('Область допуска слишком велика');const entry=manifest(file)[0];rows.set(relative,{path:relative,size:entry.size,sha256:entry.sha256});};
 for(const relative of paths)walk(relative);
 const files=[...rows.values()].sort((a,b)=>a.path.localeCompare(b.path));
 if(files.length>12000||files.reduce((n,f)=>n+f.size,0)>512*1024**2)throw Error('Область допуска слишком велика');return files;
}
function timingBudget(history,key,{timeoutMs,progressMs=timeoutMs,hardLimitMs=null}={}){
 if(!Number.isFinite(timeoutMs)||timeoutMs<=0||!Number.isFinite(progressMs)||progressMs<=0)throw Error('Неверный бюджет времени');
 const comparable=history.filter(r=>r.key===key&&r.status==='completed'&&Number.isFinite(r.durationMs)&&r.durationMs>=0).slice(-8);
 const durationMs=comparable.length?Math.max(...comparable.map(r=>r.durationMs)):null;
 const gaps=comparable.filter(r=>Number.isFinite(r.maxProgressGapMs));const maxProgressGapMs=gaps.length?Math.max(...gaps.map(r=>r.maxProgressGapMs)):null;
 const padded=n=>n===null?null:Number.isFinite(hardLimitMs)&&hardLimitMs>0&&n<=hardLimitMs?Math.min(hardLimitMs,Math.ceil(n*1.25+1000)):Math.ceil(n*1.25+1000);
 const requiredMs=padded(durationMs),requiredProgressMs=padded(maxProgressGapMs);
 return {basis:comparable.length?'measured-comparable':'planned-cold-start',timeoutMs,progressMs,hardLimitMs,paddingPolicy:'25% plus 1s, capped at executor limit only when observed execution fits that limit',durationMs,maxProgressGapMs,requiredMs,requiredProgressMs,historyIds:comparable.map(r=>r.id),sufficient:(requiredMs===null||timeoutMs>=requiredMs)&&(requiredProgressMs===null||progressMs>=requiredProgressMs)};
}
class NativeAdmission{
 constructor(store,kind){if(!['build','review'].includes(kind))throw Error('Unknown admission route');this.store=store;this.prefix=kind==='build'?'.builds':'.reviews';this.kind=kind;}
 history(){const file=this.store.resolve(this.prefix+'/admission-history.json');if(fs.existsSync(file)&&fs.statSync(file).size>256*1024)throw Error('История допуска превышает лимит');const rows=json(file,[]);if(!Array.isArray(rows)||rows.length>64)throw Error('Повреждена история допуска');return rows;}
 admit({jobId,operation,expected,actual,relay,timeoutMs,progressMs,hardLimitMs=null,adaptiveBudget=false,guards={}}){
  const record={schema:1,id:randomUUID(),jobId,route:'native-'+this.kind,checkedAt:new Date().toISOString(),executionAllowed:false,guardScope:'Existing runtime permissions and scheduler guards remain authoritative',guards};
  try{
   const sourceHash=hash(expected),actualHash=hash(actual);record.source={expectedHash:sourceHash,actualHash,files:actual.length,bytes:actual.reduce((n,f)=>n+f.size,0),coverage:'Every file hashed as bytes, including binaries; no prompt truncation'};
   record.relay={identity:relay?.identity||null,expectedIdentity:relay?.expectedIdentity||null,ready:relay?.ready===true};
   record.key=hash({operation,sourceHash,relay:record.relay.identity});const history=this.history();record.budget=timingBudget(history,record.key,{timeoutMs,progressMs,hardLimitMs});
   if(adaptiveBudget){record.budget=timingBudget(history,record.key,{timeoutMs:Math.max(timeoutMs,record.budget.requiredMs||0),progressMs:Math.max(progressMs??timeoutMs,record.budget.requiredProgressMs||0)});record.budget.policy='adaptive planning; existing turn controls remain authoritative';}
   if(sourceHash!==actualHash)throw Error('Манифест рабочей копии изменился перед запуском');
   if(!record.relay.ready||!/^[a-f0-9]{64}$/.test(record.relay.identity||''))throw Error('Исполнитель или relay не подтвердил готовность');
   if(record.relay.expectedIdentity&&record.relay.expectedIdentity!==record.relay.identity)throw Error('Окружение изменилось после подключения исполнителя');
   if(!record.budget.sufficient)throw Error('Бюджет времени меньше сопоставимого измеренного запуска');
   record.manifest=this.prefix+'/admission-manifests/'+record.id+'.json';atomic(this.store.resolve(record.manifest),{schema:1,attemptId:record.id,expected,actual});record.status='observed';
  }catch(error){record.status='blocked';record.reason=error.message;this.save(record);error.admission=record;throw error;}
  this.save(record);return record;
 }
 save(record){atomic(this.store.resolve(this.prefix+'/admissions/'+record.id+'.json'),record);}
 start(record,at=new Date().toISOString()){record.startedAt=at;record.lastProgressAt=at;record.maxProgressGapMs=0;record.progressCount=0;this.save(record);}
 progress(record,at=new Date().toISOString()){if(time(at)===null||time(record.lastProgressAt)===null||time(at)<time(record.lastProgressAt)){record.progressClockUncertain=true;return;}record.maxProgressGapMs=Math.max(record.maxProgressGapMs,time(at)-time(record.lastProgressAt));record.lastProgressAt=at;record.progressCount++;}
 finish(record,status,at=new Date().toISOString()){
  if(!record?.startedAt)return;this.progress(record,at);record.finishedAt=at;record.outcome=status;
  const durationMs=time(at)-time(record.startedAt);if(durationMs<0||record.progressClockUncertain){record.timingCoverage='unknown-clock';this.save(record);return;}
  this.save(record);const rows=this.history().filter(r=>r.id!==record.id);rows.push({id:record.id,key:record.key,status,durationMs,maxProgressGapMs:record.maxProgressGapMs,finishedAt:at});atomic(this.store.resolve(this.prefix+'/admission-history.json'),rows.slice(-64));
 }
}
module.exports={NativeAdmission,scopedManifest,scopeVisitor,timingBudget};
