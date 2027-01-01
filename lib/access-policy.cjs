const path = require('node:path');
const {spawn, execFileSync} = require('node:child_process');
const {executable, hash} = require('./runner-receipts.cjs');

const modes = {isolated:'Изолированный', trusted:'Доверенный локальный', extended:'Расширенный'};
function mode(value) {
  return Object.hasOwn(modes, value) ? value : 'isolated';
}
const rules = [
  ['Удаление или замена данных', /удал(ить|ени|я)|стереть|очист(ить|к)|перезапис|delete|remove-item|reset --hard|\brm\s/i],
  ['Установка программ или запуск кода', /установ|зависимост|install|script|powershell|cmd\.exe|запуск|выполнить команд/i],
  ['Внешняя передача данных', /публикац|опубликов|выгруз|отправ|загруз|push\b|upload|https?:|внешн.*сет/i],
  ['Секреты, доступ или настройки системы', /парол|токен|ключ(и|а|ей)?\b|секрет|реестр|администратор|прав[ао] доступ|credential|sudo|chmod|icacls/i],
  ['Финансовые действия', /сделк|покуп|оплат|перевод денег|ордер|транзакц|trade\b|payment/i]
];
function inspectPlan(text, value, recipes=[]) {
  const risks = rules.filter(([,pattern])=>pattern.test(text)).map(([label])=>label);
  if (/\b(?:del|erase|format|drop|truncate)\b|очистить|снести|стереть|удали\w*/iu.test(text) && !risks.includes(rules[0][0])) risks.push(rules[0][0]);
  const named = new Set(Array.from(text.matchAll(/\brecipe:([A-Za-z][\w-]*)/g), m=>m[1]));
  const actions = recipes.filter(r=>r.local && named.has(r.id)).map(r=>({
    id:r.id, command:r.command, args:r.args, pin:r.localPin, fingerprint:hash(r)
  }));
  if (actions.length) risks.push('Запуск с правами пользователя Windows, включая доступ к сети и файлам');
  return {mode:mode(value), risks, actions};
}
function pin(recipe, nodePath) {
  if (recipe.command !== '$node' && !path.isAbsolute(recipe.command)) throw Error('Для локального запуска укажите полный путь к программе');
  const binary = executable(recipe.command==='$node'?nodePath:recipe.command);
  if (process.platform==='win32' && !/\.exe$/i.test(binary.file)) throw Error('Выберите исполняемый файл .exe');
  return binary;
}
function check(recipe, value, nodePath) {
  if (!recipe.local) return {local:false};
  if (mode(value)==='isolated') throw Error('Локальный запуск отключён для проекта');
  if (!recipe.network) throw Error('Для строгого запрета сети выберите изолированный запуск');
  const binary=pin(recipe,nodePath);
  if (binary.sha256!==recipe.localPin) throw Error('Программа изменилась. Проверьте и активируйте рецепт заново');
  const version = recipe.args.length===1 && (
    (recipe.command==='$node' && recipe.args[0]==='--version') ||
    (/^javac?\.exe$/i.test(path.basename(binary.file)) && recipe.args[0]==='-version')
  );
  const script = recipe.args[0] || '';
  const projectScript = (
    (recipe.command==='$node' && /\.(?:mjs|cjs|js)$/i.test(script)) ||
    (/^python(?:3(?:\.\d+)?)?\.exe$/i.test(path.basename(binary.file)) && /\.py$/i.test(script))
  ) && /^[a-zA-Z0-9_][\w./-]*$/.test(script) && path.posix.normalize(script)===script;
  if (!version && !projectScript && value!=='extended') throw Error('Для этой программы нужен расширенный режим и разовое подтверждение');
  return {local:true,binary,version};
}
async function authorize({route,recipe,value,nodePath,approved,agent,confirm,root,sourceHash}) {
  const result=check(recipe,value,nodePath);
  if (!result.local) return result;
  if(route)result.hostRoute=route.inspect(result.binary.file,recipe.args);
  const covered = approved?.mode===value && approved.actions?.some(a=>a.fingerprint===hash(recipe));
  if (result.version && (!agent || covered)) return result;
  const detail = [root,...(result.hostRoute?[result.hostRoute.description]:[]), 'Программа: '+result.binary.file, 'Аргументы: '+JSON.stringify(recipe.args),
    'Копия исходников: '+recipe.source, 'SHA-256 исходников: '+sourceHash,
    'Команда получает доступ к файлам и сети с правами пользователя. Она может менять данные вне проекта.'].join('\n');
  if (detail.length>3500 || /[\u202a-\u202e\u2066-\u2069]/.test(detail)) throw Error('Невозможно полностью показать команду. Сократите аргументы');
  const answer=await confirm({type:'warning',buttons:['Отменить','Разрешить один раз'],defaultId:0,cancelId:0,
    title:'Project Desk · Локальный запуск',message:'Разрешить запуск «'+recipe.id+'» на этом компьютере?',detail});
  if (answer?.response!==1) throw Error('Локальный запуск отклонён');
  return {...result,confirmed:true};
}
function execute(entry,command,recipe) {
  return new Promise((resolve,reject)=>{
    const env={};
    for (const name of ['SystemRoot','WINDIR','TEMP','TMP','SystemDrive','USERPROFILE','LOCALAPPDATA','APPDATA']) {
      if (process.env[name]) env[name]=process.env[name];
    }
    if (env.SystemRoot) env.PATH=path.join(env.SystemRoot,'System32');
    if(entry.gradleProfile)Object.assign(env,entry.gradleProfile.vars);
    if (recipe.command==='$node') env.ELECTRON_RUN_AS_NODE='1';
    const child=spawn(command,recipe.args,{cwd:entry.stage,env,shell:false,windowsHide:true,stdio:['ignore','pipe','pipe']});
    let timedOut=false;
    function stop() {
      if (!child.pid || child.exitCode!==null || child.signalCode!==null) return;
      if (process.platform==='win32') {
        try {
          execFileSync(path.join(process.env.SystemRoot,'System32','taskkill.exe'),['/PID',String(child.pid),'/T','/F'],{windowsHide:true,timeout:5000,stdio:'ignore'});
          return;
        } catch {}
      }
      child.kill();
    }
    entry.c={closeTree:stop};
    const timer=setTimeout(()=>{timedOut=true;stop();},recipe.timeoutSec*1000);
    for (const stream of [child.stdout,child.stderr]) {
      if(entry.localOutput){
        const name=stream===child.stdout?'stdout':'stderr',out=entry.localOutput,chunks=[];
        let size=0;
        stream.on('data',bytes=>{size+=bytes.length;if(size<=512000)chunks.push(bytes);else out.truncated=true;});
        out[name]=null;stream.on('end',()=>{out[name]=Buffer.concat(chunks).toString('base64');});
        stream.on('error',()=>{out.truncated=true;});
        stream.on('data',chunk=>{entry.job.log=(entry.job.log+chunk.toString('utf8')).slice(-512000);});
        continue;
      }
      stream.setEncoding('utf8');
      stream.on('data',chunk=>{entry.job.log=(entry.job.log+chunk).slice(-512000);});
    }
    child.once('error',error=>{clearTimeout(timer);reject(error);});
    child.once('close',code=>{
      clearTimeout(timer);
      if (timedOut) reject(Error('Истекло время локальной команды'));
      else resolve({exitCode:code});
    });
  });
}
module.exports={modes, mode, inspectPlan, pin, check, authorize, execute};
