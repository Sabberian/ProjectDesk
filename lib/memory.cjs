const fs=require('node:fs');
const {randomUUID}=require('node:crypto');
const kinds=['fact','hypothesis','decision','practice'],statuses=['active','stale','superseded'];
function encode(data){
  if(!kinds.includes(data.kind)||!statuses.includes(data.status))throw Error('Неизвестный тип или статус памяти');
  if(typeof data.title!=='string'||!data.title.trim()||data.title.length>300||/[\r\n]/.test(data.title))throw Error('Укажите название до 300 символов без переносов строк');
  if(typeof data.text!=='string'||data.text.length>100000)throw Error('Текст памяти — до 100000 символов');
  const meta={title:data.title.trim(),kind:data.kind,status:data.status,source:String(data.source||'').slice(0,2000),verifiedAt:data.verifiedAt||null,related:String(data.related||'').slice(0,2000)};
  if(meta.verifiedAt&&!/^\d{4}-\d{2}-\d{2}$/.test(meta.verifiedAt))throw Error('Дата проверки: YYYY-MM-DD');
  return '<!-- project-desk-memory '+JSON.stringify(meta).replaceAll('<','\\u003c').replaceAll('>','\\u003e')+' -->\n# '+meta.title+'\n\n'+data.text;
}
function decode(text){const m=text.match(/^<!-- project-desk-memory (\{[^\n]*\}) -->\r?\n# [^\n]*\r?\n\r?\n/);if(!m)return null;try{const d=JSON.parse(m[1]);if(!kinds.includes(d.kind)||!statuses.includes(d.status)||typeof d.title!=='string')return null;return {...d,text:text.slice(m[0].length)};}catch{return null;}}
module.exports=Store=>Object.assign(Store.prototype,{
  memoryList({status,kind,limit=50,offset=0}={}){
    if(status&&!statuses.includes(status)||kind&&!kinds.includes(kind)||!Number.isInteger(limit)||limit<1||limit>100||!Number.isInteger(offset)||offset<0)throw Error('Некорректный фильтр памяти');
    const all=[];for(const d of this.documents().filter(d=>d.section==='knowledge')){const p=this.resolve(d.path);if(fs.statSync(p).size>512000)continue;const info=this.documentInfo(d.path),item=decode(info.text);if(item&&(!status||item.status===status)&&(!kind||item.kind===kind))all.push({...item,path:d.path,hash:info.hash});}
    all.sort((a,b)=>a.title.localeCompare(b.title));return {entries:all.slice(offset,offset+limit),total:all.length,nextOffset:offset+limit<all.length?offset+limit:null};
  },
  memorySave(data,actor='agent'){
    const relative=data.path||`knowledge/memory/${randomUUID()}.md`;
    if(!/^knowledge\/memory\/[\w-]+\.md$/.test(relative))throw Error('Записи памяти хранятся в knowledge/memory/');
    if(fs.existsSync(this.resolve(relative))&&!data.expectedHash)throw Error('Сначала прочитайте запись и передайте expectedHash');
    return this.writeDocument(relative,encode(data),actor,data.expectedHash);
  }
});
module.exports.encode=encode;module.exports.decode=decode;


