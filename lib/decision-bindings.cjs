const {createHash}=require('node:crypto');
function stable(value){if(Array.isArray(value))return value.map(stable);if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(key=>[key,stable(value[key])]));return value;}
function proposal(pipeline,root,input,cache){
 if(input.technicalScope===undefined)return null;
 if((input.kind||'question')!=='question'||!input.workId||typeof input.technicalScope!=='string'||!input.technicalScope.trim()||input.technicalScope.length>2000)throw Error('Делегирование доступно только техническому вопросу в конкретном направлении');
 const work=pipeline.work(root,input.workId);
 let facts=cache?.works.get(work.id);if(!facts){const tasks=(cache?.tasks||pipeline.store(root).taskSummaries({context:true})).filter(t=>t.workId===work.id&&!t.type?.startsWith('review:')).map(t=>({id:t.id,scopeHash:t.scopeHash,execution:t.execution,dependsOn:t.dependsOn||[]})).sort((a,b)=>a.id.localeCompare(b.id));facts={goal:work.goal,kind:work.kind,specHash:pipeline.specHash(root,work)||null,tasks};cache?.works.set(work.id,facts);}
 const scope={kind:'technical-choice',description:input.technicalScope.trim(),workId:work.id,taskId:input.taskId||null};
 const fingerprint=createHash('sha256').update(JSON.stringify(stable({scope,...facts}))).digest('hex');
 return {scope,fingerprint,excluded:['plan-approval','permission','build','install','host-effects']};
}
function matches(grant,binding){return !!binding&&!grant.revokedAt&&grant.fingerprint===binding.fingerprint;}
function requested(response){return response.action==='delegate'||Object.values(response.answers||{}).some(text=>['реши без моего вмешательства','реши самостоятельно','выбери самостоятельно'].includes(String(text).trim().toLocaleLowerCase('ru').replace(/[.!]+$/,'')));}
module.exports={proposal,matches,requested};
