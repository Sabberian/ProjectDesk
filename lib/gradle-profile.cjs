'use strict';
const fs=require('node:fs'),path=require('node:path');
const {hash,manifest}=require('./runner-receipts.cjs');
const {digest}=require('./backups.cjs');
const jdkPin='b2c417189cf0d6137977b401dff25af81312dca96e4d68a725073e6f4577d07f';
function verifyJdk(){
 const home=path.join(process.env.LOCALAPPDATA,'Programs','ProjectDeskTools','PrismJava-21.0.7');
 if(fs.realpathSync.native(home)!==home||hash(manifest(home))!==jdkPin)throw Error('Не совпал состав JDK 21.0.7');
 return home;
}
function prepare({store,plan,identity,args,binary},jdk=verifyJdk){
 if(!identity.taskId||!identity.workId||!identity.workerId||!identity.projectId||plan?.environment!=='gradle21'||args.environment!=='gradle21')
  throw Error('Назначение не привязано к профилю Gradle 21');
 const cwd=args.cwd,dir=path.posix.dirname(cwd);
 if(!/^files\/[a-zA-Z0-9_./-]+$/.test(cwd)||cwd.split('/').some(x=>!x||x.startsWith('.')||x.endsWith('.'))||
    !plan.writePaths.some(p=>p===cwd||cwd.startsWith(p+'/')))throw Error('Нужна рабочая папка в writePaths');
 const key=hash([identity.projectId,identity.workId,identity.taskId,cwd]).slice(0,24);
 const relative=dir+'/Temp/gradle-'+key;
 if(!plan.writePaths.some(p=>p===relative||relative.startsWith(p+'/'))||relative.toLowerCase().startsWith(cwd.toLowerCase()+'/'))throw Error('Разрешите отдельный соседний каталог Temp в writePaths');
 const root=store.resolve(relative),home=store.resolve(relative+'/home'),cache=store.resolve(relative+'/gradle'),tmp=store.resolve(relative+'/tmp');
 const java=jdk();
 if(binary.file!==path.join(java,'bin','java.exe'))throw Error('Программа профиля должна совпадать с проверенным java.exe');
 const argv=args.argv;
 let inputs,command;
 if(argv.length===1&&argv[0]==='-version'){command=argv;inputs=[];}
 else{
  if(argv.length<1||!argv.every(v=>/^[A-Za-z][A-Za-z0-9_:-]{0,80}$/.test(v)||v==='--offline'))throw Error('Укажите только задачи Gradle и необязательный --offline');
  const wrapper='gradle/wrapper/gradle-wrapper.jar';
  inputs=[wrapper,'gradle/wrapper/gradle-wrapper.properties'].map(f=>digest(store.resolve(cwd+'/'+f)));
  command=['-classpath',wrapper,'org.gradle.wrapper.GradleWrapperMain','--no-daemon','--project-cache-dir',path.join(root,'project'),...argv];
 }
 for(const name of ['init.d','init.gradle','init.gradle.kts','gradle.properties'])if(fs.existsSync(path.join(cache,name)))throw Error('Обнаружена пользовательская конфигурация Gradle');
 const vars={JAVA_HOME:java,GRADLE_USER_HOME:cache,HOME:home,USERPROFILE:home,TEMP:tmp,TMP:tmp,LOCALAPPDATA:path.join(home,'Local'),APPDATA:path.join(home,'Roaming')};
 for(const name of ['home/Local','home/Roaming','project'])store.resolve(relative+'/'+name);
 const finalArgs=['-Duser.home='+home,'-Djava.io.tmpdir='+tmp,...command];
 const preparation=fs.existsSync(path.join(cache,'caches','modules-2','files-2.1'))?'unverified':'cold';
 const summary={profile:'gradle21',preparation,jdkPin,key,relative,inputs,offline:argv.includes('--offline'),timeoutSec:360,fingerprint:hash([vars,finalArgs,inputs,plan])};
 return {summary,vars,argv:finalArgs,activate(){
  for(const name of ['home','tmp','gradle','home/Local','home/Roaming','project']){
   const file=store.resolve(relative+'/'+name);
   fs.mkdirSync(file,{recursive:true});
   if(fs.realpathSync.native(file)!==file)throw Error('Изменился путь профиля');
  }
 }};
}
module.exports={prepare,verifyJdk};
