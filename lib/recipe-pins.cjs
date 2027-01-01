'use strict';
const fs=require('node:fs'),path=require('node:path');
const {hash,executable}=require('./runner-receipts.cjs');
function indices(recipe){
 const list=[-1];
 for(const [index,value] of recipe.args.entries()){
  if(path.isAbsolute(value))list.push(index);
 }
 if(list.length>24)throw Error('Слишком много внешних инструментов');
 return list;
}
function validate(recipe,pins){
 const slots=indices(recipe);
 if(!Array.isArray(pins)||pins.length!==slots.length||pins.some((pin,i)=>pin?.index!==slots[i]||
    typeof pin.sha256!=='string'||!/^[a-f0-9]{64}$/.test(pin.sha256)))throw Error('Проверьте зарегистрированные инструменты рецепта');
 return pins.map(({index,sha256})=>({index,sha256}));
}
function label(index){return index<0?'программа':'аргумент №'+(index+1);}
function observe(recipe,index,node){
 const value=index<0?(recipe.command==='$node'?node:recipe.command):recipe.args[index];
 try{
  if(!path.isAbsolute(value)||process.platform==='win32'&&!/^[a-z]:[\\/][^:]*$/i.test(value))throw Error();
  const stat=fs.lstatSync(value);
  if(!stat.isFile()||stat.size>256*1024*1024||fs.realpathSync.native(value).toLowerCase()!==path.resolve(value).toLowerCase())throw Error();
  return {index,sha256:executable(value).sha256};
 }catch{throw Error('Нужен доступный локальный файл до 256 МиБ, '+label(index));}
}
function register(recipe,node){return indices(recipe).map(index=>observe(recipe,index,node));}
function status(recipe,node){
 if(!recipe.toolPins)return undefined;
 const report={recipeId:recipe.id,version:hash(recipe),checkedAt:new Date().toISOString(),status:'verified'};
 try{
  const pins=validate(recipe,recipe.toolPins);
  for(const pin of pins){
   const current=observe(recipe,pin.index,node);
   if(pin.sha256!==current.sha256)return {...report,status:'changed',slot:label(pin.index),expected:pin.sha256,actual:current.sha256};
  }
  return {...report,sha256:hash(pins)};
 }catch(e){return {...report,status:'unavailable',reason:e.message};}
}
function verify(recipe,node){
 const result=status(recipe,node);
 if(result&&result.status!=='verified')throw Error(result.reason||'Изменился инструмент, '+result.slot+': '+result.expected+' → '+result.actual);
 return result;
}
module.exports={register,validate,verify,status};
