const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {Store,atomic}=require('../lib/store.cjs'),{SearchService}=require('../lib/search-service.cjs');
const work=path.resolve(__dirname,'../.work'),root=path.join(work,'search-large-'+randomUUID().slice(0,8)),s=new Store(root);s.create('Большой тестовый проект');
for(let group=0;group<30;group++){const dir=s.resolve('files/group-'+group);fs.mkdirSync(dir,{recursive:true});for(let n=0;n<100;n++)fs.writeFileSync(path.join(dir,'source-'+n+'.txt'),`Группа ${group}, файл ${n}\n`+'обычный текст проекта '.repeat(40)+(group===29&&n===99?'\nunique-benchmark-evidence':''));}
for(let n=0;n<500;n++)atomic(s.resolve(`tasks/task-${n}.json`),{id:'task-'+n,title:'Задача '+n,description:'Описание '.repeat(100),comments:[{text:'Комментарий '+n}],status:'planned',priority:'normal',type:'task',revision:1});
(async()=>{const service=new SearchService();let ticks=0;const timer=setInterval(()=>ticks++,5);try{
  const cold=await service.run(root,'unique-benchmark-evidence');assert.equal(cold.total,1);assert.ok(cold.scanned>=3500);const ticksDuringCold=ticks;assert.ok(ticksDuringCold>0);
  const warm=await service.run(root,'unique-benchmark-evidence');assert.equal(warm.total,1);assert.equal(warm.index.read,0);assert.ok(warm.index.reused>=3500);
  const target=s.resolve('files/group-29/source-99.txt');fs.writeFileSync(target,'new-benchmark-evidence');const update=await service.run(root,'new-benchmark-evidence');assert.equal(update.total,1);assert.equal(update.index.read,1);
  const report={root,files:3000,tasks:500,scanned:cold.scanned,cold:cold.index,warm:warm.index,oneFileUpdate:update.index,eventLoopTicksDuringCold:ticksDuringCold};atomic(path.join(work,'search-benchmark.json'),report);console.log(JSON.stringify(report,null,2));
}finally{clearInterval(timer);service.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
