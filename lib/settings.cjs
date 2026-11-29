const fs=require('node:fs'),path=require('node:path'),{randomUUID}=require('node:crypto'),{atomic}=require('./store.cjs');
function validate(value){if(!value||typeof value!=='object'||!Array.isArray(value.projects)||value.projects.some(p=>!p||typeof p.root!=='string'||!path.isAbsolute(p.root)||typeof p.id!=='string'))throw Error('Некорректные настройки');return {...value,limitEnabled:value.limitEnabled!==false};}
function read(file){if(fs.statSync(file).size>4*1024*1024)throw Error('Слишком большой файл настроек');return validate(JSON.parse(fs.readFileSync(file,'utf8')));}
function load(file){
  if(!fs.existsSync(file))return {settings:{projects:[],limitEnabled:true},notice:null};
  try{return {settings:read(file),notice:null};}catch{
    const archived=file+'.corrupt-'+randomUUID()+'.json';fs.copyFileSync(file,archived,fs.constants.COPYFILE_EXCL);
    let settings;try{settings=read(file+'.previous');}catch{settings={projects:[],limitEnabled:true};}
    atomic(file,settings);return {settings,notice:'Настройки восстановлены из последней корректной копии, если она доступна. Исходный файл сохранён как '+path.basename(archived)+'. Папки проектов не изменены; при необходимости открой их заново.'};
  }
}
function save(file,value){validate(value);if(fs.existsSync(file)){try{read(file);atomic(file+'.previous',fs.readFileSync(file));}catch(e){if(e.code==='ENOSPC'||e.code==='EACCES'||e.code==='EPERM')throw e;}}atomic(file,value);}
module.exports={load,save,validate};
