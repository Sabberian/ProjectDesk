const path=require('node:path'),fs=require('node:fs');
const runtimeFiles=new Set(['main.cjs','engine.cjs','desktop.cjs','ipc-methods.cjs','mcp.cjs','preload.cjs','package.json','package-lock.json']);
const runtimeDirectories=new Set(['lib','ui','assets','node_modules']);
function ignore(file){const relative=file.replaceAll('\\','/').replace(/^\/+/, '');if(!relative)return false;return !runtimeFiles.has(relative)&&!runtimeDirectories.has(relative.split('/')[0]);}
async function pack({loadPackager=()=>import('@electron/packager')}={}){
 const version=require('../package.json').version;
 const root=fs.realpathSync.native(path.resolve(__dirname,'..'));
 const options={dir:root,name:'ProjectDesk',platform:'win32',arch:'x64',icon:path.join(root,'assets/app.ico'),win32metadata:{FileDescription:'Project Desk',ProductName:'Project Desk'},out:path.join(root,'dist/v'+version),overwrite:true,asar:false,ignore};
 if(process.env.PD_OFFLINE_ELECTRON_ROOT){
  const {PIN,select,packOffline}=require('./offline-electron.cjs'),{windowsIO}=require('./windows-io.cjs'),{withArchiveLock}=require('./offline-electron-lock.cjs');
  const inputRoot=process.env.PD_OFFLINE_ELECTRON_ROOT,request={inputRoot,zipPath:path.win32.join(inputRoot,PIN.file),version:PIN.version,platform:PIN.platform,arch:PIN.arch};
  select(request);return withArchiveLock(request.zipPath,()=>packOffline(request,options,windowsIO(),loadPackager));
 }
 const {packager}=await loadPackager();return packager(options);
}
if(require.main===module)pack().then(result=>console.log('Packaged:',result.join('\n'))).catch(error=>{console.error(error);process.exitCode=1;});
module.exports={ignore,pack};
