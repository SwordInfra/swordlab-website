const $=id=>document.getElementById(id);
const api='/admin/api/orna/users';
let sequence=0, page=1, query='', total=0;
const limit=25;
const modes={off:'关闭',orna_cloud:'Orna Cloud',google_drive:'Google Drive',evernote:'Evernote'};
const mode=v=>modes[v]||'未知';
const date=v=>{
  if(v===null||v===undefined)return '—';
  const d=new Date(typeof v==='string'&&/^\d+$/.test(v)?Number(v):v);
  return Number.isNaN(d.getTime())?'—':d.toLocaleString('zh-CN',{dateStyle:'medium',timeStyle:'short'});
};
const count=v=>Number(v).toLocaleString('zh-CN');
const planName=v=>({free:'Free',plus:'Plus',pro:'Pro'})[v]||'未知';
const sourceName=v=>({free:'',trial:'试用中',subscription:'付费订阅',admin_grant:'后台赠送'})[v]??'未知';
let selectedUser=null, originalGrant=null;
function localDay(ms){
  const d=new Date(ms);
  return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,10);
}
// A newly selected date is valid for the entire local calendar day.
// Keep the exact existing expiry if its displayed date is unchanged.
function grantDay(ms){return localDay(ms-1);}
const chineseDay=day=>day.replace(/^(\d{4})-(\d{2})-(\d{2})$/,'$1年$2月$3日');
function endOfDay(day){
  if(!/^\d{4}-\d{2}-\d{2}$/.test(day))return NaN;
  const d=new Date(day+'T00:00:00');d.setDate(d.getDate()+1);return d.getTime();
}
function renderGrantDate(){
  const input=$('grant-expiry'),display=$('grant-expiry-display');
  display.textContent=input.value?chineseDay(input.value):'选择日期';
  display.classList.toggle('admin-date-placeholder',!input.value);
}
function grantFields(){
  const enabled=$('grant-plan').value!=='free';
  const expiry=$('grant-expiry');
  expiry.disabled=!enabled;expiry.required=enabled;
  expiry.min=localDay(Date.now());
  renderGrantDate();
  $('grant-hint').textContent=enabled?'到期日按本地时间计算，不影响付费订阅。':'先选择 Plus 或 Pro，再设置到期日。';
}
// Render the date ourselves, while retaining the browser's native date control and picker.
$('grant-expiry').addEventListener('input',renderGrantDate);
$('grant-expiry').addEventListener('change',renderGrantDate);
// Explicitly open the native calendar when the input body is clicked.
$('grant-expiry').addEventListener('click',event=>{
  const input=event.currentTarget;
  if(!input.disabled&&typeof input.showPicker==='function'){
    try{input.showPicker();}catch{/* Browser-native indicator/keyboard remain available. */}
  }
});
function renderGrant(user){
  selectedUser=user.id;
  const grant=user.admin_grant;
  originalGrant=grant?.active?grant:null;
  $('effective-plan').textContent=planName(user.effective_plan);
  $('effective-plan').dataset.plan=user.effective_plan;
  const source=user.entitlement_source, subscription=user.subscription, trial=user.trial;
  $('plan-source-text').textContent=sourceName(source);
  $('plan-source').dataset.source=source;
  $('plan-source').hidden=source==='free';
  let expiry=null,label='';
  if(source==='admin_grant'&&grant?.active){expiry=grant.ends_at;label='有效至 ';}
  if(source==='subscription'&&subscription?.active){expiry=subscription.period_end_at;label='订阅有效至 ';}
  if(source==='trial'&&trial?.status==='active'){expiry=trial.ends_at;label='试用有效至 ';}
  $('plan-expiry').textContent=expiry==null?'':label+chineseDay(source==='admin_grant'?grantDay(expiry):localDay(expiry));
  $('plan-expiry').title=expiry==null?'':date(expiry);
  $('plan-expiry').hidden=expiry==null;
  const other=[];
  if(subscription?.active&&source!=='subscription')other.push('另有付费订阅：'+planName(subscription.plan)+' · 到期于 '+chineseDay(localDay(subscription.period_end_at)));
  if(trial?.status==='active'&&source!=='trial')other.push('另有试用：到期于 '+chineseDay(localDay(trial.ends_at)));
  $('other-access').textContent=other.join('　·　');$('other-access').hidden=!other.length;
  const current=$('grant-current');
  current.dataset.active=String(!!grant?.active);
  current.textContent=grant?(grant.active&&source==='admin_grant'?'已生效':planName(grant.plan)+' · '+(grant.active?'有效至 ':'已到期于 ')+chineseDay(grantDay(grant.ends_at))):'未赠送';
  $('grant-plan').value=grant?.active?grant.plan:'free';
  $('grant-expiry').value=grant?.active?grantDay(grant.ends_at):'';
  $('grant-reason').value='';$('grant-status').textContent='';
  $('grant-save').disabled=false;grantFields();
}
function storage(user){
  const bytes=user.cloud_storage_bytes;
  if(!Number.isSafeInteger(bytes)||bytes<0)return '不可用';
  const units=['B','KiB','MiB','GiB','TiB','PiB'];
  let amount=bytes,unit=0;
  while(amount>=1024&&unit<units.length-1){amount/=1024;unit++;}
  const display=amount.toLocaleString('zh-CN',{maximumFractionDigits:unit===0?0:2})+' '+units[unit];
  return display;
}
function status(text,tone='info'){const el=$('admin-status');el.textContent=text;el.hidden=!text;el.dataset.tone=tone;}
function start(){const id=++sequence;$('admin-list').hidden=true;$('admin-detail').hidden=true;$('admin-retry').hidden=true;status('正在加载…');return id;}
async function get(url){
  const res=await fetch(url,{credentials:'same-origin',cache:'no-store'});
  if(!res.ok){const e=Error('Request failed');e.status=res.status;throw e;}
  return res.json();
}
function failed(error,id){
  if(id!==sequence)return;
  status([401,403].includes(error.status)?'需要管理员权限。':error.status===404?'未找到用户。':'无法加载用户，请重试。','error');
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
    cell(row,user.email_verified?'已验证':'未验证').dataset.verified=String(user.email_verified);
    cell(row,date(user.created_at));cell(row,planName(user.effective_plan)).dataset.plan=user.effective_plan;cell(row,mode(user.sync_mode));cell(row,count(user.cloud_record_count));cell(row,storage(user)).className='admin-storage';cell(row,date(user.last_cloud_sync_at));
  }
  if(!data.users.length){const el=rows.insertRow().insertCell();el.colSpan=8;el.textContent='未找到匹配用户。';}
  $('admin-total').textContent='共 '+count(total)+' 位用户';
  $('admin-page-label').textContent='第 '+page+' / '+Math.max(1,Math.ceil(total/limit))+' 页';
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
    fields('detail-account',[['用户 ID',user.id],['邮箱状态',user.email_verified?'已验证':'未验证'],['注册时间',date(user.created_at)]]);
    renderGrant(user);
    fields('detail-cloud',[['同步模式',mode(user.sync_mode)],['云端记录',count(user.cloud_record_count)],['云端存储',storage(user)],['网页记录',count(user.web_record_count)],['在线 PDF 记录',count(user.online_pdf_record_count)],['本地 PDF 记录',count(user.local_pdf_record_count)],['PDF 进度记录',count(user.progress_record_count)],['最近同步',date(user.last_cloud_sync_at)]]);
    $('admin-detail').hidden=false;status('');
  }catch(e){failed(e,id);}
}
function route(){const id=new URLSearchParams(location.hash.slice(1)).get('user');return id?detail(id):list();}
$('admin-search').onsubmit=e=>{e.preventDefault();query=$('search-query').value.trim();page=1;list();};
$('admin-prev').onclick=()=>{if(page>1){page--;list();}};
$('admin-next').onclick=()=>{if(page*limit<total){page++;list();}};
$('admin-back').onclick=()=>{location.hash='';};
$('admin-retry').onclick=route;
$('grant-plan').onchange=grantFields;
$('admin-grant').onsubmit=async e=>{
  e.preventDefault();
  const userId=selectedUser,id=sequence,plan=$('grant-plan').value;
  const day=$('grant-expiry').value;
  const ends_at=plan==='free'?null:originalGrant&&day===grantDay(originalGrant.ends_at)?originalGrant.ends_at:endOfDay(day);
  const reason=$('grant-reason').value.trim(),message=$('grant-status');
  if(plan!=='free'&&(!Number.isSafeInteger(ends_at)||ends_at<=Date.now())){message.textContent='请选择有效的到期日。';return;}
  if(!window.confirm(plan==='free'?'确定撤销赠送权益？付费订阅和试用不受影响。':'确定赠送 '+planName(plan)+' 至 '+date(ends_at-1)+'？不会产生扣费。'))return;
  $('grant-save').disabled=true;message.textContent='正在保存…';
  try{
    const res=await fetch(api+'/'+encodeURIComponent(userId)+'/entitlement',{method:'PUT',credentials:'same-origin',headers:{'Content-Type':'application/json'},body:JSON.stringify({plan,ends_at,reason})});
    if(!res.ok)throw Error('Save failed');
    if(id!==sequence)return;
    await detail(userId);
    if(selectedUser===userId&&!$('admin-detail').hidden)message.textContent='已保存。';
  }catch{if(id===sequence){message.textContent='保存失败，请重试。';$('grant-save').disabled=false;}}
};
window.addEventListener('hashchange',route);
window.addEventListener('pageshow',event=>{if(event.persisted)route();});
await route();
