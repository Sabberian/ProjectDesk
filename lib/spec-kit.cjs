const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { atomic, json } = require('./store.cjs');

class SpecKit {
  constructor(source = path.join(__dirname, '../assets/spec-kit')) {
    this.source = source;
    this.upstream = json(path.join(source, 'UPSTREAM.json'), { version: '1.4.5' });
  }

  status(store) {
    return {
      installed: fs.existsSync(store.resolve('.agents/skills/speckit-specify/SKILL.md')),
      version: json(store.resolve('.specify/integration.json'),{}).version||this.upstream.version,
      integration: 'codex', script: 'ps',
      constitution: '.specify/memory/constitution.md',
      skills: ['constitution','specify','clarify','plan','tasks','analyze','checklist','implement','converge'].map(name =>
        '.agents/skills/speckit-' + name + '/SKILL.md')
    };
  }

  ensure(store) {
    const installed=json(store.resolve('.specify/integration.json'),null);
    if(installed?.version&&installed.version!==this.upstream.version)return {...this.status(store),added:0,upgradeRequired:true};
    let added = 0;
    const copy = relative => {
      const source = path.join(this.source, relative);
      for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
        if (entry.isSymbolicLink()) throw Error('В поставке Spec Kit обнаружена ссылка');
        const child = relative + '/' + entry.name;
        if (entry.isDirectory()) copy(child);
        else {
          const target = store.resolve(child);
          if (fs.existsSync(target)) continue;
          atomic(target, fs.readFileSync(path.join(this.source, child)));
          added++;
        }
      }
    };
    copy('.specify');
    copy('.agents');
    const constitution = '.specify/memory/constitution.md';
    const current = fs.readFileSync(store.resolve(constitution), 'utf8');
    const template=fs.readFileSync(path.join(this.source,constitution),'utf8');
    if (current===template) {
      store.archive(constitution, Buffer.from(current), 'spec-kit');
      atomic(store.resolve(constitution), this.constitution(store.project().name));
    }
    atomic(store.resolve('.specify/project-desk-upstream.json'), this.upstream);
    return { ...this.status(store), added };
  }

  constitution(name) {
    return '# ' + name + ' — принципы разработки\n\n' +
      '1. Одновременно может выполняться несколько направлений. Главный диалог с пользователем ведёт супервизор.\n' +
      '2. Для кода используйте официальные навыки Spec Kit: specification, clarification, plan, tasks, analysis, implementation. Для каждого направления задавайте собственный SPECIFY_FEATURE_DIRECTORY.\n' +
      '3. ТЗ описывает проверяемое поведение и критерии приёмки. План согласуется через decision_request(kind=plan).\n' +
      '4. После утверждения супервизор ведёт реализацию и ревью до готового результата или необходимого решения пользователя. Рутинные технические решения принимает сам.\n' +
      '5. Новые требования и важные визуальные решения направляются в интерфейс запросов. Вопрос всегда содержит контекст, варианты и связь с направлением.\n' +
      '6. Исполнитель читает задачу, спецификацию и комментарии, сохраняет результат, проверки, report.md и handoff.md. Супервизор проверяет результат и обновляет документацию.\n' +
      '7. Переписка исполнителя доступна пользователю и супервизору. Уточнения пользователя передаются супервизору.\n' +
      '8. Пользовательские записи защищаются существующим механизмом подтверждения. Тяжёлые Unity/Blender/ML операции используют общий asset-pipeline и serial_gate.\n' +
      '9. Сохранение прогресса и продолжение после сбоев не должны повторять уже выполненные внешние действия.\n';
  }

  hash(store, work) {
    const hash = createHash('sha256');
    for (const file of ['spec.md', 'plan.md']) {
      const target = store.resolve(work.specDir + '/' + file);
      if (!fs.existsSync(target)) return null;
      const text = fs.readFileSync(target, 'utf8');
      if (text.trim().length < 50 || text.includes('[NEEDS CLARIFICATION')) return null;
      hash.update(file + '\0' + text);
    }
    return hash.digest('hex');
  }

  file(store, work, file) {
    if (typeof file !== 'string' ||
        !/^(spec|plan|tasks|research|data-model|quickstart|checklist|report|review|handoff)\.md$/.test(file) &&
        !/^(contracts|checklists)\/[a-zA-Z0-9_-]+\.md$/.test(file)) throw Error('Недопустимый файл спецификации');
    if (!/^specs\/[\w-]+$/.test(work.specDir)) throw Error('Некорректная папка спецификации');
    return work.specDir + '/' + file;
  }

  read(store, work, file) {
    const relative = this.file(store, work, file), target = store.resolve(relative);
    if (!fs.existsSync(target)) return { path: relative, text: '', hash: null };
    if (fs.statSync(target).size > 1024 * 1024) throw Error('Документ больше 1 МиБ');
    const text = fs.readFileSync(target, 'utf8');
    return { path: relative, text, hash: createHash('sha256').update(text).digest('hex') };
  }

  append(store,work,file,text,expectedHash) {
    if(!['report.md','review.md','handoff.md'].includes(file))throw Error('Дописывать можно только отчёты и передачу работы');
    if(typeof text!=='string'||!text||Buffer.byteLength(text)>8192||Buffer.from(text).toString()!==text)
      throw Error('Разделите дополнение на непустые части до 8192 байт UTF-8');
    const before=this.read(store,work,file);
    if(before.hash!==expectedHash){
      const base=before.text.slice(0,-text.length);
      const oldHash=createHash('sha256').update(base).digest('hex');
      if(!before.hash||!before.text.endsWith(text)||!(expectedHash===oldHash||(!base&&expectedHash===null)))
        throw Error('Отчёт изменился. Сверьте его перед добавлением');
      return {path:before.path,hash:before.hash,bytes:Buffer.byteLength(before.text),replayed:true};
    }
    const result=this.write(store,work,file,before.text+text,expectedHash);
    return {path:result.path,hash:result.hash,bytes:Buffer.byteLength(result.text),replayed:false};
  }

  write(store, work, file, text, expectedHash) {
    if (typeof text !== 'string' || Buffer.byteLength(text) > 1024 * 1024) throw Error('Документ должен быть текстом до 1 МиБ');
    const previous = this.read(store, work, file);
    if (previous.hash !== (expectedHash ?? null)) throw Error('Документ изменился. Прочитайте его актуальную версию');
    if (previous.hash) store.archive(previous.path, Buffer.from(previous.text), 'spec-kit');
    atomic(store.resolve(previous.path), text);
    return this.read(store, work, file);
  }
}
module.exports = { SpecKit };
