'use strict';
// Resolve dynamic references only. Never silently rewrite a literal acceptance condition.
function bindReview(plan,files,previous=[]){
 const current=new Map(files.map(f=>[f.path,f.sha256]));
 const live=new Set(current.values()),refs=new Map();
 function render(text){
  const value=text.replace(/\{\{sha256:([^{}\r\n]+)\}\}/g,(_,name)=>{
   const sha=current.get(name);
   if(!sha)throw Error('Файл вне манифеста ревью: '+name);
   refs.set(name,sha);return name+' SHA-256 '+sha;
  });
  if(value.includes('{{sha256:'))throw Error('Некорректная ссылка SHA-256');
  if(value.length>16000)throw Error('Слишком много ссылок, используйте манифест ревью');
  for(const token of new Set(value.match(/\b[a-f0-9]{8,64}\b/gi)||[])){
   const prefix=token.toLowerCase();
   if([...live].some(d=>d.startsWith(prefix)))continue;
   const prior=previous.filter(f=>f.sha256.startsWith(prefix)&&current.has(f.path));
   if(prior.length!==1)continue;
   const name=prior[0].path;
   if(value.includes(name))throw Error('Конфликт SHA-256 '+name+' с манифестом раунда. Текущий '+current.get(name)+'. Сверьте условие или укажите {{sha256:'+name+'}}');
  }
  return value;
 }
 const criteria=render(plan.criteria),expertise=render(plan.expertise||'');
 return {criteria,expertise,refs:[...refs].map(([path,sha256])=>({path,sha256}))};
}
module.exports={bindReview};
