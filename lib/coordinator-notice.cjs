const {createHash}=require('node:crypto'),{atomic,json}=require('./store.cjs');
function publish(store,enqueue,{project,works,decisions,jobs,summary}){
 const state={works:works.map(w=>({id:w.id,status:w.status,phase:w.phase,summary:w.summary||''})),decisions:decisions.map(d=>({id:d.id,kind:d.kind,status:d.status})),jobs:jobs.map(j=>({id:j.id,status:j.status,reason:j.reason||null}))};
 const fingerprint=createHash('sha256').update(JSON.stringify(state)).digest('hex'),file=store.resolve('.orchestrator/coordinator-notice.json'),previous=json(file,{});
 if(previous.fingerprint===fingerprint)return false;
 const sequence=(previous.sequence||0)+1;
 enqueue({id:'project-state-'+project.id+'-'+sequence+'-'+fingerprint,kind:'project_report',text:JSON.stringify({project:project.name,projectId:project.id,summary:String(summary||'').slice(-8000),...state})});
 atomic(file,{fingerprint,sequence});return true;
}
module.exports={publish};
