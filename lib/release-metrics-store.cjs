const fs=require('node:fs'),path=require('node:path');
const {atomic,json}=require('./store.cjs'),{digest}=require('./backups.cjs'),M=require('./operation-metrics.cjs');
class ReleaseMetricsStore{
 constructor(home){this.file=path.join(home,'release-metrics','builds.json');}
 records(){if(!fs.existsSync(this.file))return [];if(fs.statSync(this.file).size>1024*1024)throw Error('Release metrics index exceeds limit');const rows=json(this.file,[]);if(!Array.isArray(rows)||rows.length>200)throw Error('Invalid bounded release metrics index');return rows;}
 record(store,job,receipt){
  if(!['completed','failed','cancelled'].includes(job.status)||!job.finishedAt)return;
  const record=M.buildRecord(job,receipt);
  if(job.status==='completed'&&job.artifacts){
   const file=store.resolve(job.artifacts+'/candidate.json');
   if(fs.existsSync(file)&&fs.statSync(file).size<=16384){const value=json(file);if(/^ProjectDesk-Setup-\d+\.\d+\.\d+\.exe$/.test(value?.installer)&&/^[a-f0-9]{64}$/.test(value?.installerSha256)){const installer=store.resolve(job.artifacts+'/'+value.installer);if(fs.statSync(installer).size<=512*1024**2&&digest(installer)===value.installerSha256)record.installerSha256=value.installerSha256;}}
  }
  const records=this.records().filter(r=>r.id!==record.id);records.push(record);atomic(this.file,records.slice(-200));
 }
 cycles(jobs){const records=this.records();return jobs.map(job=>this.cycle(job,records));}
 cycle(job,records=null){const sha=job.installer?.sha256,{time}=require('./release-metrics.cjs'),created=time(job.createdAt);const matches=/^[a-f0-9]{64}$/.test(sha||'')&&created!==null?(records||this.records()).filter(r=>r.installerSha256===sha&&time(r.finishedAt)!==null&&time(r.finishedAt)<=created):[];return M.snapshot({update:job,build:matches.length===1?matches[0]:null,association:matches.length===1?'installer-sha256':matches.length?'ambiguous':'none'});}
}
module.exports={ReleaseMetricsStore};
