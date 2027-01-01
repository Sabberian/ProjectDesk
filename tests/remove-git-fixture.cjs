const fs=require('node:fs'),path=require('node:path');
// Git for Windows writes immutable loose objects. Only touch disposable test files.
module.exports=function removeFixture(root){
 root=path.resolve(root);
 const parent=path.dirname(root);
 if(![path.resolve(__dirname,'../.work'),path.resolve(require('node:os').tmpdir())].includes(parent)||
    !/^(git-safety|desk-worktree)-[a-zA-Z0-9]{6}$/.test(path.basename(root)))throw Error('Unexpected fixture path');
 function walk(file){
  const stat=fs.lstatSync(file);
  if(stat.isSymbolicLink())return;
  if(stat.isDirectory()){for(const name of fs.readdirSync(file))walk(path.join(file,name));return;}
  if(stat.isFile()&&!(stat.mode&0o200)&&stat.nlink===1)fs.chmodSync(file,0o600);
 }
 if(process.platform==='win32')walk(root);
 fs.rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:100});
 if(fs.existsSync(root))throw Error('Fixture cleanup incomplete');
};