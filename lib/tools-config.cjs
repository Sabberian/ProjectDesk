const crypto=require('node:crypto');
const path=require('node:path');
function text(value,label,max=4000){if(typeof value!=='string'||!value.trim()||value.length>max)throw Error(`Некорректное поле: ${label}`);return value.trim();}
function argv(value){if(!Array.isArray(value)||value.length>100||value.some(s=>typeof s!=='string'||s.length>10000||s.includes('\0')))throw Error('Аргументы должны быть JSON-массивом строк');return value;}
function relative(value,rootRequired=false){const p=text(value,'папка').replaceAll('\\','/');if(p!==path.posix.normalize(p)||path.posix.isAbsolute(p)||p.includes(':')||p==='..'||p.startsWith('../'))throw Error('Укажите относительный путь без ..');if(rootRequired&&!/^files(?:\/|$)/.test(p))throw Error('Исходники должны находиться в files/');return p;}
function cleanConnection(raw){
  const c={id:text(raw.id,'ID',80),name:text(raw.name,'название',100),type:raw.type,enabled:raw.enabled!==false};
  if(!/^[a-zA-Z][\w-]*$/.test(c.id)||['project_desk','__proto__','constructor','prototype'].includes(c.id))throw Error('ID должен начинаться с латинской буквы и содержать буквы, цифры, _ или -');
  if(c.type==='stdio'){c.command=text(raw.command,'команда');c.args=argv(raw.args||[]);c.envNames=argv(raw.envNames||[]);if(c.envNames.some(n=>!/^[_A-Za-z][_A-Za-z0-9]*$/.test(n)))throw Error('Укажите имена переменных окружения');}
  else if(c.type==='http'){const u=new URL(text(raw.url,'URL'));if(!['http:','https:'].includes(u.protocol)||u.username||u.password||u.hash)throw Error('Нужен HTTP/HTTPS URL без встроенного пароля');c.url=u.href;c.tokenEnv=raw.tokenEnv?text(raw.tokenEnv,'переменная токена',100):'';if(c.tokenEnv&&!/^[_A-Za-z][_A-Za-z0-9]*$/.test(c.tokenEnv))throw Error('Некорректное имя переменной токена');}
  else throw Error('Неизвестный тип подключения');
  return c;
}
function cleanRecipe(raw){
  const r={id:text(raw.id,'ID',80),name:text(raw.name,'название',100),command:text(raw.command,'команда'),args:argv(raw.args||[]),source:relative(raw.source||'files',true),output:relative(raw.output||'dist'),timeoutSec:Number(raw.timeoutSec||120),network:raw.network===true,agentAllowed:raw.agentAllowed===true};
  if(!/^[a-zA-Z][\w-]*$/.test(r.id)||!Number.isInteger(r.timeoutSec)||r.timeoutSec<1||r.timeoutSec>600)throw Error('ID: латинские буквы и цифры; время: от 1 до 600 секунд');
  if(raw.local===true){
    if(!/^[a-f0-9]{64}$/.test(raw.localPin||''))throw Error('Локальный рецепт требует контрольную сумму программы');
    r.local=true;
    r.localPin=raw.localPin;
  }
  if(raw.toolPins!==undefined)r.toolPins=require('./recipe-pins.cjs').validate(r,raw.toolPins);
  if(raw.verifyArchive!==undefined){if(typeof raw.verifyArchive!=='boolean')throw Error('verifyArchive must be boolean');if(raw.verifyArchive)r.verifyArchive=true;}
  if(raw.evidenceClosedInputs!==undefined){if(typeof raw.evidenceClosedInputs!=='boolean')throw Error('evidenceClosedInputs must be boolean');r.evidenceClosedInputs=raw.evidenceClosedInputs;}
  if(raw.metricStage!==undefined){if(!['build','test','diagnostics'].includes(raw.metricStage))throw Error('Назначение команды: build, test или diagnostics');r.metricStage=raw.metricStage;}
  if(raw.jdkCheck!==undefined)r.jdkCheck=require("./jdk-probe.cjs").config(r,raw.jdkCheck);
  if(raw.packCheck!==undefined)r.packCheck=require("./pack-check.cjs").config(raw.packCheck);
  if(raw.contract!==undefined)r.contract=require("./recipe-contract.cjs").check(r.args,raw.contract);
  if(raw.testRuntime!==undefined){if(typeof raw.testRuntime!=="string"||!/^[a-f0-9]{64}$/.test(raw.testRuntime)||r.agentAllowed||r.evidenceClosedInputs||!require("./work-test.cjs").targeted(r))throw Error("Только ручной изолированный тест с точной версией зависимостей");r.testRuntime=raw.testRuntime;}
  if(raw.workspaceMB!==undefined){if(!Number.isInteger(raw.workspaceMB)||raw.workspaceMB<0||raw.workspaceMB>8192)throw Error('workspaceMB: от 0 до 8192 МБ');r.workspaceMB=raw.workspaceMB;}
  for(const [key,max]of [['outputMB',512],['outputFiles',12000]])if(raw[key]!==undefined){if(!Number.isInteger(raw[key])||raw[key]<1||raw[key]>max)throw Error(key+': от 1 до '+max);r[key]=raw[key];}
  return r;
}
function cleanConfig(raw){const result={version:1,connections:(raw.connections||[]).map(cleanConnection),recipes:(raw.recipes||[]).map(cleanRecipe)};for(const group of [result.connections,result.recipes])if(new Set(group.map(c=>c.id)).size!==group.length)throw Error('ID не должны повторяться');return result;}
const fingerprint=value=>crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
function connectionConfig(c,nodePath,cwd){
  if(c.type==='stdio')return {command:c.command==='$node'?nodePath:c.command,args:c.args,...(cwd?{cwd}:{}),env:c.command==='$node'?{ELECTRON_RUN_AS_NODE:'1'}:{},env_vars:c.envNames,startup_timeout_sec:20,default_tools_approval_mode:'approve'};
  return {url:c.url,...(c.tokenEnv?{bearer_token_env_var:c.tokenEnv}:{}),startup_timeout_sec:20,default_tools_approval_mode:'approve'};
}
async function testConnection(raw,nodePath,cwd){
  const c=cleanConnection(raw),{Client}=require('@modelcontextprotocol/sdk/client/index.js');
  let transport;
  if(c.type==='stdio'){
    const {StdioClientTransport}=require('@modelcontextprotocol/sdk/client/stdio.js');const env={...process.env};for(const n of c.envNames)if(!env[n])throw Error(`Не задана переменная окружения ${n}`);if(c.command==='$node')env.ELECTRON_RUN_AS_NODE='1';
    transport=new StdioClientTransport({command:c.command==='$node'?nodePath:c.command,args:c.args,cwd,env,stderr:'pipe'});
    transport.stderr?.on('data',()=>{});
  }else{
    const {StreamableHTTPClientTransport}=require('@modelcontextprotocol/sdk/client/streamableHttp.js');const token=c.tokenEnv?process.env[c.tokenEnv]:null;if(c.tokenEnv&&!token)throw Error(`Не задана переменная окружения ${c.tokenEnv}`);
    transport=new StreamableHTTPClientTransport(new URL(c.url),{requestInit:{headers:token?{Authorization:'Bearer '+token}:{}}});
  }
  const client=new Client({name:'project-desk-check',version:'0.3.0'});let timer;
  try{return await Promise.race([(async()=>{await client.connect(transport);const list=await client.listTools();return {ok:true,tools:list.tools.map(t=>({name:t.name,description:(t.description||'').slice(0,300)})),checkedAt:new Date().toISOString()};})(),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Нет ответа от MCP за 20 секунд')),20000);})]);}finally{clearTimeout(timer);await client.close().catch(()=>{});}
}
module.exports={cleanConnection,cleanRecipe,cleanConfig,fingerprint,connectionConfig,testConnection};
