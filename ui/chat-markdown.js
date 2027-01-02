function chatLocalPath(href,root){
 if(!root||!href||href.length>4096)return null;
 let target=href;
 try{
  if(/^file:\/\//i.test(target)){
   const u=new URL(target);if(u.host||u.search||u.hash)return null;
   target=u.pathname.replace(/^\/(?=[a-z]:\/)/i,'');
  }
  target=decodeURIComponent(target).replaceAll('\\','/');
 }catch{return null;}
 if(/[\x00-\x1f\x7f]/.test(target)||target.startsWith('//')||target.split('/').includes('..'))return null;
 const base=root.replaceAll('\\','/').replace(/\/$/,'');
 const windows=/^[a-z]:/i.test(base),key=s=>windows?s.toLowerCase():s;
 if(key(target)===key(base))return '.';
 if(key(target).startsWith(key(base)+'/'))target=target.slice(base.length+1);
 else if(!/^(?:\.\/)?(?:files|notes|knowledge|instructions|skills)(?:\/|$)/i.test(target))return null;
 if(target.includes(':'))return null;
 return target.replace(/^\.\//,'');
}
function chatMarkdownHTML(text,role){
 if(role==='assistant'&&typeof text==='string'){
  const status=/^::browser-complete\{title="([^"\r\n]{1,160})"\}$/.exec(text.trim());
  if(status)return '<span class="muted" role="status">Браузер · '+esc(status[1])+'</span>';
 }
 const localLinks=new Map(),renderer=new marked.Renderer();
 if(role!=='user')text=deskMessage(text);
 renderer.link=function(token){
  const local=chatLocalPath(token.href,state.project?.root);
  if(local===null)return marked.Renderer.prototype.link.call(this,token);
  const marker='#desk-local-'+localLinks.size;localLinks.set(marker,local);
  return '<a href="'+marker+'">'+this.parser.parseInline(token.tokens)+'</a>';
 };
 const fragment=DOMPurify.sanitize(marked.parse(String(text||''),{gfm:true,breaks:true,renderer}),{RETURN_DOM_FRAGMENT:true,ALLOW_DATA_ATTR:false,ALLOWED_TAGS:['p','br','hr','h1','h2','h3','h4','h5','h6','strong','em','del','s','blockquote','ul','ol','li','pre','code','table','thead','tbody','tr','th','td','a','img'],ALLOWED_ATTR:['href','title','src','alt','start']});
 for(const a of fragment.querySelectorAll('a')){const href=a.getAttribute('href')||'';if(localLinks.has(href)){const local=localLinks.get(href);a.setAttribute('href','#');a.dataset.chatLocal=local;a.title='Показать в проводнике: '+local;}else if(/^https?:\/\//i.test(href)){a.setAttribute('href','#');a.dataset.chatExternal=href;a.title=href;}else a.replaceWith(document.createTextNode(a.textContent));}
 for(const img of fragment.querySelectorAll('img')){const src=img.getAttribute('src')||'';if(state.project&&/^files\//.test(src)&&!src.includes('\\')&&!src.includes(':')&&!src.split('/').includes('..')){img.src=fileUrl(src);img.loading='lazy';}else img.replaceWith(document.createTextNode(img.alt||'Изображение'));}
 for(const table of fragment.querySelectorAll('table')){const wrapper=document.createElement('div');wrapper.className='chat-table-scroll';wrapper.tabIndex=0;wrapper.setAttribute('role','region');wrapper.setAttribute('aria-label','Таблица в сообщении');table.replaceWith(wrapper);wrapper.append(table);}
 if(role!=='user')linkTaskNames(fragment);
 const container=document.createElement('div');container.append(fragment);return container.innerHTML;
}
document.addEventListener('click',e=>{
 const link=e.target.closest?.('.chat-markdown a[data-chat-external],.chat-markdown a[data-chat-local]');if(!link)return;
 e.preventDefault();
 if(link.dataset.chatLocal!==undefined){const root=state.project?.root;if(root)api('chatOpenPath',root,link.dataset.chatLocal).catch(error);}
 else api('external',link.dataset.chatExternal).catch(error);
});
