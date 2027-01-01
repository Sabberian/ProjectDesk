'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {prepare}=require('../lib/gradle-profile.cjs'),{executionPlan}=require('../lib/task-plan.cjs');
function fixture(t){
 const root=fs.mkdtempSync(path.resolve('.work/gradle-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const store=new (require('../lib/store.cjs').Store)(root);
 const cwd='files/module/src',environment='gradle21',args={cwd,environment,argv:['test']};
 const identity={projectId:'p1',taskId:'t1',workId:'w1',workerId:'worker'};
 const plan=executionPlan({environment,writePaths:[cwd,'files/module/Temp']});
 const binary={file:path.join(root,'bin','java.exe')};
 fs.mkdirSync(store.resolve(cwd+'/gradle/wrapper'),{recursive:true});
 for(const ext of ['jar','properties'])fs.writeFileSync(store.resolve(cwd+'/gradle/wrapper/gradle-wrapper.'+ext),'sample');
 return {store,args,plan,identity,binary,run:()=>prepare({store,args,plan,identity,binary},()=>root)};
}
test('environment is per project and task and reusable for offline mode only within the task',t=>{
 const {identity,run,args,store}=fixture(t),a=run();assert.ok(!fs.existsSync(a.vars.TEMP));
 assert.equal(a.summary.preparation,'cold');a.activate();fs.mkdirSync(path.join(a.vars.GRADLE_USER_HOME,'caches/modules-2/files-2.1'),{recursive:true});args.argv=['--offline','test'];const b=run();
 assert.equal(b.summary.preparation,"unverified");assert.equal(b.vars.GRADLE_USER_HOME,a.vars.GRADLE_USER_HOME);
 assert.notEqual(b.summary.fingerprint,a.summary.fingerprint);
 identity.projectId='p2';assert.notEqual(run().vars.GRADLE_USER_HOME,b.vars.GRADLE_USER_HOME);
 identity.projectId='p1';identity.taskId='t2';assert.notEqual(run().vars.GRADLE_USER_HOME,b.vars.GRADLE_USER_HOME);
 identity.taskId='t1';fs.writeFileSync(path.join(a.vars.GRADLE_USER_HOME,'init.gradle'),'x');assert.throws(run,/конфигурац/);
});
test('refuse unknown profiles, changed launchers, hooks, missing grants and changed wrapper',t=>{
 const {plan,args,store,run,binary}=fixture(t);const original=run();
 fs.appendFileSync(store.resolve(args.cwd+'/gradle/wrapper/gradle-wrapper.properties'),'changed');
 assert.notEqual(run().summary.fingerprint,original.summary.fingerprint);
 assert.throws(()=>executionPlan({environment:'unknown'}));
 for(const argv of [['-I','x'],['-Duser.home=X'],['@args'],['--gradle-user-home','x']]){args.argv=argv;assert.throws(run);}
 args.argv=['-version'];plan.writePaths.pop();assert.throws(run,/Temp/);
 plan.writePaths.push('files/module/Temp');binary.file='other';assert.throws(run,/java/);
 args.cwd='files/other';assert.throws(run,/writePaths/);
});
