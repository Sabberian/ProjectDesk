const fs=require('node:fs'),path=require('node:path'),{createHash,randomUUID}=require('node:crypto');
const {atomic,json}=require('./store.cjs'),{safePath,safeRelative}=require('./backups.cjs'),{cleanConnection,connectionConfig}=require('./tools-config.cjs');
const {nativeConnection}=require('./native-mcp.cjs');
const hash=s=>createHash('sha256').update(s).digest('hex');
const legacyTaskSkill=`---
name: project-desk-tasks
description: Работа с задачами, комментариями и результатами в Project Desk. Применять при выполнении поручений проекта.
---
# Задачи Project Desk

Работу запускает поручение пользователя в чате. Доска отображает работу и не является самостоятельной очередью. Не начинай другие задачи без поручения.

Перед изменениями прочитай project_context и обязательные инструкции. Перед выполнением существующей задачи прочитай task_read, включая все страницы комментариев. Комментарии пользователя уточняют результат: например, число изображений и необходимость дождаться выбора.

Обновляй задачу через task_save с текущей revision. Используй planned → active → done; waiting означает, что нужен выбор или ответ пользователя. Подзадачи, типы и приоритеты помогают организации; зависимостей задач в приложении нет.

Результаты размещай в files/ проекта, прикрепляй относительные пути к задаче. Для набора вариантов создавай отдельную папку. Не закрывай задачу до выбора, если пользователь просил выбрать результат. Если подтверждение не требуется, можно закрыть задачу самостоятельно.

Не изменяй пользовательские записи и не удаляй файлы в обход подтверждений MCP. Потенциально дорогие действия сначала обсуждай в чате. Перед остановкой сохраняй checkpoint_save: выполненное, оставшееся и конкретный следующий шаг. После остановки по квоте продолжение запускает пользователь вручную.
`;
const taskSkill=`---
name: project-desk-tasks
description: Работа с задачами, комментариями и результатами в Project Desk. Применять при выполнении поручений проекта.
---
# Задачи Project Desk

Работу запускает поручение пользователя оркестратору в чате. Оркестратор создаёт задачи, задаёт зависимости и ресурсы и распределяет работу через team_dispatch. Исполнители выполняют назначенные задачи. Оркестратор читает отчёты и продолжает исходное поручение.

Перед изменениями прочитай project_context и обязательные инструкции. Перед выполнением существующей задачи прочитай task_read, включая все страницы комментариев. Комментарии пользователя уточняют результат: например, число изображений и необходимость дождаться выбора.

Обновляй задачу через task_save с текущей revision. Используй planned → active → done; waiting означает, что нужен выбор или ответ пользователя. dependsOn содержит ID задач, которые должны завершиться до запуска. execution задаёт оценки memoryMB, cpu, gpuMemoryMB, exclusive и writePaths. Для параллельной записи используй непересекающиеся пути. Для тяжёлой Unity/Blender/ML работы резервируй asset-pipeline и соблюдай общий serial_gate. team_state показывает текущих исполнителей и причины ожидания, team_message передаёт уточнения. Любая оценка ресурсов должна соответствовать реальной работе.

Результаты размещай в files/ проекта, прикрепляй относительные пути к задаче. Для набора вариантов создавай отдельную папку. Не закрывай задачу до выбора, если пользователь просил выбрать результат. Если подтверждение не требуется, можно закрыть задачу самостоятельно.

Не изменяй пользовательские записи и не удаляй файлы в обход подтверждений MCP. Потенциально дорогие действия сначала обсуждай в чате. Перед остановкой сохраняй checkpoint_save: выполненное, оставшееся и конкретный следующий шаг. После остановки по квоте продолжение запускает пользователь вручную.
`;
class GlobalLibrary{
 constructor(root){this.root=path.resolve(root);fs.mkdirSync(this.root,{recursive:true});safePath(this.root,'config.json');if(!fs.existsSync(this.file('config.json'))){atomic(this.file('skills/project-desk-tasks/SKILL.md'),taskSkill);this.save({version:1,skills:[{id:'project-desk-tasks',name:'Работа с задачами',description:'Правила задач, комментариев, выбора результатов и контрольных точек.',enabled:true,mandatory:true}],connections:[]});}this.upgradeTaskSkill();}
 upgradeTaskSkill(){
   const skill=this.config().skills.find(s=>s.id==='project-desk-tasks');
   if(!skill)return;
   const previous=this.read(skill.id);
   if(previous.text===legacyTaskSkill)this.write(skill.id,'SKILL.md',taskSkill,previous.hash);
 }
 file(p){return safePath(this.root,p);}
 config(){const c=json(this.file('config.json'));if(c?.version!==1||!Array.isArray(c.skills)||!Array.isArray(c.connections))throw Error('Повреждена глобальная библиотека');return c;}
 save(c){atomic(this.file('config.json'),c);}
 skill(id){const s=this.config().skills.find(s=>s.id===id);if(!s)throw Error('Скилл не найден');return s;}
 files(id){this.skill(id);const out=[];const walk=(relative)=>{for(const e of fs.readdirSync(this.file(relative),{withFileTypes:true})){const p=relative+'/'+e.name;this.file(p);if(e.isDirectory())walk(p);else if(e.isFile())out.push(p.slice(('skills/'+id+'/').length));}};walk('skills/'+id);return out.sort();}
 read(id,file='SKILL.md'){this.skill(id);safeRelative(file);const p=this.file('skills/'+id+'/'+file);if(fs.statSync(p).size>2*1024**2)throw Error('Файл больше 2 MiB');const bytes=fs.readFileSync(p);if(bytes.includes(0))throw Error('Двоичный файл нельзя редактировать как текст');return {id,file,text:bytes.toString('utf8'),hash:hash(bytes)};}
 write(id,file,text,expectedHash){const old=this.read(id,file);if(old.hash!==expectedHash)throw Error('Файл изменился. Откройте его заново перед сохранением.');if(typeof text!=='string'||Buffer.byteLength(text)>2*1024**2)throw Error('Текст должен быть не больше 2 MiB');atomic(this.file('history/'+randomUUID()+'.json'),{id,file,text:old.text,createdAt:new Date().toISOString()});atomic(this.file('skills/'+id+'/'+file),text);return this.read(id,file);}
 state(){const c=this.config();return {folder:this.root,skills:c.skills.map(s=>({...s,files:this.files(s.id)})),connections:c.connections.map(c=>c.source==='codex'?{...c,note:'Использует текущую конфигурацию Codex; секреты не копируются.'}:c)};}
 toggle(id,enabled){const c=this.config(),s=c.skills.find(s=>s.id===id);if(!s)throw Error('Скилл не найден');s.enabled=!!enabled;this.save(c);}
 create(name,text){if(typeof name!=='string'||!name.trim()||name.length>100||typeof text!=='string'||Buffer.byteLength(text)>2*1024**2)throw Error('Некорректный скилл');const c=this.config(),id='skill-'+randomUUID().slice(0,8);atomic(this.file('skills/'+id+'/SKILL.md'),text);c.skills.push({id,name:name.trim(),description:'Пользовательский глобальный скилл',enabled:true});this.save(c);return id;}
 import(skills,servers){const c=this.config(),result={skills:0,connections:0,skipped:0,errors:[]};for(const s of skills){if(!s?.path||s.enabled===false)continue;if(c.skills.some(x=>x.source===s.path)){result.skipped++;continue;}const id='import-'+hash(s.path).slice(0,16),source=path.dirname(s.path),temporary='staging/'+randomUUID();try{let bytes=0,count=0;const copy=(dir,relative='')=>{for(const e of fs.readdirSync(dir,{withFileTypes:true})){const abs=path.join(dir,e.name),rel=relative?relative+'/'+e.name:e.name;safePath(source,rel);if(e.isDirectory())copy(abs,rel);else if(e.isFile()){bytes+=fs.statSync(abs).size;if(bytes>50*1024**2||++count>2000)throw Error('Скилл больше 50 MiB или 2000 файлов');const dest=this.file(temporary+'/'+rel);fs.mkdirSync(path.dirname(dest),{recursive:true});fs.copyFileSync(abs,dest,fs.constants.COPYFILE_EXCL);}}};copy(source);this.file(temporary+'/SKILL.md');if(!fs.existsSync(this.file(temporary+'/SKILL.md')))throw Error('Нет SKILL.md');const dest=this.file('skills/'+id);if(fs.existsSync(dest))throw Error('Незавершённый предыдущий импорт; исходник сохранён');fs.mkdirSync(path.dirname(dest),{recursive:true});fs.renameSync(this.file(temporary),dest);c.skills.push({id,name:String(s.name||id).slice(0,100),description:String(s.description||'Импортированные инструкции; инструменты плагина подключаются отдельно.').slice(0,600),enabled:true,source:s.path});result.skills++;}catch(e){try{const stage=this.file(temporary),base=this.file('staging')+path.sep;if(stage.startsWith(base))fs.rmSync(stage,{recursive:true,force:true});}catch{}result.errors.push({name:String(s.name||id),message:e.message});}}
 for(const [name,s]of Object.entries(servers||{})){if(!/^[A-Za-z][\w-]*$/.test(name)||name==='project_desk'||!(s.command||s.url))continue;if(c.connections.some(x=>x.id===name)){result.skipped++;continue;}c.connections.push({id:name,name,source:'codex',enabled:s.enabled!==false,type:s.command?'stdio':'http'});result.connections++;}this.save(c);return result;}
 saveConnection(raw){const c=this.config();let item;if(raw.source==='codex'){const previous=c.connections.find(x=>x.id===raw.id&&x.source==='codex');if(!previous)throw Error('Сначала импортируйте подключение');item={...previous,enabled:raw.enabled!==false};}else{item=cleanConnection(raw);if(c.connections.some(x=>x.id===item.id&&x.source==='codex'))throw Error('Этот ID занят импортированным подключением');}const index=c.connections.findIndex(x=>x.id===item.id);if(index<0)c.connections.push(item);else c.connections[index]=item;this.save(c);}
 connections(native,node,cwd){const out={};for(const [id]of Object.entries(native||{}))if(id!=='project_desk')out[id]={enabled:false};for(const c of this.config().connections){if(c.source==='codex'){out[c.id]=c.enabled&&native?.[c.id]?nativeConnection(native[c.id],c.id):{enabled:false};}else out['global_'+c.id]=c.enabled?connectionConfig(c,node,cwd):{enabled:false};}return out;}
 catalog(){return this.config().skills.filter(s=>s.enabled).map(({id,name,description,mandatory})=>({id,name,description,mandatory:!!mandatory}));}
 instructions(){const all=this.catalog();return '\nГлобальная библиотека Project Desk общая для всех проектов. Применяй включённые скиллы из этого каталога; импортированные версии в библиотеке имеют приоритет перед их исходниками. Полные тексты и ресурсы читай через global_skill_read, список — global_skill_list. Скиллы описывают рабочие процессы, но не предоставляют отсутствующие инструменты.\n'+JSON.stringify(all.slice(0,80))+'\n'+all.filter(s=>s.mandatory).map(s=>this.read(s.id).text.slice(0,24000)).join('\n');}
 signature(){return hash(JSON.stringify(this.config())+this.catalog().map(s=>this.files(s.id).map(f=>{const v=fs.statSync(this.file('skills/'+s.id+'/'+f));return f+':'+v.size+':'+v.mtimeMs+':'+v.ctimeMs;}).join('|')).join('|'));}
}
module.exports={GlobalLibrary};
