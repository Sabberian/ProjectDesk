function selection(catalog,value={}) {
 const m=catalog.find(m=>m.model===value.model);if(!m)throw Error('Модель больше недоступна. Выберите модель заново.');
 const effort=value.effort||m.defaultReasoningEffort;if(!(m.supportedReasoningEfforts||[]).some(e=>e.reasoningEffort===effort))throw Error('Этот уровень рассуждений не поддерживается моделью');
 const speed=value.serviceTier||'default';if(speed!=='default'&&!(m.serviceTiers||[]).some(t=>t.id===speed))throw Error('Этот режим скорости не поддерживается моделью');
 return {model:m.model,effort,serviceTier:speed};
}
const workerRoles=['executor','code','integration','ux','requirements','domain'];

function resolveModel({supervisor,roles,job,task}) {
 if(!job)return supervisor||null;
 const role=workerRoles.includes(job.role)?job.role:'executor';
 return task?.agentModel||roles?.[role]||roles?.executor||supervisor||null;
}

module.exports={selection,resolveModel,workerRoles};
