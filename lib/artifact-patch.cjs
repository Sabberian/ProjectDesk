'use strict';
const {createHash}=require('node:crypto'),path=require('node:path');
function materialize(store,{path:file,expectedHash,edits}){
 if(typeof file!=='string'||!file.startsWith('files/')||file!==path.posix.normalize(file)||file.includes('\\')||file.split('/').includes('..'))throw Error('Выберите путь внутри files/');
 if(typeof expectedHash!=='string'||!/^[a-f0-9]{64}$/.test(expectedHash)||!Array.isArray(edits)||!edits.length||edits.length>64)throw Error('Нужны SHA-256 исходных байтов и 1–64 точные замены');
 const {text,hash}=store.documentInfo(file);
 if(expectedHash!==hash)throw Error('Файл изменился. Перечитайте текущую версию.');
 if(text.includes('\0')||createHash('sha256').update(text).digest('hex')!==hash)throw Error('Требуется исходный текст UTF-8');
 const spans=edits.map((e,i)=>{
  if(typeof e?.before!=='string'||!e.before||!e.before.isWellFormed()||typeof e.after!=='string'||!e.after.isWellFormed()||e.after.includes('\0'))throw Error('Некорректная замена '+(i+1));
  const start=text.indexOf(e.before);
  if(start<0||text.indexOf(e.before,start+1)>=0)throw Error('Для замены '+(i+1)+' нужен один точный фрагмент исходного файла');
  return {start,end:start+e.before.length,after:e.after};
 }).sort((a,b)=>a.start-b.start);
 let pos=0,content='';
 for(const span of spans){
  if(span.start<pos)throw Error('Фрагменты пересекаются');
  content+=text.slice(pos,span.start)+span.after;
  pos=span.end;
 }
 content+=text.slice(pos);
 if(content===text||!content.isWellFormed()||Buffer.byteLength(content)>2097152)throw Error('Нет изменений или результат не помещается в текстовый файл 2 МиБ');
 // Host still enforces the active assignment, write scope, CAS, syntax and history.
 return {path:file,expectedHash,content,encoding:'utf8'};
}
module.exports={materialize};
