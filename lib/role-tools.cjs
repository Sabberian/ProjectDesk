const reads=['scenario_plan','migration_check','project_context','task_read','file_read','file_list','document_list','project_search','artifact_read','global_skill_list','global_skill_read','brief_list','context_pack','memory_list','work_state','spec_read','team_history','review_state','unity_project_status'];
function allowed(role){
 if(!role||['supervisor','coordinator'].includes(role))return null;
 if(role==='worker:documentary')return new Set(['archive_read',...reads.filter(name=>name!=='unity_project_status'),'task_save','task_comment','document_write','checkpoint_save','decision_request']);
 if(role==='worker:static')return new Set([...allowed('worker')].filter(k=>!['source_list','source_read','agent_local','demo_task_status','unity_project_open','unity_project_status','build_run','build_recipes'].includes(k)));
 if(role==='worker')return new Set([...reads,'source_list','source_read','artifact_patch','agent_local','demo_task_status','task_save','task_comment','spec_write','document_write','artifact_write','artifact_copy','file_delete_request','memory_save','brief_save','checkpoint_save','decision_request','build_recipes','build_run','unity_project_open']);
 if(role.startsWith('reviewer:'))return new Set([...reads,'artifact_write','checkpoint_save','decision_request','review_submit','review_withdraw',...(['reviewer:integration','reviewer:domain'].includes(role)?['build_recipes','build_run','unity_project_open']:[])]);
 throw Error('Неизвестная роль агента');
}
function supervisorOnly(name,role){if(name==='review_withdraw')return !!role?.startsWith('reviewer:');return !['workspace_recover','workspace_prepare_input','workspace_diff'].includes(name)||role==='supervisor';}
function assignment(task){
 const text=task.description||'', role=task.execution?.authority==='documentary'?'worker:documentary':'worker';
 const tools=allowed(role),required=new Set();
 for(const [,names]of text.matchAll(/^\s*(?:requiredTools|обязательные инструменты)\s*:\s*([^\r\n]+)/gim))
  for(const name of names.split(/[,\s]+/).filter(Boolean))required.add(name);
 if(/\bworkspace_diff\b/.test(text))required.add('workspace_diff');
 const delegated=[];
 for(const name of required){
  if(tools.has(name)&&supervisorOnly(name,role))continue;
  if(role==='worker'&&name==='workspace_diff'){delegated.push(name);continue;}
  throw Error(task.id+' — '+name+' недоступен роли '+role+'. Выделите шаг для подходящей роли до назначения.');
 }
 return delegated;
}
// The null allowlist for coordinator/supervisor is NOT a source capability.
function sourceAllowed(role,name,{worker=false,admin=false}={}) {
 if(!['source_list','source_read','source_configure','source_revoke'].includes(name))return true;
 if(['source_list','source_read'].includes(name))return role==='worker'&&worker;
 return role==='coordinator'&&admin;
}
module.exports={allowed,sourceAllowed,supervisorOnly,assignment};
