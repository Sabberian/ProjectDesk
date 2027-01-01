'use strict';
const pins=Object.freeze({
  "SnapshotProof.exe": "e8f8a2e0defa56376ff5c163058c08e206d03357d6360055cda1c69d0986f4ec",
  "SnapshotProof.exe.sha256": "e4528bc50251d923fe4ae7093b95d01617cfb2e5e8a3783f4df2feb702684230",
  "ArchiveProof.exe": "036f6830aff6fd8adcb1e22d1536d128c8939e77245c69ffd19c305846af1c7b",
  "ArchiveProof.exe.sha256": "e8986ad01f6031a3387b04f1bc42d33658a17bd5f7839b9a0a2cf30b0c0a1c98",
  "TokenProof.exe": "3ffba24e71666781b03e02c39803e597c6cd14d351662cb77c578b28aeddb396",
  "TokenProof.exe.sha256": "0625f762a650bd4b06f1e03ff29b167e549536a4d1eb7f093cbde2686e0be078"
});
const prefix='resources/app/lib/';
function checkFiles(rows,sources){
 const expected=new Map(sources.filter(x=>x.path.startsWith('lib/')).map(x=>[x.path.slice(4),x.sha256]));
 for(const [name,digest] of Object.entries(pins)){
  if(expected.has(name))throw Error('Generated host file in source');
  expected.set(name,digest);
 }
 if(expected.has('DeskWriter.exe'))throw Error('Unexpected writer input');
 expected.set('DeskWriter.exe',require('./writer-guard.cjs').pin);
 for(const row of rows){
  if(!row.path.toLowerCase().startsWith(prefix))continue;
  const name=row.path.slice(prefix.length);
  if(!row.path.startsWith(prefix)||!expected.has(name)||expected.get(name)!==row.sha256)
   throw Error('DeskWriter image verification failed: unexpected host image file '+name);
  expected.delete(name);
 }
 if(expected.size)throw Error('DeskWriter image verification failed: missing host image file '+[...expected.keys()][0]);
}
module.exports={pins,checkFiles};
