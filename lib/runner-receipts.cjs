const fs=require('node:fs'),path=require('node:path'),{createHash,createHmac,randomBytes,randomUUID,timingSafeEqual}=require('node:crypto');
const {atomic,json}=require('./store.cjs'),{safePath,digest}=require('./backups.cjs');
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function executable(name){
 const names=process.platform==='win32'&&!path.extname(name)?(process.env.PATHEXT||'.COM;.EXE;.BAT;.CMD').split(';').filter(ext=>/^\.[a-z0-9]+$/i.test(ext)).map(ext=>name+ext):[name];
 const candidates=path.isAbsolute(name)?[name]:(process.env.PATH||'').split(path.delimiter).filter(Boolean).flatMap(dir=>names.map(file=>path.join(dir,file)));
 const file=candidates.find(file=>fs.existsSync(file)&&fs.statSync(file).isFile());if(!file)throw Error('Не удалось идентифицировать исполняемый файл проверки');return {file:fs.realpathSync(file),sha256:digest(file)};
}
function environment(binary,nodePath,recipe){return hash({platform:process.platform,arch:process.arch,release:require('node:os').release(),env:hash(Object.entries(process.env).sort()),codex:executable(binary),command:executable(recipe.command==='$node'?nodePath:recipe.command)});}
// The recipe flag is a declaration, not observation of transitive inputs.
function inputClosure(recipe,source,environment){return {complete:false,boundary:'declared-source-tree-and-execution-environment',source,environment};}
function closureMatches(input,recipe,source,environment){
 // Preserve signed historical execution receipts, but never their claim of full reuse.
 if(!input)return true;
 if(typeof input.complete!=='boolean')return false;
 return hash({...input,complete:false})===hash(inputClosure(recipe,source,environment));
}
function manifest(root,{excludeBuilds=false}={}){
 const files=[];let bytes=0;
 function walk(relative='',depth=0){if(depth>40)throw Error('Слишком глубокая структура исходников');const file=relative?safePath(root,relative):root,stat=fs.lstatSync(file);
  if(stat.isSymbolicLink())throw Error('Ссылки в исходниках запрещены');
  if(stat.isDirectory()){for(const name of fs.readdirSync(file).sort())if(!(excludeBuilds&&!relative&&name==='builds'))walk(relative?relative+'/'+name:name,depth+1);}
  else if(stat.isFile()){bytes+=stat.size;if(bytes>512*1024**2||files.length>=12000)throw Error('Превышен размер исходников для проверки');files.push({path:relative,size:stat.size,sha256:digest(file)});}
 }
 walk();return files;
}
class RunnerReceipts{
 constructor(root){this.root=path.resolve(root);fs.mkdirSync(this.root,{recursive:true});const key=safePath(this.root,'key');try{fs.writeFileSync(key,randomBytes(32),{flag:'wx'});}catch(e){if(e.code!=='EEXIST')throw e;}this.key=fs.readFileSync(key);if(this.key.length!==32)throw Error('Повреждён ключ проверок');}
 signature(value){return createHmac('sha256',this.key).update(JSON.stringify(value)).digest('hex');}
 issueCopy(projectId,result){
  if(!['created','verified_noop'].includes(result.status)||result.sourceHash!==result.hash||
     !/^[0-9a-f]{64}$/.test(result.hash)||!Number.isSafeInteger(result.size)||result.size<0)throw Error('Нет подтверждения копирования');
  const receipt={format:'project-desk-copy',version:1,id:randomUUID(),projectId,workId:result.workId,
    operationId:result.operationId,workerId:result.workerId,mappingId:result.mappingId,
    path:result.path,size:result.size,sha256:result.hash,verifiedAt:result.verifiedAt};
  atomic(safePath(this.root,receipt.id+'.json'),{receipt,signature:this.signature(receipt)});
  return receipt;
 }
 issue({projectId,recipe,source,environment,jobId,exitCode,log,artifacts=null,observedStage=null}){
  if(!Number.isInteger(exitCode))throw Error('Исполнитель не вернул код завершения');
  if(typeof log!=='string')throw Error('Исполнитель не вернул журнал проверки');
  const receipt={...(observedStage?{observedStage}:{}),format:'project-desk-runner-receipt',version:2,id:randomUUID(),projectId,recipeId:recipe.id,recipeHash:hash(recipe),sourceHash:hash(source),environment,jobId,exitCode,logHash:hash(log),artifacts,inputClosure:inputClosure(recipe,source,environment),createdAt:new Date().toISOString()};
  atomic(safePath(this.root,receipt.id+'.json'),{receipt,signature:this.signature(receipt)});return receipt;
 }
 read(id){if(typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id))throw Error('Некорректная квитанция проверки');const value=json(safePath(this.root,id+'.json'));if(!value||typeof value.signature!=='string'||!/^[a-f0-9]{64}$/.test(value.signature)||!timingSafeEqual(Buffer.from(this.signature(value.receipt),'hex'),Buffer.from(value.signature,'hex')))throw Error('Квитанция проверки отсутствует или изменена');if(value.receipt.id!==id)throw Error('Подменён идентификатор проверки');return value.receipt;}
 verify(id,{projectId,recipe,source,environment,log,artifacts=null}){const receipt=this.read(id);if(receipt.version!==2||!closureMatches(receipt.inputClosure,recipe,source,environment)||hash(receipt.artifacts)!==hash(artifacts)||receipt.exitCode!==0||receipt.projectId!==projectId||receipt.recipeHash!==hash(recipe)||receipt.sourceHash!==hash(source)||receipt.environment!==environment||typeof log!=='string'||receipt.logHash!==hash(log))throw Error('Результат проверки устарел или относится к другим входным данным');return receipt;}
}
module.exports={inputClosure,RunnerReceipts,manifest,hash,environment,executable};
