'use strict';
const {createHash}=require('node:crypto');
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const key=s=>typeof s==='string'&&/^[a-zA-Z0-9._:-]{1,100}$/.test(s);
const valid=s=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s);
// Plan only. Project files are untrusted observations, never grants or signed proofs.
function plan(store,{scenarios}){
 if(!Array.isArray(scenarios)||scenarios.length<1||scenarios.length>100)throw Error('Нужно от 1 до 100 сценариев');
 const budget={count:64,bytes:134217728n};
 const byId=new Map(),seen=new Set(),results=new Map();
 for(const x of scenarios){
  if(!key(x?.id)||byId.has(x.id))throw Error('Идентификаторы сценариев должны быть уникальными');
  byId.set(x.id,x);
 }
 function visit(id){
  if(results.has(id))return results.get(id);
  const x=byId.get(id);
  const done=(status,reason,data={})=>{const row={id,status,reason,...data};results.set(id,row);return row;};
  if(seen.has(id))return done('blocked','cycle');
  seen.add(id);
  const needs=x.needs??[];
  if(!Array.isArray(needs)||needs.length>100||new Set(needs).size!==needs.length||needs.some(k=>!byId.has(k)))return done('blocked','dependency');
  if(!valid(x.input)||!valid(x.profile)||!key(x.test))return done('blocked','configuration');
  const deps=needs.slice().sort().map(visit);
  if(results.has(id))return results.get(id);
  const waiting=deps.filter(d=>d.status!=='recorded').map(d=>d.id);
  if(waiting.length)return done('blocked','prerequisite',{waiting});
  const base=[id,x.test,x.profile,x.input,deps.map(d=>[d.id,d.evidence])];
  const scope=x.policy===undefined?hash([1,...base]):hash([2,...base,x.policy]);
  if(x.record===undefined)return done('ready','new',{scope});
  try{
   if(typeof x.record!=='string'||!/^files\/.+\.json$/.test(x.record))throw Error();
   const record=store.readChunk(x.record,0,12000);
   if(record.truncated||record.nextOffset!==null||!valid(record.hash))throw Error();
   const r=JSON.parse(record.text);
   if(r.id!==id||r.scope!==scope||x.policy?.lifecycle&&r.trace?.inputs!==x.input)return done('review','input-changed',{scope});
   if(r.format!==undefined||x.policy!==undefined){
    const detail=require('./scenario-result.cjs').inspect(r,x.policy);
    const data={scope,evidence:record.hash,detail};
    if(!detail.committed)return done('review',detail.reason,data);
    if(detail.snapshot!==x.currentSnapshot)return done('review','snapshot-changed',{scope,evidence:record.hash,detail:{...detail,committed:false,reason:'snapshot-changed',next:'recover-snapshot'}});
    if(x.policy?.lifecycle&&!require('./scenario-snapshot.cjs').matches(store,x.policy.lifecycle.files,r.save.parts,budget))
     return done('review','snapshot-unavailable',{scope,evidence:record.hash,detail:{...detail,committed:false,reason:'snapshot-unavailable',next:'recover-snapshot'}});
    return done('recorded','matching-report',data);
   }
   if(!['pass','failed','partial','blocked'].includes(r.verdict)||!valid(r.snapshot))throw Error();
   const data={scope,evidence:record.hash,verdict:r.verdict};
   if(r.verdict!=='pass'||r.committed!==true)return done('review','reconcile-before-retry',data);
   return done('recorded','matching-report',data);
  }catch{return done('review','unknown-outcome',{scope});}
 }
 for(const id of byId.keys())visit(id);
 const groups=new Map();
 for(const row of results.values())if(row.status==='ready'){
  const profile=byId.get(row.id).profile;
  if(!groups.has(profile))groups.set(profile,[]);
  groups.get(profile).push(row.id);
 }
 return {advisoryOnly:true,scenarios:[...results.values()],batches:[...groups].map(([profile,ids])=>({profile,ids}))};
}
module.exports={plan};
