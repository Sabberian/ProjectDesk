'use strict';
const fs=require('node:fs'),path=require('node:path');
const helper=path.join(__dirname,'ArchiveProof.exe');
function check(ok,message){if(!ok)throw Error(message);}
function compare(entries,expected){
 const left=new Map(),seen=new Set(),mismatches=[];
 function key(name){
  check(typeof name==='string'&&name.length<=512&&name.split('/').every(s=>s&&!/[. ]$|[\\:\x00-\x1f]/.test(s)),'Некорректный путь ZIP');
  return name.normalize('NFC').toLowerCase();
 }
 check(Array.isArray(expected)&&expected.length>0&&expected.length<=12000,'Ожидается список файлов ZIP');
 for(const item of expected){
  const k=key(item.path);
  check(!left.has(k)&&typeof item.sha256==='string'&&/^[a-f0-9]{64}$/.test(item.sha256),'Повтор пути или неверный SHA-256 в списке ZIP');
  left.set(k,item);
 }
 for(const item of entries){
  const dir=item.path.endsWith('/'),k=key(dir?item.path.slice(0,-1):item.path);
  check(!seen.has(k),'Повтор пути ZIP '+item.path);seen.add(k);
  if(dir){check(item.size===0,'Данные внутри каталога ZIP');continue;}
  const wanted=left.get(k);
  if(wanted?.path!==item.path||wanted.sha256!==item.sha256)mismatches.push({path:item.path,expected:wanted?.sha256??null,actual:item.sha256});
  left.delete(k);
 }
 for(const item of left.values())mismatches.push({path:item.path,expected:item.sha256,actual:null});
 return mismatches;
}
async function inspect(dir,exe=helper){
 const manifest=path.join(dir,'release-sha256.json');
 function regular(f,limit){const s=fs.lstatSync(f);check(s.isFile()&&s.nlink===1&&s.size<=limit,'Недопустимый файл '+path.basename(f));}
 regular(manifest,8388608);
 const list=JSON.parse(fs.readFileSync(manifest,'utf8').replace(/^\uFEFF/,''));
 check(typeof list.archive==='string'&&/^[^\\/:*?"<>|\x00-\x1f]+\.zip$/i.test(list.archive),'Укажите имя ZIP в release-sha256.json');
 const file=path.join(dir,list.archive);
 regular(file,536870912);
 regular(exe,1048576);regular(exe+'.sha256',64);
 check(require('node:crypto').createHash('sha256').update(fs.readFileSync(exe)).digest('hex')===fs.readFileSync(exe+'.sha256','utf8'),'Проверьте установку ArchiveProof');
 const {stdout}=await require('node:util').promisify(require('child_process').execFile)(exe,[file],{cwd:path.dirname(exe),windowsHide:true,maxBuffer:32*1024*1024,timeout:120000,env:{SystemRoot:process.env.SystemRoot,windir:process.env.SystemRoot}});
 const [sha256,...rows]=stdout.trim().split(/\r?\n/);
 check(/^[0-9a-f]{64}$/.test(sha256),'Повреждён ответ ArchiveProof');
 const entries=rows.map(row=>{
  const [name,size,hash]=row.split(' ');
  return {path:Buffer.from(name,'base64').toString('utf8'),size:Number(size),sha256:hash};
 });
 const errors=compare(entries,list.files);
 if(errors.length)throw Error('ZIP, расхождений '+errors.length+': '+errors.slice(0,12).map(e=>e.path+' ожидалось '+(e.expected??'нет')+', получено '+(e.actual??'нет')).join('\n'));
 return {archive:list.archive,sha256,files:list.files.length};
}
module.exports={inspect,compare};
if(require.main===module)inspect(path.resolve(process.argv[2])).then(console.log).catch(e=>{console.error(e.message);process.exitCode=1;});
