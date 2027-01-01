const path = require('node:path');

function executionPlan(raw = {}) {
  const plan = {
    memoryMB: raw.memoryMB ?? 512,
    cpu: raw.cpu ?? 1,
    gpuMemoryMB: raw.gpuMemoryMB ?? 0,
    exclusive: raw.exclusive ?? [],
    writePaths: raw.writePaths ?? ['.'],readPaths:raw.readPaths??[]
  };
  if(raw.staticOnly!==undefined){
    if(raw.staticOnly!==true||raw.environment||raw.gpuMemoryMB||raw.exclusive?.length||raw.authority==='documentary')throw Error('Статическое исправление не запускает сборки и внешние команды');
    plan.staticOnly=true;
  }
  if(raw.environment!==undefined){
    if(raw.environment!=='gradle21'||raw.authority==='documentary')throw Error('Недопустимый профиль исполнения');
    plan.environment=raw.environment;
  }
  if(raw.authority!==undefined){if(!['implementation','documentary'].includes(raw.authority))throw Error('Неизвестные полномочия задачи');plan.authority=raw.authority;}
  if (!Number.isInteger(plan.memoryMB) || plan.memoryMB < 128 || plan.memoryMB > 262144) throw Error('Память задачи должна быть от 128 до 262144 МБ');
  if (!Number.isInteger(plan.cpu) || plan.cpu < 1 || plan.cpu > 64) throw Error('CPU задачи должен быть от 1 до 64');
  if (!Number.isInteger(plan.gpuMemoryMB) || plan.gpuMemoryMB < 0 || plan.gpuMemoryMB > 262144) throw Error('Некорректная оценка видеопамяти');
  if (!Array.isArray(plan.exclusive) || plan.exclusive.length > 20 || plan.exclusive.some(v => typeof v !== 'string' || !/^[a-z0-9-]{1,60}$/.test(v))) throw Error('Некорректные эксклюзивные ресурсы');
  if (!Array.isArray(plan.writePaths) || plan.writePaths.length > 50) throw Error('Некорректные рабочие пути');
  plan.writePaths = [...new Set(plan.writePaths.map(value => {
    if (typeof value !== 'string' || !value || value.includes('\\') || value.includes(':') || path.posix.isAbsolute(value) || value !== path.posix.normalize(value) || value === '..' || value.startsWith('../')) throw Error('Рабочие пути должны находиться внутри проекта');
    return value.replace(/\/$/, '');
  }))];
  if(!Array.isArray(plan.readPaths)||plan.readPaths.length>50)throw Error('Некорректные пути чтения');for(const value of plan.readPaths)if(typeof value!=='string'||!value||value.includes('\\')||value.includes(':')||path.posix.isAbsolute(value)||value!==path.posix.normalize(value)||value==='..'||value.startsWith('../'))throw Error('Пути чтения должны находиться в проекте');
  plan.exclusive = [...new Set([...plan.exclusive,...(plan.gpuMemoryMB>0?['asset-pipeline']:[])])];
  return plan;
}

function validateDependencies(store, task, tasks = store.list('tasks')) {
  const dependencies = task.dependsOn ?? [];
  if (!Array.isArray(dependencies) || dependencies.length > 100 || new Set(dependencies).size !== dependencies.length || dependencies.some(v => typeof v !== 'string')) throw Error('Некорректные зависимости');
  const graph = new Map(tasks.map(t => [t.id, t.dependsOn || []]));
  graph.set(task.id, dependencies);
  for (const dependency of dependencies) if (!graph.has(dependency)) throw Error('Задача-зависимость не найдена');
  const visiting = new Set(), visited = new Set();
  function visit(id) {
    if (visiting.has(id)) throw Error('Цикл зависимостей задач');
    if (visited.has(id)) return;
    visiting.add(id);
    for (const dependency of graph.get(id) || []) visit(dependency);
    visiting.delete(id);
    visited.add(id);
  }
  visit(task.id);
  return dependencies;
}

function pathsOverlap(a, b) {
  a = a.toLowerCase(); b = b.toLowerCase();
  return a === '.' || b === '.' || a === b || a.startsWith(b + '/') || b.startsWith(a + '/');
}

module.exports = { executionPlan, validateDependencies, pathsOverlap };

// Obsolete diagnostic tickets are history. Never use them to satisfy a dependency.
module.exports.retiredDiagnostic=(t,tasks)=>t.status==='superseded'&&t.author==='agent'&&t.type==='task'&&
 t.execution?.authority==='documentary'&&/^\[infra-[a-f0-9]{24}\]/.test(t.description)&&
 !tasks.some(other=>other.dependsOn?.includes(t.id));
