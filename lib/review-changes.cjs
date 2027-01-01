'use strict';
const reserved=rel=>rel.split('/').some(s=>['.git','.reviews','.history','.orchestrator','.builds','.requests','node_modules','chats','checkpoints'].includes(s.toLowerCase()));
// Only disclose paths already authorised by the review plan.
function changes(git,dir,scope,pin,offset=0,exact){
 const id=ref=>git(dir,['rev-parse','--verify',ref+'^{commit}']);
 if(!Number.isSafeInteger(offset)||offset<0)throw Error('Неверное смещение');
 const base=pin?require('./codebase-git.cjs').oid(pin.base):id('staging'),head=pin?require('./codebase-git.cjs').oid(pin.head):id('goal');
 const raw=git(dir,['diff','--no-renames','--raw','--no-abbrev','-z',base,head,'--']);
 const fields=raw.split('\0'),files=[];
 let outside=0;
 for(let i=0;i<fields.length-1;i+=2){
   const rel=fields[i+1],parts=fields[i].split(' ');
   if(!rel||parts.length!==5)throw Error('invalid git record');
   if(reserved(rel)||!scope.some(p=>rel===p||rel.startsWith(p+'/'))){outside++;continue;}
   if(exact!==undefined&&exact!==rel)continue;
   files.push({path:rel,status:parts[4],before:parts[2],after:parts[3]});
 }
 return {base,head,outside,count:files.length,files:files.slice(offset,offset+500),truncated:files.length>offset+500,nextOffset:files.length>offset+500?offset+500:null};
}
function pin(git,dir,scope){
 const view=changes(git,dir,scope);
 const object=require('./codebase-git.cjs').oid;
 return {base:object(view.base),head:object(view.head),scope:require('./runner-receipts.cjs').hash(scope)};
}
function read(git,dir,scope,ref,{changePath,part='diff',offset=0,encoding='base64',expectedSha256}){
 if(!ref||ref.scope!==require('./runner-receipts.cjs').hash(scope))throw Error('Изменилась область чтения');
 if(typeof changePath!=='string'||!Number.isSafeInteger(offset)||offset<0||!['diff','before','after'].includes(part))throw Error('Неверная страница изменения');
 const row=changes(git,dir,scope,ref,0,changePath).files[0];
 if(!row){
  // A missing diff row is not a permission verdict. Only give the hint for
  // explicit review inputs, without probing for files outside the snapshot.
  if(scope.includes(changePath)&&!reserved(changePath))
   throw Error('Для этого пути нет записи в списке изменений Git. Проверьте точный путь. Для неизменённого файла используйте file_read и сверьте SHA-256 с манифестом ревью.');
  throw Error('Файл недоступен для этого ревью');
 }
 const host=require('./codebase-git.cjs');
 host.filePath(row.path);
 const blob=part==='diff'?null:host.oid(row[part]);
 if(blob&&/^0+$/.test(blob))return {part,path:row.path,missing:true,base:ref.base,head:ref.head};
 const args=blob?['cat-file','blob',blob]:['diff','--no-ext-diff','--no-textconv','--no-renames','--no-color','--full-index','--binary',ref.base,ref.head,'--',row.path];
 let bytes;
 try{bytes=host.git(dir,args,{buffer:true,env:{GIT_LITERAL_PATHSPECS:'1',GIT_OPTIONAL_LOCKS:'0',GIT_NO_REPLACE_OBJECTS:'1'}});}
 catch{throw Error('Снимок недоступен или превышает ограничение чтения Git');}
 const crypto=require('node:crypto');
 if(blob&&crypto.createHash(blob.length===40?'sha1':'sha256').update('blob '+bytes.length+'\0').update(bytes).digest('hex')!==blob)throw Error('Неверный объект Git');
 if(offset>bytes.length)throw Error('Смещение вне снимка');
 if(!['base64','utf8'].includes(encoding))throw Error('Неизвестный формат страницы');
 const digest=b=>crypto.createHash('sha256').update(b).digest('hex');
 const sha256=digest(bytes);
 if((expectedSha256!==undefined&&expectedSha256!==sha256)||(encoding==='utf8'&&offset>0&&!expectedSha256))throw Error('Сверьте SHA-256 снимка перед продолжением');
 let stop=Math.min(bytes.length,offset+8192);
 if(encoding==='utf8'){
  while(stop>offset&&stop<bytes.length&&(bytes[stop]&192)===128)stop--;
  if(stop===offset&&offset<bytes.length)throw Error('Неверная граница UTF-8');
 }
 const page=bytes.subarray(offset,stop);
 const content=encoding==='base64'?{base64:page.toString('base64')}:{text:page.toString('utf8')};
 if(encoding==='utf8'&&(page.includes(0)||!Buffer.from(content.text).equals(page)))throw Error('Нужны исходные байты. Используйте base64');
 if(encoding==='base64'&&!Buffer.from(content.base64,'base64').equals(page))throw Error('Нарушена целостность страницы');
 const end=offset+page.length;
 return {part,path:row.path,base:ref.base,head:ref.head,blob,sha256,size:bytes.length,pageSha256:digest(page),pageBytes:page.length,encoding,
   offset,...content,nextOffset:end<bytes.length?end:null};
}
module.exports={changes,pin,read};
