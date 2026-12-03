// Disposable byte-offset projection. The original JSON array remains authoritative.
const fs=require('node:fs'),path=require('node:path'),{createHash,randomUUID}=require('node:crypto');
const HEADER=48,RECORD=16,MAGIC=Buffer.from('PDARRAY1');
function identity(file){const s=fs.lstatSync(file);if(!s.isFile()||s.isSymbolicLink())throw Error('Архив не является обычным файлом');return createHash('sha256').update([s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs].join(':')).digest();}
function exact(fd,buffer,position){let n=0;while(n<buffer.length){const got=fs.readSync(fd,buffer,n,buffer.length-n,position+n);if(!got)throw Error('Индекс архива повреждён');n+=got;}return buffer;}
function inspect(index,stamp){let fd;try{if(!fs.lstatSync(index).isFile())return null;fd=fs.openSync(index,'r');const h=exact(fd,Buffer.alloc(HEADER),0),count=Number(h.readBigUInt64LE(40));if(!h.subarray(0,8).equals(MAGIC)||!h.subarray(8,40).equals(stamp)||!Number.isSafeInteger(count)||fs.fstatSync(fd).size!==HEADER+count*RECORD)return null;return count;}catch{return null;}finally{if(fd!==undefined)fs.closeSync(fd);}}
function build(file,index,stamp){
 const temporary=index+'.'+randomUUID()+'.tmp',input=fs.openSync(file,'r');let output,count=0,complete=false;
 try{
  output=fs.openSync(temporary,'wx');fs.writeSync(output,Buffer.alloc(HEADER));
  const buffer=Buffer.alloc(64*1024);let position=0,state='open',depth=0,quoted=false,escaped=false,start=0,parts=[];
  const white=b=>b===32||b===9||b===10||b===13;
  for(;;){const n=fs.readSync(input,buffer,0,buffer.length,null);if(!n)break;let segment=state==='value'?0:null;
   for(let i=0;i<n;i++){
    const b=buffer[i],absolute=position+i;
    if(state==='value'){
     if(quoted){if(escaped)escaped=false;else if(b===92)escaped=true;else if(b===34)quoted=false;}
     else if(b===34)quoted=true;else if(b===123||b===91)depth++;else if(b===125||b===93)depth--;
     if(depth===0&&!quoted){
      parts.push(Buffer.from(buffer.subarray(segment,i+1)));const value=JSON.parse(Buffer.concat(parts).toString('utf8'));if(!value||typeof value!=='object'||Array.isArray(value))throw Error('Некорректная запись архива');
      const record=Buffer.alloc(RECORD);record.writeBigUInt64LE(BigInt(start));record.writeBigUInt64LE(BigInt(absolute-start+1),8);fs.writeSync(output,record);count++;parts=[];segment=null;state='separator';
     }
     continue;
    }
    if(white(b))continue;
    if(state==='open'&&b===91){state='first';continue;}
    if((state==='first'||state==='separator')&&b===93){state='end';continue;}
    if(state==='separator'&&b===44){state='next';continue;}
    if((state==='first'||state==='next')&&b===123){state='value';depth=1;quoted=false;escaped=false;start=absolute;segment=i;continue;}
    throw Error('Некорректный массив сообщений архива');
   }
   if(segment!==null)parts.push(Buffer.from(buffer.subarray(segment,n)));position+=n;
  }
  if(state!=='end'||!identity(file).equals(stamp))throw Error('Архив изменился или не завершён');
  const h=Buffer.alloc(HEADER);MAGIC.copy(h);stamp.copy(h,8);h.writeBigUInt64LE(BigInt(count),40);fs.writeSync(output,h,0,h.length,0);fs.closeSync(output);output=undefined;
  fs.renameSync(temporary,index);complete=true;return count;
 }finally{fs.closeSync(input);if(output!==undefined)fs.closeSync(output);if(!complete)try{fs.unlinkSync(temporary);}catch{}}
}
function page(file,offset=0,limit=40){
 if(!fs.existsSync(file))return {messages:[],total:0,next:null};
 offset=Number.isFinite(Number(offset))?Math.max(0,Math.floor(Number(offset))):0;
 if(!Number.isInteger(limit)||limit<1||limit>100)throw Error('Некорректный размер страницы');
 const stamp=identity(file),index=path.join(path.dirname(file),'.'+path.basename(file)+'.page-index');let total=inspect(index,stamp);if(total===null)total=build(file,index,stamp);
 const input=fs.openSync(file,'r');let offsets;
 try{
  offsets=fs.openSync(index,'r');const messages=[],size=fs.fstatSync(input).size;
  for(let i=offset;i<Math.min(total,offset+limit);i++){
   const record=exact(offsets,Buffer.alloc(RECORD),HEADER+i*RECORD),start=Number(record.readBigUInt64LE()),length=Number(record.readBigUInt64LE(8));
   if(!Number.isSafeInteger(start)||!Number.isSafeInteger(length)||length<2||start<1||start+length>size)throw Error('Индекс архива повреждён');
   messages.push(JSON.parse(exact(input,Buffer.alloc(length),start).toString('utf8')));
  }
  if(!identity(file).equals(stamp))throw Error('Архив изменился. Откройте страницу снова.');
  return {messages,total,next:offset+limit<total?offset+limit:null};
 }finally{fs.closeSync(input);if(offsets!==undefined)fs.closeSync(offsets);}
}
module.exports={page};
