'use strict';
// A test may report observations. They are never authority to run another command.
function check(args,schema){
 if(!schema||Object.keys(schema).some(k=>!['argv','measurements'].includes(k))||!Array.isArray(schema.argv)||schema.argv.length!==args.length)throw Error('Проверьте количество аргументов контракта');
 const argv=schema.argv.map((v,i)=>{
  if(typeof v==='string'&&args[i]===v)return v;
  if(v&&typeof v==='object'&&Object.keys(v).length===2&&Number.isSafeInteger(v.min)&&Number.isSafeInteger(v.max)&&
    /^(0|[1-9]\d*)$/.test(args[i])&&Number(args[i])>=v.min&&Number(args[i])<=v.max)return {min:v.min,max:v.max};
  throw Error('Аргумент №'+(i+1)+' не соответствует контракту. Команда не запускалась');
 });
 const rows=schema.measurements===undefined?[]:schema.measurements,seen=new Set();
 if(!Array.isArray(rows)||rows.length>64)throw Error('Ожидается список измерений');
 const measurements=rows.map(row=>{
  if(typeof row?.id!=='string'||!/^[a-zA-Z][\w.-]{0,63}$/.test(row.id)||seen.has(row.id)||Object.keys(row).length!==3||
    !Number.isSafeInteger(row.expected)||typeof row.unit!=='string'||!/^[a-zA-Z][\w.-]{0,31}$/.test(row.unit))throw Error('Неверные измерения или единицы');
  seen.add(row.id);
  return {id:row.id,unit:row.unit,expected:row.expected};
 });
 return {argv,measurements};
}
function assess(contract,log){
 const found=new Map();
 for(const line of log.split(/\r?\n/)){
  if(!line.startsWith('PD_MEASURE '))continue;
  const row=JSON.parse(line.slice(11));
  if(!row||found.has(row.id)||!Number.isSafeInteger(row.value)||typeof row.unit!=='string'||!contract.measurements.some(m=>m.id===row.id))throw Error('Неоднозначный результат измерения');
  found.set(row.id,row);
 }
 return contract.measurements.map(m=>{
  const r=found.get(m.id);
  return {...m,actual:r?.value??null,actualUnit:r?.unit?.slice(0,32)??null,status:!r?'missing':r.unit!==m.unit?'unit':r.value!==m.expected?'value':'passed'};
 });
}
module.exports={check,assess};
