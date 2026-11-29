const fs=require('node:fs');
module.exports=Store=>{
  const cache=new Map();
  function messages(store){
    const p=store.resolve('chats/messages.json');let stat;try{stat=fs.statSync(p);}catch(e){if(e.code==='ENOENT')return [];throw e;}
    if(stat.size>128*1024*1024)throw Error('История больше 128 MiB. Чтение такой истории пока не поддерживается.');
    const key=[stat.size,stat.mtimeMs,stat.ctimeMs,stat.ino].join(':'),old=cache.get(store.root);if(old?.key===key)return old.messages;
    const data=JSON.parse(fs.readFileSync(p,'utf8'));if(!Array.isArray(data)||data.some(m=>!m||typeof m.id!=='string'||typeof m.text!=='string'||typeof m.role!=='string'))throw Error('Повреждён формат истории чата');
    const after=fs.statSync(p);if(key===[after.size,after.mtimeMs,after.ctimeMs,after.ino].join(':')){cache.set(store.root,{key,messages:data});if(cache.size>4)cache.delete(cache.keys().next().value);}
    return data;
  }
  Object.assign(Store.prototype,{
    chatPage({beforeId=null,limit=40,query=''}={}){
      if(!Number.isInteger(limit)||limit<1||limit>100||typeof query!=='string'||query.length>300||beforeId!==null&&typeof beforeId!=='string')throw Error('Некорректная страница чата');
      const all=messages(this),q=query.trim().toLocaleLowerCase('ru');let end=all.length;
      if(beforeId!==null){end=all.findIndex(m=>m.id===beforeId);if(end<0)throw Error('Сообщение, от которого открыта страница, отсутствует. Вернитесь к последним сообщениям.');}
      const matching=all.filter(m=>!q||m.text.toLocaleLowerCase('ru').includes(q));
      const candidates=all.slice(0,end).filter(m=>!q||m.text.toLocaleLowerCase('ru').includes(q)),page=candidates.slice(-limit);
      return {entries:page.map(m=>{const match=q?m.text.toLocaleLowerCase('ru').indexOf(q):0,offset=Math.max(0,match-1000);return {id:m.id,role:m.role,createdAt:m.createdAt,partial:!!m.partial,text:m.text.slice(offset,offset+8000),offset,totalChars:m.text.length,truncated:offset>0||m.text.length>offset+8000};}),total:matching.length,totalMessages:all.length,nextBeforeId:candidates.length>limit?page[0].id:null,beforeId,query};
    },
    chatRead(id,offset=0,maxChars=24000){
      if(typeof id!=='string'||!Number.isInteger(offset)||offset<0||!Number.isInteger(maxChars)||maxChars<1||maxChars>24000)throw Error('Некорректная часть сообщения');
      const m=messages(this).find(m=>m.id===id);if(!m)throw Error('Сообщение не найдено');
      return {id:m.id,role:m.role,createdAt:m.createdAt,text:m.text.slice(offset,offset+maxChars),offset,totalChars:m.text.length,nextOffset:offset+maxChars<m.text.length?offset+maxChars:null};
    }
  });
};
