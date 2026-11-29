(()=>{
 const updates=new Map(),baseRender=render;
 function paint(){const el=$('#activity'),root=state.project?.root;if(!el||!root)return;const snapshot=state.snapshot?.agentActivity,event=updates.get(root),activity=(event?.at||0)>=(snapshot?.at||0)?event:snapshot;
  if(!busy()){el.textContent='';return;}const text=activity?.text||'Запрос выполняется в Codex. Ожидаем новые события…',seconds=activity?.at?Math.max(0,Math.floor((Date.now()-activity.at)/1000)):0;
  el.textContent=text+(seconds>=5?' · '+seconds+' с без новых событий':'')+(seconds>=30?' Можно подождать или остановить выполнение.':'');
 }
 window.desk.on('activity',data=>{updates.set(data.root,{text:data.text,at:data.at||Date.now()});paint();});render=function(){baseRender();paint();};setInterval(paint,1000);
})();
