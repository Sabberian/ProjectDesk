'use strict';
// Preserve all answers and pending decisions. Scheduling remains with the host.
function advise(state){
 const {jobs,resources}=state||{};
 if(!state?.enabled||!Array.isArray(jobs)||!jobs.some(j=>j.status==='queued')||
    jobs.some(j=>['running','starting','cancelling'].includes(j.status)||j.question||j.consent)||
    !Number.isFinite(resources?.freeMB)||!Number.isFinite(resources.floorMB)||resources.freeMB>=resources.floorMB)return state;
 return {schedulerHint:{action:'end-turn',reason:'memory',instruction:'Заверши ход сейчас. Не жди и не опрашивай очередь. Планировщик проверит память после освобождения сессии. Не создавай вопрос о памяти.'},...state};
}
module.exports={advise};
