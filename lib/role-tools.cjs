const reads=['project_context','task_read','file_read','file_list','document_list','project_search','artifact_read','global_skill_list','global_skill_read','brief_list','context_pack','memory_list','work_state','spec_read','team_history','review_state','unity_project_status'];
function allowed(role){
 if(!role||['supervisor','coordinator'].includes(role))return null;
 if(role==='worker:documentary')return new Set([...reads.filter(name=>name!=='unity_project_status'),'task_save','task_comment','document_write','checkpoint_save','decision_request']);
 if(role==='worker')return new Set([...reads,'demo_task_status','task_save','task_comment','spec_write','document_write','artifact_write','artifact_copy','file_delete_request','memory_save','brief_save','checkpoint_save','decision_request','build_recipes','build_run','unity_project_open']);
 if(role.startsWith('reviewer:'))return new Set([...reads,'artifact_write','checkpoint_save','decision_request','review_submit',...(['reviewer:integration','reviewer:domain'].includes(role)?['build_recipes','build_run','unity_project_open']:[])]);
 throw Error('Неизвестная роль агента');
}
module.exports={allowed};
