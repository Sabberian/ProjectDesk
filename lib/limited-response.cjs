// Bound network metadata before decoding; checking text.length afterward is too late.
async function text(response,limit){
 if(!Number.isSafeInteger(limit)||limit<1)throw Error('Invalid response limit');
 if(!response.body)throw Error('Пустой ответ сервиса обновлений');
 const reader=response.body.getReader(),parts=[];let size=0;
 try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>limit)throw Error('Ответ сервиса обновлений превышает допустимый размер');parts.push(Buffer.from(value));}return Buffer.concat(parts,size).toString('utf8');}
 catch(error){await reader.cancel().catch(()=>{});throw error;}
 finally{parts.length=0;reader.releaseLock();}
}
module.exports={text};
