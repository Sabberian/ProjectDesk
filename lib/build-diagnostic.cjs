'use strict';
// Preserve the raw local record. Extract only bounded observations for a failed
// command, never an exit status, receipt or success from subprocess text.
function summary(message){
 if(typeof message!=='string'||message.length<1200)return null;
 const lines=message.slice(-512000).split(/\r?\n/);
 const notes=[];
 if(message.startsWith('exec failed: sandbox error: sandbox denied exec error, exit code: ')){
  const counts=lines.filter(x=>/^ℹ (tests|pass|fail|skipped|cancelled) \d+$/.test(x)).slice(-5);
  if(counts.length)notes.push('Вывод тестов — '+counts.map(x=>x.slice(2)).join(', '));
  if(lines.some(x=>x.includes('ENOENT')&&x.includes('.work')))notes.push('Нет временной папки .work');
  if(lines.some(x=>x.includes('spawnSync python EPERM')))notes.push('Python не запустился (EPERM)');
  if(lines.some(x=>x.includes('SeSecurityPrivilege')))notes.push('Недоступна операция с правами Windows');
  if(lines.some(x=>x.includes('Конфликт независимых изменений')))notes.push('Конфликт восстановления изменений');
  if(counts.length)notes.push('Проверьте журнал до повтора');
 }
 return notes.length?notes.join(' · '):message.slice(0,480)+'…';
}
function forAgent(job){
 if(job.status!=='failed')return job;
 const detail=summary(job.error);
 if(!detail)return job;
 return {...job,error:detail,errorTruncated:true,errorLength:job.error.length,fullError:'Project Desk · Инструменты · Последние запуски · '+job.id};
}
module.exports={summary,forAgent};
