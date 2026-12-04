const fs=require('node:fs'),path=require('node:path');
function assertSpace(destination,bytes,{statfs=fs.statfsSync,reserve=64*1024**2}={}){
 if(!Number.isSafeInteger(bytes)||bytes<0)throw Error('Invalid copy size');
 let existing=path.resolve(destination);
 while(!fs.existsSync(existing)){const parent=path.dirname(existing);if(parent===existing)throw Error('Copy volume is unavailable');existing=parent;}
 const info=statfs(existing,{bigint:true}),available=BigInt(info.bavail)*BigInt(info.bsize),required=BigInt(bytes)+BigInt(reserve);
 if(available<required)throw Error('Недостаточно места для резервной копии на '+path.parse(existing).root+': нужно '+Math.ceil(Number(required)/1024**2)+' МБ, доступно '+Math.floor(Number(available)/1024**2)+' МБ. Выберите другую папку резервных копий.');
 return {available:Number(available),required:Number(required)};
}
function existingPath(destination){let current=path.resolve(destination);while(!fs.existsSync(current)){const parent=path.dirname(current);if(parent===current)throw Error('Том недоступен');current=parent;}return fs.realpathSync(current);}
function assertAllocations(allocations,{reserve=64*1024**2,statfs=fs.statfsSync,stat=fs.statSync,purpose='всех контрольных точек'}={}){
 const volumes=new Map();for(const allocation of allocations){if(!Number.isSafeInteger(allocation.bytes)||allocation.bytes<0)throw Error('Invalid copy size');const existing=existingPath(allocation.path),key=String(stat(existing).dev),info=statfs(existing,{bigint:true}),free=BigInt(info.bavail)*BigInt(info.bsize);let volume=volumes.get(key);if(!volume){volume={volume:key,path:existing,available:free,required:BigInt(reserve),allocations:[]};volumes.set(key,volume);}volume.available=volume.available<free?volume.available:free;volume.required+=BigInt(allocation.bytes);volume.allocations.push(allocation.label);}
 for(const volume of volumes.values())if(volume.available<volume.required)throw Error('Недостаточно места для '+purpose+' на '+path.parse(volume.path).root+': нужно '+Math.ceil(Number(volume.required)/1024**2)+' МБ, доступно '+Math.floor(Number(volume.available)/1024**2)+' МБ');
 return [...volumes.values()].map(v=>({...v,available:Number(v.available),required:Number(v.required)}));
}
module.exports={assertSpace,assertAllocations};
