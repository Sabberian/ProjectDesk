const path=require('node:path');
const runtimeFiles=new Set(['main.cjs','engine.cjs','desktop.cjs','ipc-methods.cjs','mcp.cjs','preload.cjs','package.json','package-lock.json']);
const runtimeDirectories=new Set(['lib','ui','assets','node_modules']);
function ignore(file){const relative=file.replaceAll('\\','/').replace(/^\/+/, '');if(!relative)return false;return !runtimeFiles.has(relative)&&!runtimeDirectories.has(relative.split('/')[0]);}
async function pack(){const {packager}=await import('@electron/packager');const version=require('../package.json').version;return packager({dir:path.join(__dirname,'..'),name:'ProjectDesk',platform:'win32',arch:'x64',icon:path.join(__dirname,'../assets/app.ico'),win32metadata:{FileDescription:'Project Desk',ProductName:'Project Desk'},out:path.join(__dirname,'../dist/v'+version),overwrite:true,asar:false,ignore});}
if(require.main===module)pack().then(result=>console.log('Packaged:',result.join('\n'))).catch(error=>{console.error(error);process.exitCode=1;});
module.exports={ignore};
