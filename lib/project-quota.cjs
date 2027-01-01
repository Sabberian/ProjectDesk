'use strict';
function clean(rule,now=Date.now()){
 if(rule===null)return null;
 if(!Number.isInteger(rule?.percent)||rule.percent<1||rule.percent>100||
   !Number.isSafeInteger(rule.until)||rule.until<=now||!['checkpoint','finish'].includes(rule.mode))
   throw Error('Выберите порог 1–100%, будущий срок и способ завершения шага');
 return {percent:rule.percent,until:rule.until,mode:rule.mode};
}
function assess(rule,limits,at,now=Date.now()){
 if(!rule)return null;
 if(rule.stop)return {...rule,...rule.stop};
 const bucket=limits?.rateLimitsByLimitId?.codex||limits?.rateLimits;
 const w=[bucket?.primary,bucket?.secondary].find(w=>w?.windowDurationMins===10080);
 const valid=(!bucket?.limitId||bucket.limitId==='codex')&&Number.isFinite(w?.usedPercent)&&
    w.usedPercent>=0&&w.usedPercent<=100&&Number.isFinite(at)&&at<=now&&now-at<=150000;
 const remaining=valid?100-w.usedPercent:null;
 const reason=now>=rule.until?'Срок правила истёк':!valid?'Ожидаем свежие данные недельной квоты Codex':
   remaining<rule.percent?'Недельный остаток Codex ниже '+rule.percent+'%':null;
 return {...rule,at,remaining,reason,hold:!!reason&&(valid||now>=rule.until)};
}
module.exports={clean,assess};
