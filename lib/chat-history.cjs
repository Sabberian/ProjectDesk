const fs=require('node:fs'),database=require('./sqlite-store.cjs');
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
      return database.chatPage(this.resolve('chats/messages.json'),{beforeId,limit,query},require('./store.cjs').rawAtomic);
    },
    chatRead(id,offset=0,maxChars=24000){
      if(typeof id!=='string'||!Number.isInteger(offset)||offset<0||!Number.isInteger(maxChars)||maxChars<1||maxChars>24000)throw Error('Некорректная часть сообщения');
      return database.chatRead(this.resolve('chats/messages.json'),id,offset,maxChars,require('./store.cjs').rawAtomic);
    }
  });
};
