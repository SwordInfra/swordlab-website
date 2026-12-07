const $=id=>document.getElementById(id);
const path='/admin/api/account/invitations';
const form=$('invite-create'),status=$('invite-status'),rows=$('invite-rows');
let page=1,busy=false;
const labels={available:'未使用',claimed:'已领取',used:'已注册',expired:'已过期',revoked:'已撤销'};
const date=value=>new Intl.DateTimeFormat('zh-CN',{dateStyle:'medium',timeStyle:'short'}).format(value);
async function api(body){
 const response=await fetch(path+(body?'':'?page='+page+'&limit=50'),{credentials:'same-origin',cache:'no-store',method:body?'POST':'GET',headers:body?{'Content-Type':'application/json'}:{},body:body?JSON.stringify(body):undefined});
 if(!response.ok)throw Error('request_failed');
 return response.json();
}
function say(value,error=false){status.textContent=value;status.dataset.tone=error?'error':'';}
function cell(row,value){const td=document.createElement('td');td.textContent=value;row.append(td);return td;}
async function load(){
 const data=await api();rows.replaceChildren();
 $('invite-total').textContent='共 '+data.total+' 个';
 $('invite-page').textContent='第 '+page+' 页';
 $('invite-prev').disabled=page<=1;$('invite-next').disabled=page*data.limit>=data.total;
 for(const item of data.invitations){
  const tr=document.createElement('tr');
  cell(tr,item.test?'测试':'普通');
  const state=cell(tr,item.test&&item.status==='available'?'有效':labels[item.status]||'未知');state.className='invite-state';state.dataset.state=item.status;cell(tr,date(item.created_at));cell(tr,item.test?'永久有效':date(item.expires_at));cell(tr,item.claimed_email||'—');
  const action=cell(tr,'');
  if(['available','claimed'].includes(item.status)){
   const button=document.createElement('button');button.type='button';button.textContent='撤销';
   button.onclick=()=>{if(confirm('确定撤销此邀请码？已注册账号不受影响。'))void run(async()=>{await api({revoke:item.id});await load();say('邀请码已撤销。');});};
   action.append(button);
  }else action.textContent='—';
  rows.append(tr);
 }
}
async function run(fn){
 if(busy)return;busy=true;form.querySelector('button[type=submit]').disabled=true;
 try{await fn();}catch{say('操作失败，请刷新后重试。',true);}finally{busy=false;form.querySelector('button[type=submit]').disabled=false;}
}
function updateType(){
 const testing=form.elements.type.value==='test';
 $('invite-days').hidden=testing;
 form.elements.days.disabled=testing;
 $('invite-test-hint').hidden=!testing;
}
form.elements.type.onchange=updateType;
updateType();
form.onsubmit=e=>{e.preventDefault();void run(async()=>{
 const result=await api(form.elements.type.value==='test'?{test:true}:{days:Number(form.elements.days.value)});
 $('invite-code').textContent=result.code;$('invite-result').hidden=false;
 page=1;await load();say('邀请码已生成，仅在此处显示一次。');
});};
$('invite-copy').onclick=async()=>{try{await navigator.clipboard.writeText($('invite-code').textContent);say('已复制。');}catch{say('请手动复制邀请码。',true);}};
$('invite-refresh').onclick=()=>run(load);
$('invite-prev').onclick=()=>run(async()=>{if(page>1)page--;await load();});
$('invite-next').onclick=()=>run(async()=>{page++;await load();});
await run(load);
