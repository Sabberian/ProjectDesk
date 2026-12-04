const fs=require('node:fs');
// Inspect headers before asking Chromium to decode. Unsupported/large images stay files.
function dimensions(b){
 if(b.length>=24&&b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return [b.readUInt32BE(16),b.readUInt32BE(20)];
 if(b.length>=30&&b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP'){
  const kind=b.toString('ascii',12,16);
  if(kind==='VP8X')return [1+b.readUIntLE(24,3),1+b.readUIntLE(27,3)];
  if(kind==='VP8 '&&b[23]===157&&b[24]===1&&b[25]===42)return [b.readUInt16LE(26)&16383,b.readUInt16LE(28)&16383];
  if(kind==='VP8L'&&b[20]===47)return [1+((b[22]&63)<<8|b[21]),1+((b[24]&15)<<10|b[23]<<2|b[22]>>6)];
 }
 if(b[0]===255&&b[1]===216){for(let i=2;i+4<=b.length;){if(b[i++]!==255)return null;while(b[i]===255)i++;const marker=b[i++];if(marker===217||marker===218)return null;if(marker===1||marker>=208&&marker<=215)continue;if(i+2>b.length)return null;const length=b.readUInt16BE(i);if(length<2||i+length>b.length)return null;if([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker)&&length>=7)return [b.readUInt16BE(i+5),b.readUInt16BE(i+3)];i+=length;}}
 return null;
}
function metadata(store,relative){
 if(typeof relative!=='string'||!/^files\/attachments\/[a-f0-9-]{36}\/[^/\\:]+$/.test(relative)||relative.endsWith('/.')||relative.endsWith('/..'))throw Error('Недопустимый путь вложения');
 const file=store.resolve(relative),stat=fs.statSync(file);if(!stat.isFile()||stat.size>25*1024**2)throw Error('Вложение недоступно');
 let size=null;if(/\.(png|jpe?g|webp)$/i.test(relative)&&stat.size<=8*1024**2){const b=Buffer.alloc(Math.min(stat.size,256*1024)),fd=fs.openSync(file,'r');try{const n=fs.readSync(fd,b,0,b.length,0);size=dimensions(b.subarray(0,n));}finally{fs.closeSync(fd);}}
 return {name:relative.split('/').at(-1),bytes:stat.size,preview:!!(size&&size[0]>0&&size[1]>0&&size[0]<=8192&&size[1]<=8192&&size[0]*size[1]<=4*1024**2)};
}
module.exports={metadata,dimensions};
