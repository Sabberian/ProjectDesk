const fs=require('node:fs');
const {safePath}=require('./backups.cjs');
// Bump either epoch whenever an older application cannot read data written by
// this release. Unknown contracts always retain full project checkpoints.
const CURRENT=Object.freeze({schema:1,project:1,profile:1,migration:'none',rollback:'keep-current-data'});
function valid(value){return !!value&&typeof value==='object'&&Object.keys(value).length===Object.keys(CURRENT).length&&Object.keys(CURRENT).every(key=>value[key]===CURRENT[key]);}
function compatible(value){return valid(value);}
function projects(registry){return registry.map(project=>{const file=safePath(project.root,'project.json'),stat=fs.statSync(file);if(stat.size>1024*1024)throw Error('Слишком большой паспорт проекта');const data=JSON.parse(fs.readFileSync(file));if(data.id!==project.id||data.version!==CURRENT.project)throw Error('Совместимость формата проекта не подтверждена');return {originalRoot:project.root,projectId:data.id,version:data.version};});}
function verifyContract(job){if(!valid(job.compatibility)||!valid(job.baselineCompatibility))throw Error('Совместимость обновления или отката не подтверждена');if(!Array.isArray(job.preservedProjects)||!Array.isArray(job.projects)||job.projects.length)throw Error('Неверный план сохранения проектов');}
function verify(job){if(job.dataMode!=='application')return;verifyContract(job);projects(job.preservedProjects.map(p=>({root:p.originalRoot,id:p.projectId})));}
module.exports={CURRENT,compatible,projects,verify,verifyContract};
