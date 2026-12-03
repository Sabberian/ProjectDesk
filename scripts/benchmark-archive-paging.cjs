const fs=require('node:fs'),path=require('node:path'),{spawnSync}=require('node:child_process');
const paging=require('../lib/json-array-page.cjs');
if(process.argv[2]==='--sample'){
 const mode=process.argv[3],file=process.argv[4];if(!['legacy','indexed'].includes(mode))throw Error('Unknown sample');
 if(mode==='indexed')paging.page(file,0); // Cold indexing is measured separately.
 global.gc?.();const before=process.memoryUsage(),start=performance.now();let readBytes=0;
 const read=fs.readSync;fs.readSync=function(...args){const n=read(...args);if(mode==='indexed')readBytes+=n;return n;};
 let result;try{for(let i=0;i<5;i++){const offset=10000+i*40;if(mode==='legacy')readBytes+=fs.statSync(file).size;result=mode==='legacy'?JSON.parse(fs.readFileSync(file,'utf8')).slice(offset,offset+40):paging.page(file,offset).messages;if(result.length!==40||result[0].id!==String(offset))throw Error('Page differs');}}finally{fs.readSync=read;}
 const after=process.memoryUsage(),elapsedMs=performance.now()-start;global.gc?.();console.log(JSON.stringify({mode,before,after,afterGC:process.memoryUsage(),readBytes,elapsedMs}));
}else{
 const root=fs.mkdtempSync(path.resolve(__dirname,'../.work/archive-benchmark-')),file=path.join(root,'messages.json'),fd=fs.openSync(file,'wx');
 try{fs.writeSync(fd,'[');for(let i=0;i<20000;i++)fs.writeSync(fd,(i?',':'')+JSON.stringify({id:String(i),role:'assistant',text:'Archive message 😀 '.repeat(60)}));fs.writeSync(fd,']');}finally{fs.closeSync(fd);}
 const coldStart=performance.now();const first=paging.page(file,0);if(first.total!==20000)throw Error('Incomplete archive');const coldIndexMs=performance.now()-coldStart;
 const samples=[];for(const mode of ['legacy','indexed']){const r=spawnSync(process.execPath,['--expose-gc',__filename,'--sample',mode,file],{encoding:'utf8',windowsHide:true,maxBuffer:1024*1024});if(r.error)throw r.error;if(r.status!==0)throw Error(r.stderr||'Sample failed');samples.push(JSON.parse(r.stdout));}
 const result={scope:'20,000-message disposable archive; five warm pages in separate sequential Node processes; memory snapshots are not process peak sampling',bytes:fs.statSync(file).size,coldIndexMs,samples};
 fs.writeFileSync(path.join(root,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify({path:root,bytes:result.bytes,coldIndexMs:Math.round(coldIndexMs),samples:samples.map(s=>({mode:s.mode,readBytes:s.readBytes,elapsedMs:Math.round(s.elapsedMs),rssAfterMiB:Math.round(s.after.rss/1048576),heapAfterMiB:Math.round(s.after.heapUsed/1048576)}))}));
}
