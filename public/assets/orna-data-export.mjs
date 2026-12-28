import {setCopy} from './site-copy.mjs';

// Build only bounded page chunks; no giant JS array/string, and no partial
// file is offered if a page fails, expires, or detects a concurrent change.
export async function collectCloudExport(start,fetchPage,signal){
  if(start?.format!=='orna-cloud-metadata'||start.schema_version!==1||typeof start.exported_at!=='string'||typeof start.next!=='string'||!start.next)throw Error('export_unavailable');
  const chunks=[JSON.stringify({format:start.format,schema_version:start.schema_version,exported_at:start.exported_at}).slice(0,-1)+',"catalog":['];
  const sections=['catalog','progress','reading_activity'];
  let cursor=start.next,section='catalog',first=true;
  while(cursor){
    signal?.throwIfAborted();
    const page=await fetchPage(cursor,signal);
    signal?.throwIfAborted();
    if(!page||!sections.includes(page.section)||!Array.isArray(page.items)||page.items.length>50||!(page.next===null||typeof page.next==='string'&&page.next&&page.next!==cursor)||sections.indexOf(page.section)<sections.indexOf(section)||sections.indexOf(page.section)>sections.indexOf(section)+1)throw Error('export_unavailable');
    if(page.section!==section){chunks.push('],'+JSON.stringify(page.section)+':[');section=page.section;first=true;}
    if(page.items.length){chunks.push((first?'':',')+page.items.map(item=>JSON.stringify(item)).join(','));first=false;}
    cursor=page.next;
  }
  if(section!=='reading_activity')throw Error('export_unavailable');
  chunks.push(']}');
  return new Blob(chunks,{type:'application/json'});
}

const path='/api/products/orna/data/v1/export';
const messages={clear_in_progress:'Cloud data is being cleared. Please try again later.',export_password_invalid:'Incorrect password. Please try again.',rate_limited:'Too many attempts. Please try again later.',export_changed:'Your library changed during export. Please try again.',export_authorization_invalid:'Download authorization expired. Please try again.'};
async function request(url,body,signal){
  const response=await fetch(url,{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal});
  if(response.status===401)throw Error('sign_in_required');
  if(!response.ok){const error=await response.json().catch(()=>({}));throw Error(error.error||'export_unavailable');}
  return response.json();
}
function setup(){
  const $=id=>document.getElementById(id),dialog=$('data-verify'),form=$('data-export-form'),password=$('data-password'),submit=$('data-submit'),download=$('data-download');
  let active=null;
  const say=(el,text,tone='info')=>{setCopy(el,text);el.hidden=!text;el.dataset.tone=tone;};
  function close(){
    active?.abort();active=null;password.value='';password.disabled=false;submit.disabled=false;dialog.close();download.focus();
  }
  download.closest('main').cancelExport=()=>{active?.abort();active=null;password.value='';};
  download.addEventListener('click',()=>{say($('data-message'),'');say($('data-verify-message'),'');dialog.showModal();password.focus();});
  $('data-cancel').addEventListener('click',close);
  dialog.addEventListener('cancel',event=>{event.preventDefault();close();});
  form.addEventListener('submit',async event=>{
    event.preventDefault();if(active)return;
    const controller=new AbortController();active=controller;const {signal}=controller;
    submit.disabled=true;password.disabled=true;say($('data-verify-message'),'Preparing your download…');
    try{
      const startPromise=request(path,{password:password.value},signal);password.value='';
      const start=await startPromise;
      const blob=await collectCloudExport(start,(cursor,signal)=>request(path+'/page',{cursor},signal),signal);
      if(active!==controller||signal.aborted)return;
      const url=URL.createObjectURL(blob),link=document.createElement('a');
      try{link.href=url;link.download='Orna-cloud-data-'+start.exported_at.slice(0,10)+'.json';document.body.append(link);link.click();link.remove();}finally{setTimeout(()=>URL.revokeObjectURL(url),60000);}
      close();say($('data-message'),'Your download is ready.','success');
    }catch(error){
      if(active!==controller||signal.aborted)return;
      if(error.message==='sign_in_required'){close();location.replace('/account/?product=orna&view=data');return;}
      say($('data-verify-message'),messages[error.message]||'Unable to download cloud data. Please try again.','error');
    }finally{if(active===controller){active=null;password.disabled=false;submit.disabled=false;password.focus();}}
  });
  // Match other Console pages, including a return to this page after login.
  const session=window.ornaInitialSession?.()??(globalThis.ornaRead??fetch)('/api/auth/get-session',{cache:'no-store',credentials:'same-origin'});
  session.then(async response=>{
    if(response.status===401||response.ok&&!(await response.json())?.user?.emailVerified)location.replace('/account/?product=orna&view=data');
  }).catch(()=>{});
}
if(typeof document!=='undefined'&&document.getElementById('data-export-form'))setup();
