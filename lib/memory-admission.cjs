'use strict';
function bounds(totalMB){
  if(!Number.isSafeInteger(totalMB)||totalMB<1000)throw Error('Не удалось определить объём памяти');
  return {min:500,max:totalMB-500};
}
function validate(value,totalMB){
  const {min,max}=bounds(totalMB);
  if(!Number.isSafeInteger(value)||value<min||value>max)throw Error('Порог памяти должен быть от '+min+' до '+max+' МиБ');
  return value;
}
function status(snapshot,value){
  const {freeMB,totalMB}=snapshot,{min,max}=bounds(totalMB);
  const floorMB=Number.isSafeInteger(value)?Math.min(max,Math.max(min,value)):min;
  return {min,max,freeMB,totalMB,floorMB,reserveMB:1024};
}
function requirement(floorMB,requestedMB,reservedMB){
  return Math.max(floorMB??500,1024+requestedMB+reservedMB);
}
module.exports={validate,status,requirement};

module.exports.forecast=function({stableMB,commitMB},requiredMB,peak){
 if(stableMB<requiredMB+64)return 'Ждём устойчивого запаса памяти. Минимум последних замеров '+stableMB+' МиБ, цель '+(requiredMB+64)+' МиБ с буфером запуска 64 МиБ. Независимые лёгкие задачи доступны.';
 if(commitMB===null)return 'Проверяем запас памяти фиксации Windows перед запуском.';
 if(commitMB!==undefined&&commitMB<peak+1024)return 'Недостаточно памяти фиксации Windows. Доступно '+commitMB+' МиБ, нужно '+(peak+1024)+' МиБ.';
 return null;
};

function category(plan){
 return plan.gpuMemoryMB?'gpu':plan.exclusive.includes('game-test')||plan.exclusive.includes('game')?'game':plan.environment||'build';
}
// Observed system pressure, not worker RSS. Only increase estimates on repeated samples.
function peak(plan,history){
 const series=history.filter(j=>j.status==='done'&&j.plan&&j.pressureClass===category(plan)&&Number.isSafeInteger(j.pressureMB)&&j.pressureMB>=0).slice(-9).map(j=>j.pressureMB).sort((a,b)=>a-b);
 return series.length<3?plan.memoryMB:Math.max(plan.memoryMB,series[Math.floor(series.length/2)]);
}
module.exports.category=category;
module.exports.peak=peak;

// Shared queue reservations in MiB. A zero budget disables only this additional limit.
function reserved(rows){
 return rows.reduce((sum,{job})=>sum+Math.max(job.plan.memoryMB,job.reservedPeakMB||0),0);
}
function budget(value,totalMB){
 if(value===0)return 0;
 if(!Number.isSafeInteger(value)||value<128||value>totalMB)throw Error('Укажите бюджет исполнителей от 128 до '+totalMB+' МиБ');
 return value;
}
module.exports.reserved=reserved;
module.exports.budget=budget;
