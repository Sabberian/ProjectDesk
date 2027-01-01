'use strict';
function copyBlock(state,work){
  if(state.suspended)return 'project_suspended';
  if(work.status!=='active')return 'work_not_active';
  if(work.kind!=='code')return 'managed_code_work_required';
  if(state.decisions.some(d=>d.workId===work.id))return 'pending_work_decision';
  return null;
}
function preflight(state,recipes,mode,currentWork){
  const active=recipes.filter(r=>r.active);
  return {mode,shell:'unverified',ownerOnly:active.filter(r=>!r.agentAllowed).length,
    agentRecipes:active.filter(r=>r.agentAllowed).map(r=>r.id),requiresExclusive:['asset-pipeline'],
    copy:state.works.filter(w=>!['done','cancelled'].includes(w.status)).map(w=>({
      // The snapshot can display waiting_user for a dependency. Compare the
      // authoritative work exactly as the managed copy host does.
      workId:w.id,blockedBy:copyBlock(state,currentWork?currentWork(w.id):w),requiresManagedWorkspace:true
    }))};
}
module.exports={copyBlock,preflight};
