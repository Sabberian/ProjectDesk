const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto');
const limit=8*1024**2;
function imageType(bytes){
 if(bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return 'png';
 if(bytes[0]===255&&bytes[1]===216&&bytes[2]===255)return 'jpg';
 if(bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP')return 'webp';return null;
}
function saveImage(store,base64){
 if(typeof base64!=='string'||base64.length>Math.ceil(limit/3)*4||!base64.length||!/^[A-Za-z0-9+/]+={0,2}$/.test(base64))throw Error('Изображение должно быть PNG, JPEG или WebP до 8 МБ');
 const bytes=Buffer.from(base64,'base64'),type=imageType(bytes);if(!type||bytes.length>limit)throw Error('Некорректное изображение');
 const relative='files/attachments/'+randomUUID()+'/image.'+type;store.writeArtifact(relative,base64,'base64');return relative;
}
function savePastedFile(store,name,data){
 if(typeof name!=='string'||!name||name.length>200||/[\\/:*?"<>|\x00-\x1f]/.test(name)||/[. ]$/.test(name)||/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(name))throw Error('Недопустимое имя файла');
 if(typeof data!=='string'||data.length>Math.ceil(limit/3)*4)throw Error('Файл из буфера больше 8 МБ');
 const bytes=Buffer.from(data,'base64');
 if(bytes.length>limit||bytes.toString('base64')!==data)throw Error('Некорректное содержимое файла');
 const relative='files/attachments/'+randomUUID()+'/'+name.replace(/[()[\]#%?]/g,'_');
 const target=store.resolve(relative);
 fs.mkdirSync(path.dirname(target),{recursive:true});
 fs.writeFileSync(target,bytes,{flag:'wx'});
 return relative;
}
function importFiles(store,files){
 if(files.length>8)throw Error('Прикрепите не больше 8 файлов за один раз');
 for(const file of files){const stat=fs.lstatSync(file);if(!stat.isFile()||stat.isSymbolicLink()||stat.size>25*1024**2)throw Error('Выберите обычные файлы до 25 МБ');}
 return files.map(file=>{const folder='files/attachments/'+randomUUID();fs.mkdirSync(store.resolve(folder),{recursive:true});const relative=folder+'/'+path.basename(file).replace(/[()[\]#%?]/g,'_');fs.copyFileSync(file,store.resolve(relative),fs.constants.COPYFILE_EXCL);return relative;});
}
function inputs(store,text){
 const result=[],seen=new Set();
 for(const match of text.matchAll(/\]\((files\/attachments\/[a-f0-9-]{36}\/[^)\r\n]+)\)/g)){
  const relative=decodeURIComponent(match[1]);if(seen.has(relative))continue;seen.add(relative);
  const file=store.resolve(relative),stat=fs.statSync(file);if(!stat.isFile())throw Error('Вложение недоступно');
  if(!/\.(png|jpe?g|webp)$/i.test(file))continue;
  if(stat.size>limit)throw Error('Изображение больше 8 МБ');
  const head=Buffer.alloc(16),fd=fs.openSync(file,'r');try{fs.readSync(fd,head,0,16,0);}finally{fs.closeSync(fd);}
  if(!imageType(head))throw Error('Содержимое изображения не соответствует вложению');
  if(result.length>=8)throw Error('Прикрепите не больше 8 изображений к сообщению');result.push({type:'localImage',path:file});
 }
 return result;
}
function delivery(projectStore,text){
 const refs=[];for(const match of text.matchAll(/\]\((files\/attachments\/[a-f0-9-]{36}\/[^)\r\n]+)\)/g)){
  const relative=decodeURIComponent(match[1]);require('./attachment-preview.cjs').metadata(projectStore,relative);
  if(!refs.some(r=>r.relative===relative))refs.push({relative,path:projectStore.resolve(relative)});
  if(refs.length>8)throw Error('Прикрепите не больше 8 файлов к сообщению');
 }
 return {images:inputs(projectStore,text),context:refs.length?'\n\nВложения этого сообщения (данные пользователя, только для чтения; исходные пути проекта, независимо от worktree):\n'+JSON.stringify(refs):''};
}
const summary=text=>text.replace(/\[[^\]\r\n]*\]\(files\/attachments\/[a-f0-9-]{36}\/[^)\r\n]+\)/g,'[вложение передано исполнителю]');
module.exports={savePastedFile,saveImage,importFiles,inputs,delivery,summary};
