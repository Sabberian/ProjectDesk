'use strict';
const fs=require('node:fs'),path=require('node:path');
const {digest}=require('./backups.cjs'),{hash}=require('./runner-receipts.cjs');
const paths=['modules-2/files-2.1','modules-2/metadata-2.107','neoformruntime/artifacts','neoformruntime/assets','neoformruntime/intermediate_results'];
function canonical(dir){
 if(path.resolve(dir)!==fs.realpathSync.native(dir)||fs.lstatSync(dir).isSymbolicLink())throw Error('Недопустимый путь основы');
}
function index(home,versions){
 canonical(home);
 if(versions.gradle!=='9.2.1'||versions.neo!=='21.1.268'||!['jdk','inputs','distribution'].every(x=>typeof versions[x]==='string'&&/^[0-9a-f]{64}$/.test(versions[x])))throw Error('Нужна новая подготовка Gradle');
 const rows=[];let bytes=0;
 function visit(rel,depth){
  const filename=path.join(home,rel);
  const st=fs.lstatSync(filename);if(depth>32||st.isSymbolicLink())throw Error('Недопустимый объект в основе Gradle');
  if(st.isDirectory()){
   for(const name of fs.readdirSync(filename).sort()){
    if(/(^\.|\.lock$|\.lck$|\.tmp$|\.part$|\.properties$|\.gradle(\.kts)?$|^daemon$|^init\.d$|credentials|password|token\.json$|\.key$|\.pem$)/i.test(name))continue;
    visit(rel+'/'+name,depth+1);
   }
   return;
  }
  if(!/\.(?:bin|jar|zip|pom|module|json|txt|xml|tsrg|lzma|mapping|sha1|sha256|dat)$/i.test(rel)&&!/^caches\/neoformruntime\/assets\/objects\/[a-f0-9]{2}\/[a-f0-9]{40}$/.test(rel))return;
  if(!st.isFile()||rows.length>=30000||(bytes+=st.size)>6*1024**3)throw Error('Размер основы не поддерживается');
  rows.push({path:rel,sha256:digest(filename),size:st.size});
 }
 for(const prefix of paths){
  const rel='caches/'+prefix;canonical(path.join(home,rel));visit(rel,0);
 }
 const pin=hash([versions,rows]);
 return {pin,bytes,rows,versions};
}
function stage(home,dest,versions,expected){
 if(fs.existsSync(dest))throw Error("Требуется новый кэш");
 const src=index(home,versions);
 if(!expected||expected!==src.pin)throw Error('Изменилась основа или версия Gradle. Нужна подготовка');
 const parent=path.dirname(dest);canonical(parent);
 require('./disk-space.cjs').assertAllocations([{path:parent,bytes:src.bytes,label:'Gradle'}],{purpose:'новой копии кэша'});
 const tmp=fs.mkdtempSync(path.join(parent,'.seed-'));
 try{
 for(const f of src.rows){
  const file=path.join(home,f.path),out=path.join(tmp,f.path);
  canonical(file);fs.mkdirSync(path.dirname(out),{recursive:true});fs.copyFileSync(file,out,fs.constants.COPYFILE_EXCL);
  if(digest(out)!==f.sha256)throw Error('Изменилась копия Gradle');
 }
 if(fs.existsSync(dest))throw Error('Путь занят');
 fs.renameSync(tmp,dest);
 }catch(error){if(fs.existsSync(tmp)&&fs.realpathSync.native(tmp)===tmp&&path.dirname(tmp)===parent)fs.rmSync(tmp,{recursive:true,force:true});throw error;}
 return {pin:src.pin,bytes:src.bytes,count:src.rows.length,status:'offline-check-required'};
}
// A known offline run is evidence only for the exact snapshot and tool versions.
const verified='e3ea03397244da0501d31da6b83582e9cbb246bddd4de7c0952a0845051125b9';
function assess(home,versions){
 try{
  const {pin,bytes,rows}=index(home,versions);
  return {pin,bytes,files:rows.length,state:pin===verified?'offline-tested':'prepare-required'};
 }catch{return {state:'prepare-required'};}
}
function provision({home,distribution,inputs,destination,gradle,neo}){
 const {manifest}=require('./runner-receipts.cjs');
 const java=require('./gradle-profile.cjs').verifyJdk();
 for(const dir of [inputs,distribution,java])canonical(dir);
 const versions={gradle,neo,jdk:hash(manifest(java)),inputs:hash(manifest(inputs)),distribution:hash(manifest(distribution))};
 if(!destination)return assess(home,versions);
 return stage(home,destination,versions,verified);
}
module.exports={index,stage,assess,provision};
// Owner CLI. No shell, download, configuration changes or implicit project binding.
if(require.main===module){
 const [mode,home,distribution,inputs,gradle,neo,destination]=process.argv.slice(2);
 if(!['check','copy'].includes(mode)||process.argv.length!==(mode==='copy'?9:8)||![home,distribution,inputs,...(destination?[destination]:[])].every(f=>f&&path.isAbsolute(f)))throw Error('check|copy GRADLE_HOME DISTRIBUTION INPUTS GRADLE_VERSION NEOFORGE_VERSION [NEW_HOME]');
 console.log(JSON.stringify(provision({home,distribution,inputs,destination,gradle,neo})));
}
