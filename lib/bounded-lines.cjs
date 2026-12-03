const MAX_FRAME_BYTES=32*1024*1024;
// Bound an unfinished frame before decoding/parsing it. Byte chunks preserve UTF-8.
function readLines(stream,{onLine,onFailure,maxBytes=MAX_FRAME_BYTES}){
 if(!Number.isSafeInteger(maxBytes)||maxBytes<1)throw Error('Invalid frame limit');
 let parts=[],bytes=0,closed=false;
 function close(){if(closed)return;closed=true;parts=[];bytes=0;stream.removeListener('data',data);stream.removeListener('end',end);stream.removeListener('error',failure);}
 function failure(error){if(closed)return;close();stream.pause();onFailure(error);}
 function append(part,copy=false){if(bytes+part.length>maxBytes){failure(Object.assign(Error('Сообщение Codex превышает допустимый размер. Соединение остановлено; история не удалена.'),{code:'CODEX_FRAME_LIMIT'}));return false;}if(part.length){parts.push(copy?Buffer.from(part):part);bytes+=part.length;}return true;}
 function emit(){const line=Buffer.concat(parts,bytes).toString('utf8');parts=[];bytes=0;onLine(line);}
 function data(chunk){if(closed)return;chunk=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);let start=0,end;
  while((end=chunk.indexOf(10,start))>=0){if(!append(chunk.subarray(start,end)))return;emit();if(closed)return;start=end+1;}
  // Copy the trailing slice so a short partial line cannot retain a large chunk.
  append(chunk.subarray(start),true);
 }
 function end(){if(closed)return;if(bytes)emit();close();}
 stream.on('data',data);stream.on('end',end);stream.on('error',failure);
 return {close,get pendingBytes(){return bytes;}};
}
function readFileLines(file,onLine){return new Promise((resolve,reject)=>{
 const input=require('node:fs').createReadStream(file);let reader;
 const fail=error=>{reader?.close();input.destroy();reject(error.code==='CODEX_FRAME_LIMIT'?Error('Строка истории превышает 32 МиБ; исходный журнал сохранён.'):error);};
 reader=readLines(input,{onLine:line=>{try{onLine(line);}catch(error){fail(error);}},onFailure:fail});input.once('end',resolve);
});}
module.exports={readLines,readFileLines,MAX_FRAME_BYTES};
