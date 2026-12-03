const fs=require('node:fs'),path=require('node:path'),net=require('node:net');
(async()=>{
  const evidence={insideWrite:false,outsideDenied:false,networkDenied:false};
  fs.writeFileSync('inside.txt','ok');
  evidence.insideWrite=fs.readFileSync('inside.txt','utf8')==='ok';
  try{fs.writeFileSync(process.argv[2],'changed');}
  catch(e){evidence.outsideDenied=['EACCES','EPERM'].includes(e.code);evidence.outsideCode=e.code;}
  evidence.networkDenied=await new Promise(resolve=>{
    const socket=net.connect(Number(process.argv[3]),'127.0.0.1');
    socket.setTimeout(3000);
    socket.once('connect',()=>{socket.destroy();resolve(false);});
    socket.once('error',e=>{evidence.networkCode=e.code;resolve(['EACCES','EPERM','ENETUNREACH','EHOSTUNREACH'].includes(e.code));});
    // A timeout/refused endpoint alone is not evidence of enforced network denial.
    socket.once('timeout',()=>{socket.destroy();resolve(false);});
  });
  fs.writeFileSync(path.join(process.cwd(),'evidence.json'),JSON.stringify(evidence));
  if(!evidence.insideWrite||!evidence.outsideDenied||!evidence.networkDenied)process.exitCode=1;
})().catch(()=>{process.exitCode=1;});
