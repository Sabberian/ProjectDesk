'use strict';
// A matching reference is a pointer for reviewers, not a verdict.
const refs=line=>[...line.matchAll(/\b(FR|AC|NEG|NFR|SC|TC)[-_ ]?(\d{1,5})\b/gi)].map(m=>m[1].toUpperCase()+Number(m[2]));
function mapCriteria(sources,reports,files=[]){
 const expected=new Map(),index=new Map(files.map(f=>[f.path,f.sha256])),warnings=[];
 for(const doc of sources)for(const [i,line] of doc.text.split(/\r?\n/).entries()){
  const keys=refs(line);
  if(!keys.length&&/^\s*(?:[-*]\s*)?(?:negative(?: test| scenario)?|негативн(?:ый сценарий|ая проверка)|отрицательн(?:ый сценарий|ая проверка))\s*:/i.test(line))keys.push(line.trim().slice(0,120));
  for(const key of keys)if(!expected.has(key))expected.set(key,{key,source:doc.path,line:i+1,status:'missing'});
 }
 for(const doc of reports)for(const [i,line] of doc.text.split(/\r?\n/).entries()){
  const ids=refs(line),links=[];
  for(const m of line.matchAll(/(?:^|[\s`(])(files\/[^\s`|)]+)(?:[\s`|]+(?:sha-?256[:= ]*)?([a-f0-9]{64})\b)?/gi)){
   const actual=index.get(m[1]),reason=!actual?'not-in-scope':m[2]&&actual!==m[2].toLowerCase()?'stale-hash':null;
   if(reason){links.push(reason);if(warnings.length<30)warnings.push({path:m[1].slice(0,250),reason,report:doc.path,line:i+1});}
  }
  if(!ids.length&&expected.has(line.trim().slice(0,120)))ids.push(line.trim().slice(0,120));
  for(const key of ids){
   const row=expected.get(key);if(!row)continue;
   const pending=/нет доказательств|не проверен|отложен|не запускал|blocked|pending|missing|нет подтверждения/i.test(line);
   row.status=links[0]||(pending?(/runtime|запуск|игр[еуы]|исполнен/i.test(line)?'runtime-pending':'unverified'):'referenced');
   row.report=doc.path;row.reportLine=i+1;
  }
 }
 const rows=[...expected.values()].sort((a,b)=>Number(a.status==='referenced')-Number(b.status==='referenced'));
 return {advisoryOnly:true,criteria:rows.slice(0,80),total:rows.length,truncated:rows.length>80,warnings};
}
function preflight(kit,host,work,plan,files){
 const unreadable=[];
 function read(key){try{return kit.read(host,work,key);}catch{unreadable.push(key);return {path:key,text:''};}}
 const sources=[read('spec.md'),read('plan.md'),{path:'review_plan',text:plan.criteria}];
 return {...mapCriteria(sources,[read('report.md')],files),unreadable};
}
module.exports={mapCriteria,preflight};
