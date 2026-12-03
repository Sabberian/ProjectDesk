// Measurements of supplied records, not authorization or independent acceptance.
const {createHash}=require('node:crypto');
const stages=['preparation','build','test','diagnostics','review','install'];
const canonical=x=>Array.isArray(x)?x.map(canonical):x&&typeof x==='object'?Object.fromEntries(Object.keys(x).sort().map(k=>[k,canonical(x[k])])):x;
const identity=x=>createHash('sha256').update(JSON.stringify(canonical(x))).digest('hex');
function time(value){
 if(typeof value!=='string')return null;
 const m=/^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.\d{1,3})?(?:Z|([+-])(\d\d):(\d\d))$/.exec(value);
 if(!m)return null;const [,y,mo,d,h,mi,se,,oh='0',om='0']=m;
 if(+mo<1||+mo>12||+d<1||+d>new Date(Date.UTC(+y,+mo,0)).getUTCDate()||+h>23||+mi>59||+se>59||+oh>23||+om>59)return null;
 const result=Date.parse(value);return Number.isFinite(result)?result:null;
}
function union(intervals){const sorted=intervals.map(x=>[...x]).sort((a,b)=>a[0]-b[0]);let end=null,total=0;for(const [a,b]of sorted){if(end===null||a>end)total+=b-a;else if(b>end)total+=b-end;end=Math.max(end??b,b);}return total;}
function summarize(input){
 if(input?.schema!==1||!Array.isArray(input.events)||input.events.length>100000)throw Error('Invalid bounded metrics input');
 const start=time(input.window?.start),end=time(input.window?.end);if(start===null||end===null||end<start)throw Error('Explicit ordered window with timezone required');
 const unique=new Map(),conflicts=new Set(),invalid=[],intervals=[],points=[],ignored=[];let duplicates=0;
 for(const [index,event]of input.events.entries()){
  if(!event||typeof event.id!=='string'||!event.id||typeof event.source!=='string'||!event.source){invalid.push({index,reason:'Missing stable id or source'});continue;}
  if(unique.has(event.id)){if(identity(unique.get(event.id))===identity(event))duplicates++;else conflicts.add(event.id);}else unique.set(event.id,event);
 }
 for(const event of unique.values()){
  if(conflicts.has(event.id))continue;
  if(event.kind==='notice'){ignored.push(event.id);continue;}
  if(event.kind==='interval'){
   const a=time(event.start),b=time(event.end);
   if(!stages.includes(event.stage)||!['active','wait','unknown'].includes(event.activity)||a===null||b===null||b<a||a<start||b>end){invalid.push({id:event.id,reason:'Incomplete, invalid or out-of-window interval'});continue;}
   intervals.push({...event,bounds:[a,b]});
  }else if(['job','cycle','manual'].includes(event.kind)){
   const at=time(event.at);if(at===null||at<start||at>end){invalid.push({id:event.id,reason:'Invalid point timestamp'});continue;}points.push(event);
  }else invalid.push({id:event.id,reason:'Unknown event kind'});
 }
 const active=intervals.filter(e=>e.activity==='active').map(e=>e.bounds),wait=intervals.filter(e=>e.activity==='wait').map(e=>e.bounds),activeMs=union(active),coveredMs=union([...active,...wait]),wallMs=end-start;
 const count=kind=>{const values=points.filter(e=>e.kind===kind);return {known:values.length,total:input.completeCounts?.[kind]===true&&!conflicts.size&&!invalid.length?values.length:null,sourceIds:values.map(e=>e.id)};};
 return {schema:1,inputIdentity:identity(input),window:input.window,wallMs,activeMs,waitOnlyMs:coveredMs-activeMs,activeWaitOverlapMs:activeMs+union(wait)-coveredMs,unknownMs:wallMs-coveredMs,unobservedMs:wallMs-union(intervals.map(e=>e.bounds)),
  stages:Object.fromEntries(stages.map(stage=>{const rows=intervals.filter(e=>e.stage===stage),known=rows.filter(e=>e.activity!=='unknown');return [stage,{state:rows.length?'observed':'unknown',elapsedMs:rows.length?union(rows.map(e=>e.bounds)):null,activeMs:known.length?union(known.filter(e=>e.activity==='active').map(e=>e.bounds)):null,waitMs:known.length?union(known.filter(e=>e.activity==='wait').map(e=>e.bounds)):null,sourceIds:rows.map(e=>e.id)}];})),
  counts:{jobs:count('job'),cycles:count('cycle'),manualInterventions:count('manual')},duplicates,conflicts:[...conflicts],invalid,ignoredNotices:ignored.length,
  limits:['Stage durations can overlap; do not sum them as elapsed time.','unknownMs is unclassified activity; unobservedMs is time without any recorded interval. Neither is inferred waiting.','Source references are declared provenance; this calculation does not authenticate their contents.','Known counts are lower bounds unless the input explicitly declares complete coverage.']};
}
module.exports={summarize,union,time};
