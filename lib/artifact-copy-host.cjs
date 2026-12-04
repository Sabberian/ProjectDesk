'use strict';
const path=require('node:path');
const P=require('./artifact-copy-paths.cjs');
const {sha}=require('./artifact-copy-commit.cjs');
const {artifactCopy}=require('./artifact-copy.cjs');
function run(s,data,host){
  const root=s.root;
  const getContext=()=>{
    host.assertProjectOpen(root);host.backups.assertWritable(root);
    if(typeof data.session!=='string'||host.copySession!==data.session)P.fail('host_session_required');
    const info=host.sessionInfo(data.session),id=info.workerId;
    if(info.root!==root||!id||data.session!==host.sessionKey(root,id))P.fail('session_binding');
    const agent=host.agents.get(data.session);
    if(!agent||!(agent.busy||agent.starting)||agent.stopRequested||agent.resetting)P.fail('inactive_session');
    const job=host.orchestration.job(root,id);
    if(!job||job.id!==id||!job.plan||!['running','starting'].includes(job.status)||
      job.reviewId||job.followUp||!job.workId)P.fail('inactive_assignment');
    const state=host.pipeline.snapshot(root),work=host.pipeline.work(root,job.workId);
    if(state.suspended||work.status!=='active'||work.kind!=='code'||
      state.decisions.some(d=>d.workId===job.workId))P.fail('work_not_active');
    host.pipeline.assertApproved(root,job.workId);
    const goal=host.workspaces?.goal(root,job.workId),mapped=host.workspaces?.info(root,job);
    if(!goal||goal.archivedAt||goal.status==='integrated'||!mapped||!job.workspacePath||
      !job.workspaceBase||!P.same(mapped.path,job.workspacePath)||P.same(mapped.path,goal.path))P.fail('managed_mapping_required');
    const expected=path.join(path.dirname(goal.repo),'w',job.id.replaceAll('-','').slice(0,20));
    if(!P.same(mapped.path,expected))P.fail('stale_mapping');
    const a=data.args||{};
    const overlap=(p,q)=>P.covered(p,[q])||P.covered(q,[p]);
    for(const running of host.orchestration.running()){
      if(running.root!==root||running.job.id===id)continue;
      const other=running.job.plan;
      if(!other)P.fail('unplanned_competing_worker');
      if((other.writePaths||[]).some(p=>overlap(a.sourcePath,p)||overlap(a.path,p))||
        (other.readPaths||[]).some(p=>overlap(a.path,p)))P.fail('competing_assignment');
    }
    const mappedStore=require('./workspaces.cjs').mapStore(s,mapped);
    return {originalRoot:root,workerRoot:mapped.path,workerId:id,workId:job.workId,
      mappingId:sha(JSON.stringify([job.workId,id,mapped.path,job.workspaceBase,goal.paths])),
      active:true,approved:true,readPaths:job.plan.readPaths,writePaths:job.plan.writePaths,
      goalPaths:goal.paths,resolveMapped:p=>mappedStore.resolve(p)};
  };
  return artifactCopy(data.args,data,getContext);
}
module.exports={run};
