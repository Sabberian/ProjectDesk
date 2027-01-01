const flags=Object.freeze(['shell_tool','apps','plugins','remote_plugin','computer_use','browser_use','browser_use_external','browser_use_full_cdp_access','browser_annotation_api','in_app_browser','hooks','multi_agent','multi_agent_v2','skill_mcp_dependency_install','image_generation','js_repl']);
const features=()=>Object.fromEntries(flags.map(name=>[name,false]));
function safeNotePath(value){return typeof value==='string'&&!/[\\:<>"|?*\x00-\x1f]/.test(value)&&value===require('node:path').posix.normalize(value)&&value.split('/').every(part=>part&&!/[. ]$/.test(part)&&! /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(part));}
function documentary(task){
 if(task.execution?.authority!=='documentary')return false;
 const prefix='notes/tasks/'+task.id,paths=task.execution.writePaths;
 if(!/^[a-f0-9-]{36}$/.test(task.id)||!Array.isArray(paths)||paths.some(p=>!safeNotePath(p)||(p!==prefix&&!p.startsWith(prefix+'/')))||task.execution.gpuMemoryMB||task.execution.exclusive?.length||task.type?.startsWith('review:')||task.type==='conflict-resolution')throw Error('Документальная задача может записывать только собственные заметки без ресурсов сборки');
 return true;
}
function launchArgs(){return flags.flatMap(name=>['-c','features.'+name+'=false']);}
function verifyConfig(config){if(flags.some(name=>config?.features?.[name]!==false))throw Error('Codex не подтвердил ограничения документальной задачи; запуск запрещён');}
function constrain(config,native){
 const project=config.mcp_servers.project_desk;
 config.mcp_servers={...Object.fromEntries(Object.keys(native).map(name=>[name,{enabled:false}])),project_desk:project};
 config.features={...config.features,...features()};config.web_search='disabled';
 project.env.PROJECT_DESK_ROLE='worker:documentary';
 return config;
}
const bridgeActions=new Set(['sharedContext','codebaseContext','agentMutation','pipelineState','specRead','teamHistory','decisionRequest']);
function assertBridge(action){if(!bridgeActions.has(action))throw Error('Документальные полномочия не разрешают эту операцию');}
function assertMutation(tool,args,task){
 if(!documentary(task))return;
 if(!['document_write','task_save','task_comment','checkpoint_save'].includes(tool))throw Error('Документальная задача сохраняет только заметки, статус и контрольную точку');
 if(tool==='document_write'){
  const prefix='notes/tasks/'+task.id;
  if(!safeNotePath(args.path)||!args.path.startsWith(prefix+'/')||!/\.(md|txt|json)$/i.test(args.path))throw Error('Документ записывается только в заметки назначенной задачи');
 }
}
module.exports={documentary,launchArgs,verifyConfig,constrain,assertBridge,assertMutation,features};

module.exports.constrainStatic=function(config,native){
 const project=config.mcp_servers.project_desk;
 config.mcp_servers={...Object.fromEntries(Object.keys(native).map(name=>[name,{enabled:false}])),project_desk:project};
 config.features={...config.features,...features()};config.web_search='disabled';
 project.env.PROJECT_DESK_ROLE='worker:static';
};
module.exports.staticAction=action=>{
 if(['agentLocal','run','unityOpen','demoStatus','list'].includes(action))throw Error('Только статическое исправление без запуска команд');
};
