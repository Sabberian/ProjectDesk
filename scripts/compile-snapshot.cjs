'use strict';
const fs=require('node:fs'),path=require('node:path');
function compile(output,archive=false){
 const csc=path.join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe');
 const source=path.resolve(__dirname,archive==='token'?'../lib/TokenProof.cs':archive?'../lib/ArchiveProof.cs':'../lib/SnapshotProof.cs');
 require('node:child_process').execFileSync(csc,['/nologo','/target:exe','/optimize+','/out:'+output,...(archive?['/r:System.IO.Compression.dll']:[]),source],{windowsHide:true,timeout:30000});
 if(!fs.statSync(output).size)throw Error('Empty snapshot helper');
 fs.writeFileSync(output+'.sha256',require('node:crypto').createHash('sha256').update(fs.readFileSync(output)).digest('hex'));
}
module.exports={compile};