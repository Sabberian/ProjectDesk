'use strict';
const fs=require('node:fs'),path=require('node:path');
const proof=require('./runner-receipts.cjs');
const installed=path.resolve(__dirname,'..');
function lock(dir){
 const o=JSON.parse(fs.readFileSync(path.join(dir,'package-lock.json'),'utf8'));
 delete o.version;delete o.packages[''].version;
 return proof.hash(o);
}
function describe(base=installed){
 const rows=['lib/SnapshotProof.exe','lib/SnapshotProof.exe.sha256'].map(name=>{
  const [row]=proof.manifest(path.join(base,name));
  return {...row,path:name};
 });
 if(fs.readFileSync(path.join(base,rows[1].path),'utf8').trim()!==rows[0].sha256)throw Error('SnapshotProof: не совпал SHA-256');
 for(const item of proof.manifest(path.join(base,'node_modules')))rows.push({...item,path:'node_modules/'+item.path});
 const lockHash=lock(base);
 return {rows,lockHash,pin:proof.hash({rows,lockHash})};
}
function verify(recipe,source,base=installed){
 const info=describe(base);
 if(info.pin!==recipe.testRuntime||lock(source)!==info.lockHash)throw Error('Изменилась среда теста или зависимости проекта');
 return info;
}
function stage(dir,inputs,info,base=installed){
 if(lock(dir)!==info.lockHash||fs.existsSync(path.join(dir,'node_modules')))throw Error('Конфликт зависимостей теста');
 for(const row of info.rows){
  const dst=path.join(dir,row.path);
  fs.mkdirSync(path.dirname(dst),{recursive:true});
  fs.copyFileSync(path.join(base,row.path),dst,fs.constants.COPYFILE_EXCL);
 }
 const actual=proof.manifest(dir),expected=new Map([...inputs,...info.rows].map(f=>[f.path,f]));
 if(actual.length!==expected.size||actual.some(f=>proof.hash(f)!==proof.hash(expected.get(f.path))))throw Error('Изменились входы теста');
 return actual;
}
module.exports={describe,verify,stage};
