const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {assertAllocations}=require('./disk-space.cjs');
function validate(value){
 if(!value||value.schema!==1||Object.keys(value).some(k=>!['schema','targetBytes','rollbackBytes'].includes(k))||!['targetBytes','rollbackBytes'].every(k=>Number.isSafeInteger(value[k])&&value[k]>0&&value[k]<=8*1024**3))throw Error('Некорректный размер распакованного обновления');
 return {schema:1,targetBytes:value.targetBytes,rollbackBytes:value.rollbackBytes};
}
function distributionBytes(root){
 let bytes=0;function walk(dir){for(const name of fs.readdirSync(dir)){const file=path.join(dir,name),stat=fs.lstatSync(file);if(stat.isSymbolicLink())throw Error('Ссылка в составе установщика');if(stat.isDirectory())walk(file);else if(stat.isFile())bytes+=stat.size;else throw Error('Необычный файл в составе установщика');if(!Number.isSafeInteger(bytes)||bytes>8*1024**3)throw Error('Слишком большой состав установщика');}}walk(root);if(!bytes)throw Error('Пустой состав установщика');return bytes;
}
function allocations(job,temp=os.tmpdir()){
 if(!job.nativeResources)return [];
 const sizes=validate(job.nativeResources),bytes=job.mode==='rollback'?sizes.rollbackBytes:sizes.targetBytes;
 // Conservative simultaneous full payload in TEMP and at the destination.
 return [{label:'installed-runtime',path:path.dirname(job.appExe),bytes},{label:'installer-temp',path:temp,bytes}];
}
function check(job){
 const items=allocations(job);
 return {schema:1,observedAt:new Date().toISOString(),route:'native-prebuilt',scope:'declared expanded installer and TEMP allocation',coverage:items.length?'declared-payload':'legacy-unknown',volumes:items.length?assertAllocations(items,{purpose:'распаковки и установки обновления'}):[]};
}
module.exports={validate,distributionBytes,allocations,check};
