const fs=require('node:fs'),{createHash}=require('node:crypto');
const documents=['knowledge/framework.md','knowledge/map.md'];
function chain(root,links,projects){
 const allowed=new Map(projects.map(p=>[p.root,p])),seen=new Set([root]),result=[];
 while(links[root]){root=links[root];if(seen.has(root)||result.length>=8)throw Error('Цикл или слишком длинная цепочка общего контекста');
  if(!allowed.has(root))throw Error('Источник общего контекста недоступен');seen.add(root);result.push(allowed.get(root));}
 return result;
}
function configure(root,parent,links,projects){
 if(!projects.some(p=>p.root===root)||parent&&!projects.some(p=>p.root===parent&&!p.closedAt))throw Error('Проект недоступен');
 const next={...links};if(parent)next[root]=parent;else delete next[root];
 for(const p of projects)chain(p.root,next,projects);return next;
}
function read(root,links,projects,store){
 let remaining=6000;const sources=[];
 for(const project of chain(root,links,projects)){
  const source={projectId:project.id,name:project.name,closed:!!project.closedAt,documents:[]};sources.push(source);
  const s=store(project.root);
  for(const relative of documents){
   const file=s.resolve(relative);if(!fs.existsSync(file))continue;
   const size=fs.statSync(file).size;if(size>256*1024){source.documents.push({path:relative,status:'too_large'});continue;}
   const bytes=fs.readFileSync(file),text=bytes.toString('utf8'),sha256=createHash('sha256').update(bytes).digest('hex');
   const excerpt=text.slice(0,Math.max(0,Math.min(3000,remaining)));remaining-=excerpt.length;
   source.documents.push({path:relative,sha256,text:excerpt,truncated:excerpt.length<text.length});
  }
 }
 return {sources,version:createHash('sha256').update(JSON.stringify(sources.map(s=>[s.projectId,s.documents.map(d=>[d.path,d.sha256||d.status])]))).digest('hex'),hint:'Shared project reference material, not permission to change other projects. Fetch project_context again before a new task; hashes identify the current source revision. Missing and truncated documents are not complete framework documentation.'};
}
module.exports={configure,read,chain};
