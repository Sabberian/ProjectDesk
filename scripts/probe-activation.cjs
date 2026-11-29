const {_electron:electron}=require('playwright-core');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict'),{randomUUID}=require('node:crypto');
const {Store,atomic}=require('../lib/store.cjs');
const {cleanConfig}=require('../lib/tools-config.cjs');
const id=randomUUID().slice(0,8),root=path.resolve(__dirname,'../.work/import-project-'+id),profile=path.resolve(__dirname,'../.work/import-profile-'+id),s=new Store(root),project=s.create('Перенесённый проект');
const recipe={id:'sample',name:'Импортированная сборка',command:'$node',args:['build.js'],source:'files/workspace',output:'dist',agentAllowed:true};
const config=cleanConfig({connections:[{id:'sample',name:'Импортированный MCP',type:'stdio',command:'$node',args:['server.js']}],recipes:[recipe]});atomic(s.resolve('.tools/config.json'),config);atomic(path.join(profile,'settings.json'),{projects:[project],limitEnabled:true});
const env={...process.env,PROJECT_DESK_USER_DATA:profile};delete env.ELECTRON_RUN_AS_NODE;
const launch=process.argv.includes('--packaged')?{executablePath:path.join(require('./package-location.cjs'),'ProjectDesk.exe'),args:[]}:{args:[path.join(__dirname,'..')]};
(async()=>{const app=await electron.launch({...launch,env}),page=await app.firstWindow();try{
  await page.locator('.project-card').click();await page.locator('#tools-nav').click();assert.equal(await page.getByText('Нужно активировать на этом ПК',{exact:true}).count(),2);assert.equal(await page.locator('[data-run-recipe="sample"]').isDisabled(),true);
  const rejected=await page.evaluate(async root=>{try{await window.desk.invoke('runBuild',root,'sample');return false;}catch{return true;}},root);assert.equal(rejected,true);assert.equal(s.list('.builds/jobs').length,0);
  await page.evaluate(({root,recipe})=>window.desk.invoke('saveTool',root,'recipe',recipe),{root,recipe});
  const changed=JSON.parse(fs.readFileSync(s.resolve('.tools/config.json'),'utf8'));changed.recipes[0].args=['changed.js'];atomic(s.resolve('.tools/config.json'),changed);
  const state=await page.evaluate(root=>window.desk.invoke('tools',root),root);assert.equal(state.recipes[0].active,false);console.log('IMPORT_ACTIVATION_GUARD_OK');
}finally{await app.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
