/* Only turn a final list directly following a question into reply choices. */
function chatTextQuestion(text) {
  const lines=String(text||'').trim().split(/\r?\n/);
  const bullet=/^\s*(?:[-*+] |\d+[.)] )\s*(\S.*?)\s*$/;
  const options=[];
  while(lines.length&&bullet.test(lines.at(-1))){
    const label=lines.pop().match(bullet)[1].replace(/^\*\*(.+)\*\*$/,'$1');
    options.unshift({label});
  }
  if(options.length<2||options.length>6||options.some(o=>o.label.length>240))return null;
  while(lines.length&&!lines.at(-1).trim())lines.pop();
  const prompt=[];
  while(lines.length&&lines.at(-1).trim()&&!bullet.test(lines.at(-1)))prompt.unshift(lines.pop().trim());
  const question=prompt.join(' ');
  if(!question.includes('?')||question.length>600||/^#|^```/.test(question))return null;
  return {id:'reply',question,options};
}
if(typeof module!=='undefined')module.exports=chatTextQuestion;
else (()=>{
  const base=render,drafts=new Map(),pending=new Set(),sent=new Map();
  render=function(){
    const focused=document.activeElement?.closest('#agent-question-card input');
    const focus=focused?{id:focused.id,key:focused.form.dataset.key,start:focused.selectionStart,end:focused.selectionEnd}:null;
    base();
    const composer=$('#chat-form'),snapshot=state.snapshot,root=state.project?.root;
    if(!composer||!snapshot||snapshot.consent)return;
    const native=snapshot.question;
    const last=snapshot.chat?.findLast(m=>m.role==='user'||m.role==='assistant');
    const inferred=!native&&!busy()&&!state.chatArchive&&last?.role==='assistant'&&!last.partial&&!last.truncated&&chatTextQuestion(last.text);
    if(!native&&!inferred)return;
    const questions=native?.questions||[inferred],key=JSON.stringify([root,native?'native':'text',native?.id||last.id]);
    if(sent.get(root)===key)return;
    const values=drafts.get(key)||Object.create(null);
    const card=document.createElement('form');
    card.id='agent-question-card';
    card.className='agent-question-card';
    card.dataset.key=key;
    card.setAttribute('aria-labelledby','agent-question-title');
    card.innerHTML='<fieldset class="agent-question-fields"><legend id="agent-question-title">Вопрос агента</legend>'+questions.map((q,i)=>
      '<div class="agent-question-group"><label for="choice-answer-'+i+'">'+esc(q.question)+'</label><div class="agent-question-options">'+
      (q.options||[]).map((o,j)=>'<button type="button" class="secondary" data-question="'+i+'" data-choice="'+j+'" aria-pressed="'+(values[q.id]===o.label)+'">'+esc(o.label)+(o.description?'<span class="small muted">'+esc(o.description)+'</span>':'')+'</button>').join('')+
      '</div><input id="choice-answer-'+i+'" autocomplete="off" placeholder="Свой ответ" value="'+esc(values[q.id]||'')+'" required></div>'
    ).join('')+'<button class="primary" type="submit">Отправить ответ</button></fieldset>';
    const fields=card.querySelector('fieldset');
    fields.disabled=pending.has(key);
    const update=()=>{
      questions.forEach((q,i)=>{values[q.id]=card.querySelector('#choice-answer-'+i).value;});
      drafts.set(key,values);
      for(const button of card.querySelectorAll('[data-choice]')){
        const q=questions[Number(button.dataset.question)];
        button.setAttribute('aria-pressed',String(values[q.id]===q.options[Number(button.dataset.choice)].label));
      }
    };
    card.addEventListener('input',update);
    card.addEventListener('click',event=>{
      const button=event.target.closest('[data-choice]');
      if(!button||fields.disabled)return;
      const i=Number(button.dataset.question);
      card.querySelector('#choice-answer-'+i).value=questions[i].options[Number(button.dataset.choice)].label;
      update();
      if(questions.length===1)card.requestSubmit();
    });
    card.addEventListener('submit',async event=>{
      event.preventDefault();
      if(pending.has(key)||state.project?.root!==root||(!native&&busy()))return;
      update();
      if(questions.some(q=>!values[q.id].trim()))return;
      pending.add(key);
      fields.disabled=true;
      try{
        if(native)await api('answer',root,Object.fromEntries(questions.map(q=>[q.id,{answers:[values[q.id].trim()]}])),native.id);
        else await api('chat',root,values.reply.trim(),last.id);
        drafts.delete(key);
        sent.set(root,key);
        if(state.project?.root===root)await refresh();
      }catch(e){error(e);}
      finally{
        pending.delete(key);
        if(state.project?.root===root)render();
      }
    });
    composer.before(card);
    if(focus?.key===key&&!fields.disabled){
      const input=document.getElementById(focus.id);
      if(input){input.focus({preventScroll:true});input.setSelectionRange(focus.start,focus.end);}
    }
  };
})();
