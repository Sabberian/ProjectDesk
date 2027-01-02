const fs=require('node:fs'),path=require('node:path');
const version=require('../package.json').version,root=path.join(__dirname,'..'),appDir=require('./package-location.cjs');
// Fixed identity: keep this GUID/appId for subsequent releases.
const guid='7e644485-f5f8-43c3-9c0b-c57e0b5f9dca';
function nsisEscape(s){return s.replaceAll('$','$$').replaceAll('"','$\\"').replaceAll('/','\\');}
function manifest(dir,relative='',files=[],dirs=[]){for(const f of fs.readdirSync(path.join(dir,relative),{withFileTypes:true})){const p=path.posix.join(relative,f.name);if(f.isSymbolicLink())throw Error('Links are not allowed in installer payload');if(f.isDirectory()){dirs.push(p);manifest(dir,p,files,dirs);}else files.push(p);}return {files,dirs};}
async function installer({builder,electronVersion,profile}={}){
  const native=require('./smoke-readonly-source.cjs');
  const verify=()=>profile==='desk-30106'?require('./ui-delivery.cjs').verify():profile==='work17-release'?require('./work17-delivery.cjs').verify():native.checkInstaller(profile);
  const before=await verify();
  const {build,Platform,Arch}=builder??require('electron-builder');
  if(!fs.existsSync(path.join(appDir,'ProjectDesk.exe')))throw Error('Сначала выполните npm run pack');
  const payload=manifest(appDir),scratch=path.resolve(root,'.work/installer-'+version);fs.mkdirSync(scratch,{recursive:true});
  const include=path.join(scratch,'preserve-data.nsh');
  const accessScript=path.resolve(root,'assets/runtime-sandbox-access.ps1');
  const accessMacro=['!macro customInstall','  InitPluginsDir','  File /oname=$PLUGINSDIR\\runtime-sandbox-access.ps1 "'+nsisEscape(accessScript)+'"','  ClearErrors',`  ExecWait '"$SYSDIR\\WindowsPowerShell\\v1.0\\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\\runtime-sandbox-access.ps1" -InstallDirectory "$INSTDIR"' $R0`,'  ${If} ${Errors}','    SetErrorLevel 3','    Quit','  ${EndIf}','  ${If} $R0 != 0','    SetErrorLevel 3','    Quit','  ${EndIf}','!macroend',''];
  const script=[...accessMacro,'!macro customInstallMode','  StrCpy $isForceCurrentInstall "1"','!macroend','','!macro customCheckAppRunning','  ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $R0','  ${If} $R0 == 0','    ${IfNot} ${Silent}','      MessageBox MB_OK|MB_ICONEXCLAMATION "Закрой Project Desk и повторно запусти установку или удаление."','    ${EndIf}','    SetErrorLevel 2','    Quit','  ${EndIf}','!macroend','','!macro customRemoveFiles','  SetOutPath $TEMP',...payload.files.map(p=>'  Delete "$INSTDIR\\'+nsisEscape(p)+'"'),'  Delete "$INSTDIR\\${UNINSTALL_FILENAME}"',...payload.dirs.sort((a,b)=>b.split('/').length-a.split('/').length).map(p=>'  RMDir "$INSTDIR\\'+nsisEscape(p)+'"'),'  RMDir "$INSTDIR"','!macroend'].join('\n');fs.writeFileSync(include,'\ufeff'+script);
  process.env.CSC_IDENTITY_AUTO_DISCOVERY='false';process.env.ELECTRON_BUILDER_COMPRESSION_LEVEL='1';
  const output=path.join(root,'dist/installers/v'+version);
  await build({targets:Platform.WINDOWS.createTarget('nsis',Arch.x64),prepackaged:appDir,publish:'never',config:{...(electronVersion?{electronVersion}:{}),appId:'io.projectdesk.desktop',productName:'Project Desk',directories:{app:root,output},compression:'normal',win:{icon:'assets/app.ico',executableName:'ProjectDesk',signAndEditExecutable:false},nsis:{guid,packElevateHelper:false,oneClick:false,perMachine:false,allowElevation:false,allowToChangeInstallationDirectory:false,createDesktopShortcut:true,createStartMenuShortcut:true,shortcutName:'Project Desk',runAfterFinish:false,deleteAppDataOnUninstall:false,differentialPackage:false,installerLanguages:['ru_RU','en_US'],displayLanguageSelector:false,include,artifactName:'ProjectDesk-Setup-${version}.exe'}}});
  if(!(await verify()).equals(before))throw Error('Installer input changed');
  const installer=path.join(output,`ProjectDesk-Setup-${version}.exe`),checksum=require('../lib/backups.cjs').digest(installer);
  fs.writeFileSync(path.join(output,'SHA256SUMS.txt'),checksum+'  '+path.basename(installer)+'\n');
  console.log('Installer:',installer);
  return installer;
}
if(require.main===module)installer({profile:process.argv.length===3&&process.argv[2]==='--desk-30106'?'desk-30106':process.argv.length===3&&process.argv[2]==='--host-only'?'host-only':process.argv.length===3&&process.argv[2]==='--work17-release'?'work17-release':null}).catch(e=>{console.error(e);process.exitCode=1;});
module.exports={installer};
