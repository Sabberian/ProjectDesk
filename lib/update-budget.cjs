const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
const backups=require('./backups.cjs'),{profileFiles}=require('./update-files.cjs'),{assertAllocations}=require('./disk-space.cjs');
// Measure aggregate simultaneous allocations before the first project copy.
// The estimate never replaces per-copy free-space checks or payload verification.
function estimate({projects,home,backupRoot,profileDestination,nativeAllocations=[]},progress=()=>{}){
 fs.mkdirSync(backupRoot,{recursive:true});backups.safePath(backupRoot,'validation');const allocations=[],details=[],copies=backups.list(backupRoot);
 for(const project of projects){const inventory=backups.walk(project.root,{excludeTransient:true,includeWorkspaces:true,maxBytes:64*1024**3,maxFiles:500000}),files=inventory.files,previous=copies.find(p=>p.full&&p.projectId===project.id);let old=new Map(),canLink=false,reused=0,bytes=0,oldManifest=null,matching=0;
  if(previous){oldManifest=backups.validateManifest(previous.path);old=new Map(oldManifest.files.map(f=>[f.path,f]));const first=old.values().next().value;if(first){const probe=path.join(backupRoot,'.link-probe-'+randomUUID());try{fs.linkSync(backups.safePath(previous.path,'payload/'+first.path),probe);canLink=true;}catch{}finally{if(fs.existsSync(probe))fs.unlinkSync(probe);}}}
  let done=0;for(const file of files){const prior=old.get(file.path);if(prior?.size===file.size&&fs.existsSync(backups.safePath(previous.path,'payload/'+file.path))&&backups.digest(backups.safePath(project.root,file.path))===prior.hash){reused+=file.size;matching++;}else bytes+=file.size;if(++done%20===0||done===files.length)progress({phase:'budget',project:project.name,done,total:files.length});}
  const whole=previous&&previous.reason!=='automatic'&&oldManifest.files.length===files.length&&matching===files.length&&JSON.stringify([...(oldManifest.directories||[])].sort())===JSON.stringify([...inventory.directories].sort());if(!canLink&&!whole){bytes+=reused;reused=0;}
  allocations.push({label:project.id,path:backupRoot,bytes});details.push({projectId:project.id,bytes,reusedBytes:reused});
 }
 const profileBytes=profileFiles(home,{hash:false}).reduce((n,f)=>n+f.size,0);allocations.push({label:'profile',path:profileDestination,bytes:profileBytes},...nativeAllocations);return {measuredAt:new Date().toISOString(),projects:details,profileBytes,volumes:assertAllocations(allocations,{purpose:'подготовки обновления'})};
}
module.exports={estimate};
