(() => {
  const draw=render,openTask=taskDialog;
  let current=null,moving=false,card=null,lastMouse=null;
  const back=[],forward=[],areas=['.content','.chat-messages','.team-rail','.board','.file-browser'];
  const locationOf=()=>({page:state.page,id:state.project?.id||null,scroll:{}});
  const same=(a,b)=>a&&b&&a.id===b.id&&a.page===b.page;
  function push(list,entry){list.push(entry);if(list.length>80)list.shift();}
  function capture(){
    if(!current)return;
    for(const selector of areas){
      const el=$(selector);
      if(el)current.scroll[selector]=[el.scrollLeft,el.scrollTop];
    }
  }
  function update(){
    for(const [id,list] of [['desk-back',back],['desk-forward',forward]]){
      const button=document.getElementById(id);
      if(button)button.disabled=moving||!list.length;
    }
  }
  render=function(){
    if(!moving)capture();
    draw();
    const bar=$('.topbar');
    if(!bar)return;
    const dest=locationOf();
    if(!moving&&!same(current,dest)){
      if(current){push(back,current);forward.length=0;}
      current=dest;
    }
    const group=document.createElement('div');group.className='desk-history';
    for(const [id,label,arrow,dir] of [['desk-back','Назад','←',-1],['desk-forward','Вперёд','→',1]]){
      const b=document.createElement('button');b.type='button';b.className='secondary';b.id=id;
      b.title=label;b.setAttribute('aria-label',label);b.textContent=arrow;b.onclick=()=>step(dir);
      group.append(b);
    }
    bar.prepend(group);update();
  };
  taskDialog=function(task,...args){
    openTask(task,...args);
    const dialog=$('#modal');
    if(!dialog.open||!task?.id)return;
    const info={taskId:task.id,dirty:false};
    card=info;
    const dirty=()=>{info.dirty=true;};
    dialog.addEventListener('input',dirty);
    dialog.addEventListener('close',()=>{dialog.removeEventListener('input',dirty);if(card===info)card=null;},{once:true});
  };
  async function step(dir){
    if($('#section-picker')?.open)return;
    if(moving||!current)return;
    const dialog=$('#modal');
    if(dialog?.open){
      if(dir===-1&&card&&!card.dirty&&$('#task-title')&&!dialog.querySelector('[type=submit]:disabled')){
        push(forward,{...current,taskId:card.taskId});closeModal();update();
      }
      return;
    }
    const from=dir<0?back:forward,to=dir<0?forward:back;
    if(!from.length)return;
    capture();moving=true;update();
    try{
      while(from.length){
        const target=from.at(-1);
        const project=target.id===state.coordinator?.id?state.coordinator:state.projects.find(p=>p.id===target.id&&!p.closedAt);
        if(target.id&&!project){from.pop();continue;}
        if(target.taskId){
          const task=same(target,current)&&state.snapshot?.tasks?.find(t=>t.id===target.taskId);
          from.pop();if(!task)continue;
          taskDialog(task);return;
        }
        await navigate(target.page,project||null);
        if(!same(locationOf(),target))return;
        from.pop();push(to,current);current=target;
        for(const [selector,xy] of Object.entries(target.scroll))$(selector)?.scrollTo(...xy);
        return;
      }
    }catch(e){error(e);}finally{moving=false;update();}
  }
  function mouse(dir,source){
    const time=performance.now();
    if(lastMouse&&lastMouse.source!==source&&lastMouse.dir===dir&&time-lastMouse.time<350){lastMouse=null;return;}
    lastMouse={dir,source,time};step(dir);
  }
  window.desk.on('historyStep',dir=>{if(dir===-1||dir===1)mouse(dir,'desktop');});
  document.addEventListener('mouseup',event=>{
    if(event.button!==3&&event.button!==4)return;
    event.preventDefault();mouse(event.button===3?-1:1,'mouse');
  },true);
  document.addEventListener('keydown',event=>{
    if(event.altKey&&!event.ctrlKey&&!event.metaKey&&['ArrowLeft','ArrowRight'].includes(event.key)){
      event.preventDefault();step(event.key==='ArrowLeft'?-1:1);
    }
  });
})();
