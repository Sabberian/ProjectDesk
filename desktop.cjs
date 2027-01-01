const {app,BrowserWindow,ipcMain,dialog,protocol,net,Menu}=require('electron');
const path=require('node:path'),{spawn}=require('node:child_process'),{pathToFileURL}=require('node:url'),{ServiceClient}=require('./lib/service-rpc.cjs');
protocol.registerSchemesAsPrivileged([{scheme:'projectfile',privileges:{standard:true,secure:true,supportFetchAPI:true,stream:true}}]);
const home=process.env.PROJECT_DESK_USER_DATA||app.getPath('userData');app.setPath('userData',home);if(!app.requestSingleInstanceLock()){app.quit();return;}let win,connecting,retry,quitting=false,userStopped=false,requestedUpdate=null;
function readRoute(args){
 const flag=args.find(arg=>arg.startsWith('--desk-open='));
 if(!flag||flag.length>3000)return null;
 try{const route=JSON.parse(Buffer.from(flag.slice(12),'base64url').toString('utf8'));if(typeof route.request==='string')return {request:route.request};if(['plan','report'].includes(route.tab))return {tab:route.tab};}catch{}
 return null;
}
let launchRoute=readRoute(process.argv);
app.on('second-instance',(_event,args)=>{win?.show();win?.focus();const route=readRoute(args);if(route){launchRoute=route;send('deskRoute',route);}});
function send(event,data){if(win&&!win.isDestroyed())win.webContents.send(event,data);}
const client=new ServiceClient(home,{desktop:true,event:(event,data)=>{if(event==='updateExit'&&requestedUpdate===data.id&&data.desktopPid===process.pid){userStopped=true;clearTimeout(retry);setTimeout(()=>app.quit(),100);}if(event==='updateApplyFailed'&&requestedUpdate===data.id)requestedUpdate=null;send(event,data);},ui:(method,options)=>{if(method==='confirmLocal')return dialog.showMessageBox(win,options);if(method==='openDialog')return dialog.showOpenDialog(win,options);if(method==='saveDialog')return dialog.showSaveDialog(win,options);throw Error('Неизвестный диалог');},disconnected:()=>{send('serviceStatus',{connected:false,stopped:userStopped});if(!quitting&&!userStopped&&!requestedUpdate){clearTimeout(retry);retry=setTimeout(()=>connect().catch(()=>{}),1500);}}});
function startBackgroundService(){
 const args=app.isPackaged?['--service']:[__dirname,'--service'];
 const env={...process.env,PROJECT_DESK_USER_DATA:home};
 delete env.ELECTRON_RUN_AS_NODE;
 delete env.NODE_OPTIONS;
 const child=spawn(process.execPath,args,{env,detached:true,stdio:'ignore',windowsHide:true});
 child.once('error',error=>console.error('Project Desk: service launch failed',error.code));
 child.unref();
}
async function connect(){
 if(client.connected)return client;
 if(connecting)return connecting;
 connecting=(async()=>{
  const started=Date.now();
  let deadline=started+60000,attempt=0;
  const progress=phase=>send('startupProgress',{phase,attempt,elapsedMs:Date.now()-started});
  let launched=false;
  while(!quitting&&!userStopped&&Date.now()<deadline){
   try{
    attempt++;await client.connect(Math.min(5000,Math.max(1,deadline-Date.now())));
   }catch(error){
    if(Date.now()-started>=4500)progress(['ENOENT','ECONNREFUSED'].includes(error.code)?'launch':'handshake');
    if(!launched&&!quitting&&!userStopped&&['ENOENT','ECONNREFUSED'].includes(error.code)){
     startBackgroundService();
     launched=true;
     deadline=started+150000;
    }
    await new Promise(resolve=>setTimeout(resolve,300));
    continue;
   }
   progress('connected');send('serviceStatus',{connected:true,pid:client.pid});
   return client;
  }
  throw Error('Фоновая служба не ответила за '+(deadline-started)/1000+' секунд');
 })().finally(()=>connecting=null);
 return connecting;
}
const methods=require('./ipc-methods.cjs');for(const method of methods)ipcMain.handle(method,async(_event,...args)=>{try{if(userStopped&&method==='serviceStatus')return {ok:true,value:{connected:false,background:true,stopped:true}};if(userStopped&&method==='serviceShutdown')return {ok:true,value:{stopping:true}};if(userStopped&&method!=='serviceStart')throw Error('Служба остановлена. Нажмите «Запустить службу»');if(method==='serviceStart'){userStopped=false;await connect();return {ok:true,value:{connected:true,pid:client.pid}};}if(method==='serviceShutdown')userStopped=true;await connect();if(method==='memoryProcessState')return {ok:true,value:await client.call(method,process.pid)};if(method==='updateStartApply'){requestedUpdate=args[0];clearTimeout(retry);try{return {ok:true,value:await client.call(method,args[0],process.pid)};}catch(error){requestedUpdate=null;throw error;}}if(method==='updateApply'){userStopped=true;clearTimeout(retry);try{const value=await client.call(method,args[0],process.pid);setTimeout(()=>app.quit(),100);return {ok:true,value};}catch(error){userStopped=false;if(!client.connected)retry=setTimeout(()=>connect().catch(()=>{}),1500);throw error;}}return {ok:true,value:await client.call(method,...args)};}catch(error){return {ok:false,error:error.message};}});
app.whenReady().then(async()=>{Menu.setApplicationMenu(null);protocol.handle('projectfile',async request=>{try{await connect();const resolved=await client.call('fileResolve',request.url),response=await net.fetch(pathToFileURL(resolved.path).href),headers=new Headers(response.headers);if(resolved.type)headers.set('Content-Type',resolved.type);return new Response(response.body,{status:response.status,headers});}catch{return new Response('Forbidden',{status:403});}});
 win=new BrowserWindow({width:1440,height:940,minWidth:950,minHeight:650,backgroundColor:'#191a1c',title:'Project Desk',webPreferences:{preload:path.join(__dirname,'preload.cjs'),contextIsolation:true,nodeIntegration:false,sandbox:true,plugins:true,webviewTag:false}});win.setMenu(null);win.webContents.setWindowOpenHandler(()=>({action:'deny'}));win.webContents.on('will-navigate',(e,url)=>{if(!url.startsWith(pathToFileURL(path.join(__dirname,'ui/index.html')).href))e.preventDefault();});win.webContents.on('will-prevent-unload',event=>{if(dialog.showMessageBoxSync(win,{type:'question',buttons:['Остаться','Закрыть без сохранения'],defaultId:0,cancelId:0,message:'В заметке есть несохранённые изменения.'})===1)event.preventDefault();});win.on('app-command',(_event,command)=>{
   if(command==='browser-backward'||command==='browser-forward')send('historyStep',command==='browser-backward'?-1:1);
 });
 await win.loadFile(path.join(__dirname,'ui/index.html'));if(launchRoute)send('deskRoute',launchRoute);
}).catch(error=>{dialog.showErrorBox('Project Desk',error.message);app.quit();});
app.on('window-all-closed',()=>app.quit());app.on('before-quit',()=>{quitting=true;clearTimeout(retry);client.close();});
