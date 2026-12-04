const net=require('node:net'),fs=require('node:fs');
const port=Number(process.argv[2]),blocked=Number(process.argv[3]);
function connection(host,p){return new Promise(resolve=>{const s=net.connect(p,host);s.setTimeout(3000);s.once('connect',()=>{s.destroy();resolve('connected')});s.once('error',e=>resolve(e.code));s.once('timeout',()=>{s.destroy();resolve('timeout')});});}
(async()=>{
 const server=net.createServer(s=>s.end());await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'127.0.0.1',resolve)});
 try{
  const result={allowed:await connection('127.0.0.1',port),otherPort:await connection('127.0.0.1',blocked),otherAddress:await connection('127.0.0.2',port),ipv6:await connection('::1',port)};
  fs.writeFileSync('http-boundary.json',JSON.stringify(result));
  if(result.allowed!=='connected'||[result.otherPort,result.otherAddress,result.ipv6].some(v=>!['EACCES','EPERM'].includes(v)))process.exitCode=1;
 }finally{await new Promise(resolve=>server.close(resolve));}
})().catch(e=>{console.error(e.code||e.message);process.exitCode=1});
