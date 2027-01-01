'use strict';
const {isDeepStrictEqual:equal}=require('node:util');
const {createHash}=require('node:crypto');
const record=o=>o&&Object.getPrototypeOf(o)===Object.prototype;
const hash=o=>createHash('sha256').update(JSON.stringify(o)).digest('hex');
function checkSnapshot({before,after,allow}){
 if(!record(before)||!record(after)||!Array.isArray(allow)||allow.length>128)throw Error('Нужны два снимка и явный список разрешённых добавлений');
 for(const s of [before,after]){
  if(!record(s.strict)||!record(s.inventory)||!Array.isArray(s.research)||Object.keys(s).length!==3||
     !Object.keys(s.strict).length||s.research.some(x=>typeof x!=='string'||!x)||new Set(s.research).size!==s.research.length)
   throw Error('Некорректный снимок');
  for(const [slot,v] of Object.entries(s.inventory))if(!/^-?\d{1,5}$/.test(slot)||String(Number(slot))!==slot||!record(v)||typeof v.id!=='string'||!v.id||!Number.isSafeInteger(v.count)||v.count<1)throw Error('Некорректная запись инвентаря');
 }
 const issues=[],added=[],unused=allow.slice();
 for(const k of new Set([...Object.keys(before.strict),...Object.keys(after.strict)]))
  if(!Object.hasOwn(before.strict,k)||!Object.hasOwn(after.strict,k)||!equal(before.strict[k],after.strict[k]))issues.push({code:'invariant',key:k});
 const known=new Set(after.research);
 for(const key of before.research)if(!known.has(key))issues.push({code:'lost-research',key});
 for(const [slot,v] of Object.entries(before.inventory))if(!equal(v,after.inventory[slot]))issues.push({code:'stack-changed',slot});
 for(const [slot,v] of Object.entries(after.inventory))if(!Object.hasOwn(before.inventory,slot)){
  const i=unused.findIndex(item=>equal(v,item));
  if(i<0)issues.push({code:'unexpected-stack',slot});else{unused.splice(i,1);added.push({slot,id:v.id});}
 }
 return {scope:'supplied-data-only',matches:issues.length===0,beforeHash:hash(before),afterHash:hash(after),policyHash:hash(allow),added,issueCount:issues.length,issues:issues.slice(0,40)};
}
module.exports={checkSnapshot};
