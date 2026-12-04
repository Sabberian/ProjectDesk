// Invoked only inside the admitted sandbox stage; never installs or publishes.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawnSync}=require('node:child_process');
(async()=>{
 const root=path.resolve(__dirname,'..'),version=require('../package.json').version;
 if(process.env.PROJECT_DESK_CONSENT_BUILD_STAGE!==root)throw Error('Missing isolated stage contract');
 const {packager}=await import('@electron/packager');
 await packager({dir:root,name:'ProjectDesk',platform:'win32',arch:'x64',electronVersion:require('electron/package.json').version,electronZipDir:path.join(root,'.cache/electron'),icon:path.join(root,'assets/app.ico'),win32metadata:{FileDescription:'Project Desk diagnostic candidate',ProductName:'Project Desk'},out:path.join(root,'dist/v'+version),overwrite:false,asar:false,ignore:require('./pack.cjs').ignore});
 const result=spawnSync(process.execPath,[path.join(__dirname,'installer.cjs')],{cwd:root,env:{...process.env,ELECTRON_BUILDER_CACHE:path.join(root,'.cache/builder')},stdio:'inherit',windowsHide:true});
 if(result.error)throw result.error;if(result.status!==0)throw Error('Installer failed: '+result.status);
 const file=path.join(root,'dist/installers/v'+version,`ProjectDesk-Setup-${version}.exe`),size=fs.statSync(file).size;
 if(size>200*1024*1024)throw Error('Installer exceeds export budget');
 fs.writeFileSync(path.join(root,'candidate.json'),JSON.stringify({version,kind:'diagnostic-only',installer:path.relative(root,file),size,sha256:crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')},null,2));
})().catch(error=>{console.error(error);process.exitCode=1;});
