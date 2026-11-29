// config/read contains JSON nulls for absent TOML fields. Passing them back as
// thread overrides can serialize null to "", which is invalid for numeric fields.
function withoutNulls(value){
 if(Array.isArray(value))return value.map(withoutNulls);
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([,v])=>v!==null&&v!==undefined).map(([k,v])=>[k,withoutNulls(v)]));
 return value;
}
function nativeConnection(raw,id){
 const result=withoutNulls(raw);
 for(const key of ['startup_timeout_sec','startup_timeout_ms','tool_timeout_sec']){
  const value=result[key];if(value===undefined)continue;
  if(typeof value==='string'&&!value.trim()){delete result[key];continue;}
  const number=typeof value==='string'?Number(value):value;
  if(typeof number!=='number'||!Number.isFinite(number)||number<=0)throw Error('Некорректный тайм-аут MCP '+id+': '+key+'. Укажите положительное число или уберите поле.');
  result[key]=number;
 }
 // Explicitly selected imported connections are trusted just like project MCPs.
 // Preserve an intentional upstream override, otherwise avoid falling back to
 // automatic review while this client uses approvalPolicy=never.
 return {...result,default_tools_approval_mode:result.default_tools_approval_mode||'approve',enabled:true};
}
module.exports={nativeConnection};
