const fs=require('node:fs'),path=require('node:path'),{execFileSync,spawn}=require('node:child_process'),{createHash}=require('node:crypto');
const {safePath,safeRelative}=require('./backups.cjs');
const limits={files:12000,bytes:512*1024**2,fileBytes:64*1024**2};
function filePath(value){safeRelative(value);if(value.split('/').some(p=>p.toLowerCase()==='.git'||/[. ]$/.test(p)||/[\x00-\x1f<>"|?*]/.test(p)))throw Error('Неподдерживаемое имя файла репозитория');return value;}
function environment(extra={}){return {...Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.toUpperCase().startsWith('GIT_'))),GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null',GIT_TERMINAL_PROMPT:'0',...extra};}
function args(command){const disabled=process.platform==='win32'?'NUL':'/dev/null';return ['-c','core.hooksPath='+disabled,'-c','core.attributesFile='+disabled,'-c','core.fsmonitor=false','-c','commit.gpgsign=false','-c','user.name=Project Desk','-c','user.email=project-desk@localhost',...command];}
function git(root,command,{input,env,buffer=false}={}){return execFileSync('git',args(command),{cwd:root,env:environment(env),input,encoding:buffer?undefined:'utf8',windowsHide:true,timeout:60000,maxBuffer:16*1024**2,stdio:['pipe','pipe','pipe']});}
const oid=value=>{if(!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value))throw Error('Некорректная версия Git');return value;};
function identify(input){
 const root=fs.realpathSync.native(path.resolve(input));
 if(git(root,['rev-parse','--is-bare-repository']).trim()!=='false')throw Error('Нужен обычный локальный репозиторий с рабочей папкой');
 const top=fs.realpathSync.native(git(root,['rev-parse','--show-toplevel']).trim());if(top.toLowerCase()!==root.toLowerCase())throw Error('Выберите корневую папку Git-репозитория');
 const commonDir=fs.realpathSync.native(git(root,['rev-parse','--path-format=absolute','--git-common-dir']).trim());
 const head=oid(git(root,['rev-parse','HEAD']).trim());
 // Local smudge/clean/merge drivers can execute arbitrary programs during checkout.
 const config=git(root,['config','--list']);if(/^(?:filter\.|merge\..*\.driver=)/m.test(config))throw Error('Репозитории с пользовательскими фильтрами или merge drivers пока не поддерживаются');
 const id=createHash('sha256').update(process.platform==='win32'?commonDir.toLowerCase():commonDir).digest('hex');
 return {id,root,commonDir,head};
}
function clean(repo){if(git(repo.root,['status','--porcelain','--untracked-files=normal','--ignore-submodules=all']).trim())throw Error('В общей кодовой базе есть незакоммиченные изменения; сохраните их перед интеграцией');}
function tree(repo,commit=repo.head){
 const rows=new TextDecoder('utf-8',{fatal:true}).decode(git(repo.root,['ls-tree','-r','-l','-z','--full-tree',oid(commit)],{buffer:true})).split('\0').filter(Boolean),files=[];let bytes=0;const names=new Set();
 for(const row of rows){const match=row.match(/^(\d+) (\w+) ([a-f0-9]+)\s+(\d+|-)\t([\s\S]+)$/);if(!match||!['100644','100755'].includes(match[1])||match[2]!=='blob')throw Error('Ссылки и submodules требуют отдельного подключения');
  const relative=filePath(match[5]),size=Number(match[4]);bytes+=size;if(size>limits.fileBytes||bytes>limits.bytes||files.length>=limits.files)throw Error('Кодовая база превышает лимит 512 МиБ, 12000 файлов или 64 МиБ на файл');
  if(names.has(relative.toLowerCase()))throw Error('Имена файлов конфликтуют в Windows');names.add(relative.toLowerCase());files.push({path:relative,oid:oid(match[3]),mode:match[1],size});
 }
 return files;
}
// Read one blob at a time; large repositories never become a single RAM buffer.
class Blobs{
 constructor(repo){this.child=spawn('git',args(['cat-file','--batch']),{cwd:repo.root,env:environment(),windowsHide:true,stdio:['pipe','pipe','pipe']});this.buffer=Buffer.alloc(0);this.pending=null;this.child.stderr.resume();this.child.stdin.on('error',e=>this.fail(e));this.child.on('error',e=>this.fail(e));this.child.on('exit',()=>this.fail(Error('Git завершил чтение исходников')));this.child.stdout.on('data',chunk=>{this.buffer=Buffer.concat([this.buffer,chunk]);this.consume();});}
 fail(error){this.error=error;if(this.pending){const p=this.pending;this.pending=null;clearTimeout(p.timer);p.reject(error);}}
 consume(){try{const p=this.pending;if(!p)return;if(p.remaining===null){const end=this.buffer.indexOf(10);if(end<0){if(this.buffer.length>200)throw Error('Неверный ответ Git');return;}const header=this.buffer.subarray(0,end).toString('ascii');this.buffer=this.buffer.subarray(end+1);if(header!==p.entry.oid+' blob '+p.entry.size)throw Error('Размер или идентификатор Git blob изменён');p.remaining=p.entry.size;}
  if(p.remaining){const n=Math.min(p.remaining,this.buffer.length),bytes=this.buffer.subarray(0,n);p.write(bytes);this.buffer=this.buffer.subarray(n);p.remaining-=n;}
  if(p.remaining===0&&this.buffer.length){if(this.buffer[0]!==10)throw Error('Неверная граница Git blob');this.buffer=this.buffer.subarray(1);this.pending=null;clearTimeout(p.timer);p.resolve();}
 }catch(error){this.fail(error);this.child.kill();}}
 read(entry,write){if(this.error)return Promise.reject(this.error);if(this.pending)throw Error('Чтение Git blob уже выполняется');return new Promise((resolve,reject)=>{this.pending={entry,write,resolve,reject,remaining:null,timer:setTimeout(()=>{this.fail(Error('Превышено время чтения Git blob'));this.child.kill();},60000)};this.child.stdin.write(entry.oid+'\n');});}
 close(){this.child.stdin.end();this.child.kill();}
}
async function materialize(repo,files,destination){
 fs.mkdirSync(destination,{recursive:true});const reader=new Blobs(repo),manifest=[];
 try{for(const entry of files){const target=safePath(destination,entry.path);fs.mkdirSync(path.dirname(target),{recursive:true});const fd=fs.openSync(target,'wx'),hash=createHash('sha256');try{await reader.read(entry,bytes=>{let offset=0;while(offset<bytes.length)offset+=fs.writeSync(fd,bytes,offset,bytes.length-offset);hash.update(bytes);});}finally{fs.closeSync(fd);}if(path.basename(entry.path)==='.gitattributes'&&/\bfilter\s*=/.test(fs.readFileSync(target,'utf8')))throw Error('Git-фильтры и LFS пока не поддерживаются');manifest.push({...entry,sha256:hash.digest('hex')});}return manifest;}finally{reader.close();}
}
module.exports={git,identify,clean,tree,materialize,filePath,oid,limits};
