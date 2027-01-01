'use strict';
// Compare anonymised matched trials. Include the whole session, not only audit text.
function compare(rows){
 if(!Array.isArray(rows)||!rows.length)throw Error('Нужны парные результаты');
 const ids=new Set();
 let control=0,monitored=0,controlTime=0,monitoredTime=0,quality=true;
 for(const {scenario,baseline,trial} of rows){
  if(typeof scenario!=='string'||!scenario.trim()||ids.has(scenario))throw Error('Повтор или пропуск сценария');
  ids.add(scenario);
  for(const entry of [baseline,trial]){
   if(!entry||!Number.isSafeInteger(entry.tokens)||entry.tokens<1||
      !Number.isSafeInteger(entry.ms)||entry.ms<1||typeof entry.accepted!=='boolean'||
      !Number.isSafeInteger(entry.defects)||entry.defects<0||
      typeof entry.model!=='string'||!entry.model||typeof entry.inputHash!=='string'||!/^[a-f0-9]{64}$/.test(entry.inputHash))
    throw Error('Нет измерения или контроля качества');
  }
  if(baseline.model!==trial.model||baseline.inputHash!==trial.inputHash)throw Error('Разные модели или входные данные');
  quality=quality&&baseline.accepted&&trial.accepted&&trial.defects<=baseline.defects;
  control+=baseline.tokens;monitored+=trial.tokens;controlTime+=baseline.ms;monitoredTime+=trial.ms;
 }
 const saved=1-monitored/control;
 return {pairs:rows.length,control,monitored,savedPercent:Math.round(saved*10000)/100,timeDeltaMs:monitoredTime-controlTime,quality,targetMet:quality&&saved>=0.15};
}
if(require.main===module)console.log(JSON.stringify(compare(JSON.parse(require('node:fs').readFileSync(process.argv[2],'utf8')))));
module.exports={compare};
