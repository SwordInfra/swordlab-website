const $=id=>document.getElementById(id);
const api='/admin/api/orna/users';
let sequence=0, page=1, query='', total=0;
const limit=25;
const modes={off:'Off',orna_cloud:'Orna Cloud',google_drive:'Google Drive',evernote:'Evernote'};
const mode=v=>modes[v]||'Unknown';
const date=v=>{
  if(v===null||v===undefined)return '—';
  const d=new Date(typeof v==='string'&&/^\d+$/.test(v)?Number(v):v);
  return Number.isNaN(d.getTime())?'—':d.toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'});
};
const count=v=>Number(v).toLocaleString();
function storage(user){
  const bytes=user.cloud_storage_bytes;
  if(!Number.isSafeInteger(bytes)||bytes<0)return 'Unavailable';
  const units=['B','KiB','MiB','GiB','TiB','PiB'];
  let amount=bytes,unit=0;
  while(amount>=1024&&unit<units.length-1){amount/=1024;unit++;}
  const display=amount.toLocaleString(undefined,{maximumFractionDigits:unit===0?0:2})+' '+units[unit];
  return display;
}
function status(text,tone='info'){const el=$('admin-status');el.textContent=text;el.hidden=!text;el.dataset.tone=tone;}
function start(){const id=++sequence;$('admin-list').hidden=true;$('admin-detail').hidden=true;$('admin-retry').hidden=true;status('Loading…');return id;}
async function get(url){
  const res=await fetch(url,{credentials:'same-origin',cache:'no-store'});
  if(!res.ok){const e=Error('Request failed');e.status=res.status;throw e;}
  return res.json();
}
function failed(error,id){
  if(id!==sequence)return;
  status([401,403].includes(error.status)?'Administrator access required.':error.status===404?'User not found.':'Unable to load users. Please try again.','error');
  $('admin-retry').hidden=error.status===403;
}
function cell(row,value){const el=row.insertCell();el.textContent=value;return el;}
function renderList(data){
  total=data.total;
  const rows=$('admin-rows');rows.replaceChildren();
  for(const user of data.users){
    const row=rows.insertRow(), identity=row.insertCell();
    const link=document.createElement('a');link.href='#user='+encodeURIComponent(user.id);link.textContent=user.name||user.email;
    const email=document.createElement('small');email.textContent=user.email;identity.append(link,email);
    cell(row,user.email_verified?'Verified':'Unverified').dataset.verified=String(user.email_verified);
    cell(row,date(user.created_at));cell(row,mode(user.sync_mode));cell(row,count(user.cloud_record_count));cell(row,storage(user)).className='admin-storage';cell(row,date(user.last_cloud_sync_at));
  }
  if(!data.users.length){const el=rows.insertRow().insertCell();el.colSpan=7;el.textContent='No matching users.';}
  $('admin-total').textContent=count(total)+' registered account'+(total===1?'':'s');
  $('admin-page-label').textContent=total?('Page '+page+' of '+Math.ceil(total/limit)):'Page 1 of 1';
  $('admin-prev').disabled=page===1;$('admin-next').disabled=page*limit>=total;
  $('admin-list').hidden=false;status('');
}
async function list(){
  const id=start();
  try{const data=await get(api+'?'+new URLSearchParams({q:query,page,limit}));if(id!==sequence)return;
    if(page>1&&!data.users.length){page=1;return list();}renderList(data);
  }catch(e){failed(e,id);}
}
function fields(id,entries){const dl=$(id);dl.replaceChildren();for(const [label,value] of entries){const box=document.createElement('div'),dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=label;dd.textContent=value;box.append(dt,dd);dl.append(box);}}
async function detail(userId){
  const id=start();
  try{
    const {user}=await get(api+'/'+encodeURIComponent(userId));if(id!==sequence)return;
    $('detail-title').textContent=user.name;$('detail-email').textContent=user.email;
    fields('detail-account',[['User ID',user.id],['Email status',user.email_verified?'Verified':'Unverified'],['Registered',date(user.created_at)]]);
    fields('detail-cloud',[['Sync mode',mode(user.sync_mode)],['Cloud records',count(user.cloud_record_count)],['Cloud storage',storage(user)],['Web records',count(user.web_record_count)],['Online PDF records',count(user.online_pdf_record_count)],['Local PDF records',count(user.local_pdf_record_count)],['PDF progress entries',count(user.progress_record_count)],['Last cloud update',date(user.last_cloud_sync_at)]]);
    $('admin-detail').hidden=false;status('');
  }catch(e){failed(e,id);}
}
function route(){const id=new URLSearchParams(location.hash.slice(1)).get('user');return id?detail(id):list();}
$('admin-search').onsubmit=e=>{e.preventDefault();query=$('search-query').value.trim();page=1;list();};
$('admin-prev').onclick=()=>{if(page>1){page--;list();}};
$('admin-next').onclick=()=>{if(page*limit<total){page++;list();}};
$('admin-back').onclick=()=>{location.hash='';};
$('admin-retry').onclick=route;
window.addEventListener('hashchange',route);
window.addEventListener('pageshow',event=>{if(event.persisted)route();});
await route();
