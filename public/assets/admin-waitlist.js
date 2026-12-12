const $=id=>document.getElementById(id);
const path='/admin/api/account/waitlist',limit=20;
const content=$('waitlist-content'),rows=$('waitlist-rows'),status=$('waitlist-status'),retry=$('waitlist-retry'),selectAll=$('waitlist-select-all');
const labels={pending:'等待审批',invited:'已邀请',registered:'已注册',delivery_failed:'发送失败',expired:'已过期',revoked:'已撤销',sending:'发送中'};
const actions={approve:'审批',resend:'重发',revoke:'撤销'};
let page=1,search='',filter='all',total=0,busy=false,entries=[];
const selected=new Set();
const canApprove=e=>['pending','revoked'].includes(e.status);
const date=value=>value==null?'—':new Intl.DateTimeFormat('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}).format(value);
function say(message,error=false){status.textContent=message;status.dataset.tone=error?'error':'';}
async function api(body){
 const query=new URLSearchParams({page:String(page),limit:String(limit),search,status:filter});
 const response=await fetch(path+(body?'':'?'+query),{credentials:'same-origin',cache:'no-store',method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined});
 if(!response.ok){const e=Error('request_failed');e.status=response.status;throw e;}
 return response.json();
}
function cell(tr,value=''){const td=document.createElement('td');td.textContent=value;tr.append(td);return td;}
function updateControls(){
 const count=entries.filter(canApprove).length;
 $('waitlist-selected').textContent='已选 '+selected.size+' 项';
 $('waitlist-bulk').disabled=busy||selected.size===0;
 selectAll.disabled=busy||!count;
 selectAll.checked=count>0&&selected.size===count;
 selectAll.indeterminate=selected.size>0&&selected.size<count;
 $('waitlist-prev').disabled=busy||page<=1;
 $('waitlist-next').disabled=busy||page*limit>=total;
 for(const el of content.querySelectorAll('form input,form select,form button,#waitlist-refresh,[data-row-action]'))el.disabled=busy;
 for(const el of rows.querySelectorAll('input[type=checkbox]')){el.disabled=busy;el.checked=selected.has(el.value);}
}
function render(){
 rows.replaceChildren();selected.clear();
 $('waitlist-total').textContent='共 '+total+' 条申请';
 $('waitlist-page').textContent='第 '+page+' / '+Math.max(1,Math.ceil(total/limit))+' 页';
 for(const e of entries){
  const tr=document.createElement('tr'),selection=cell(tr);
  if(canApprove(e)){
   const check=document.createElement('input');check.type='checkbox';check.value=e.id;check.setAttribute('aria-label','选择 '+e.email);
   check.onchange=()=>{if(check.checked)selected.add(e.id);else selected.delete(e.id);updateControls();};selection.append(check);
  }
  cell(tr,e.email).className='waitlist-email';
  const state=cell(tr,labels[e.status]||'未知');state.className='invite-state';state.dataset.state=e.status;
  cell(tr,date(e.requested_at));cell(tr,date(e.approved_at));cell(tr,date(e.expires_at));
  const action=cell(tr);action.className='waitlist-actions';
  const available=canApprove(e)?['approve']:e.status==='registered'?[]:['resend','revoke'];
  for(const op of available){
   const button=document.createElement('button');button.type='button';button.dataset.rowAction=op;button.textContent=actions[op];button.onclick=()=>mutate(op,[e.id]);action.append(button);
  }
  if(!available.length)action.textContent='—';
  rows.append(tr);
 }
 if(!entries.length){const tr=document.createElement('tr');const td=cell(tr,'暂无申请');td.colSpan=7;td.className='waitlist-empty';rows.append(tr);}
 updateControls();
}
async function load(){
 const data=await api();total=data.total;
 const last=Math.max(1,Math.ceil(total/limit));
 if(page>last){page=last;return load();}
 entries=data.entries;render();content.hidden=false;retry.hidden=true;
}
function unavailable(e){
 if(e.status===403||e.status===404){
  content.hidden=true;rows.replaceChildren();entries=[];selected.clear();
  say(e.status===403?'需要管理员权限。':'候补名单尚未启用。',e.status===403);
 }else say('操作失败，请刷新后重试。',true);
 retry.hidden=false;
}
async function run(fn){
 if(busy)return;busy=true;updateControls();retry.disabled=true;
 try{await fn();}catch(e){unavailable(e);}finally{busy=false;retry.disabled=false;updateControls();}
}
function report(action,result){
 const success=result.results.filter(r=>r.status==='invited'||r.status==='revoked').length;
 const failed=result.results.filter(r=>r.status==='delivery_failed').length;
 const skipped=result.results.length-success-failed;
 say(action+'完成：成功 '+success+'，发送失败 '+failed+'，未处理 '+skipped+'。',failed+skipped>0);
}
function mutate(action,ids){
 if(busy||!ids.length)return;
 const question=action==='approve'?'确定审批 '+ids.length+' 条申请并发送邀请邮件？':action==='resend'?'确定重发邀请？旧注册链接将失效。':'确定撤销注册资格？已注册账号不受影响。';
 if(!confirm(question))return;
 void run(async()=>{const result=await api({action,ids});report(actions[action],result);await load();});
}
selectAll.onchange=()=>{selected.clear();if(selectAll.checked)for(const e of entries.filter(canApprove))selected.add(e.id);updateControls();};
$('waitlist-bulk').onclick=()=>mutate('approve',[...selected]);
$('waitlist-search').onsubmit=e=>{e.preventDefault();search=$('waitlist-query').value.trim();filter=$('waitlist-filter').value;page=1;void run(async()=>{await load();say('');});};
$('waitlist-filter').onchange=()=>{filter=$('waitlist-filter').value;page=1;void run(async()=>{await load();say('');});};
$('waitlist-refresh').onclick=retry.onclick=()=>run(async()=>{await load();say('');});
$('waitlist-prev').onclick=()=>run(async()=>{if(page>1)page--;await load();say('');});
$('waitlist-next').onclick=()=>run(async()=>{if(page*limit<total)page++;await load();say('');});
$('waitlist-add').onsubmit=e=>{
 e.preventDefault();if(busy)return;
 const action=e.submitter?.value||'add',email=$('waitlist-email').value.trim();
 if(action==='add_and_approve'&&!confirm('确定向 '+email+' 发送邀请邮件？'))return;
 void run(async()=>{const result=await api({action,email});if(action==='add_and_approve')report('邀请',result);else say('邮箱已添加或已存在。');
 $('waitlist-email').value='';page=1;search='';filter='all';$('waitlist-query').value='';$('waitlist-filter').value='all';await load();});
};
await run(async()=>{await load();say('');});
