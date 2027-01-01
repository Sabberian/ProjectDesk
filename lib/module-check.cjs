'use strict';
// Parse the CommonJS body only. Do not evaluate it or follow imports.
function check(file,content,encoding){
 if(typeof file!=='string'||!file.toLowerCase().endsWith('.cjs'))return;
 if(typeof content!=='string'||content.length>36*1024**2)throw Error('Слишком большой модуль CommonJS');
 const buf=Buffer.from(content,encoding==='base64'?'base64':'utf8');
 if(buf.length>25*1024**2)throw Error('Максимальный размер — 25 MiB');
 const body=buf.toString('utf8').replace(/^\uFEFF/,'').replace(/^#![^\r\n]*/,'');
 try{
  require('node:vm').compileFunction(body,['exports','require','module','__filename','__dirname'],{filename:'candidate.cjs'});
 }catch(e){
  const line=/^candidate\.cjs:(\d+)/.exec(e.stack||'')?.[1];
  throw Error('Ошибка синтаксиса CommonJS: '+file.slice(0,320)+(line?' строка '+line:'')+'. Запись отменена. Исправьте текст и повторите с тем же expectedHash, если файл не изменился.');
 }
}
module.exports={check};
