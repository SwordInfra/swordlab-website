import {setCopy} from './site-copy.mjs';
import {authorizationRows,authorizationResult} from './orna-authorization-state.mjs';

const $=id=>document.getElementById(id),base='/api/products/orna/storage-auth/v1';
const list=$('authorization-list'),dialog=$('authorization-dialog'),retry=$('authorization-retry');
let rows=[],busy=false,selected=null;
const say=(copy='')=>{setCopy($('authorization-message'),copy);$('authorization-message').hidden=!copy;};
const pendingResult=new URL(location.href).searchParams.get('storage_auth');
if(location.search)history.replaceState(null,'',location.pathname);
async function request(path,input){
  const response=await (globalThis.ornaRead??fetch)(base+path,{credentials:'same-origin',cache:'no-store',method:input===undefined?'GET':'POST',
    ...(input===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(input)})});
  if(response.status===401){location.replace('/account/?product=orna&view=authorizations');return null;}
  if(response.status===403&&(await response.clone().json().catch(()=>null))?.error==='orna_activation_required'){location.replace('/products/orna/activate/?continue=authorizations');return null;}
  if(!response.ok)throw Error('Authorization request failed');
  return response.json();
}
function updateButtons(){
  for(const row of rows){
    const el=list.querySelector('[data-storage-provider="'+row.provider+'"]');
    el.querySelector('button').disabled=busy||row.disabled;
  }
}
function render(data){
  rows=authorizationRows(data);
  for(const row of rows){
    const el=list.querySelector('[data-storage-provider="'+row.provider+'"]'),status=el.querySelector('.authorization-status'),identity=el.querySelector('.authorization-identity'),button=el.querySelector('button');
    setCopy(status,row.status);status.dataset.status=row.connected?'connected':'disconnected';
    identity.textContent=row.connection?.display_identity||'';identity.hidden=!row.connection;
    setCopy(button,row.action);
    button.onclick=()=>row.connected?confirmRevoke(row):authorize(row);
  }
  $('authorization-entitlement').hidden=data.can_authorize;
  list.hidden=false;updateButtons();
}
async function load(notice='',warm=false){
  if(busy)return;
  busy=true;updateButtons();retry.hidden=true;if(!warm)say('Loading authorizations…');
  try{const data=await request('/connections');if(data){render(data);say(notice);}}
  catch{list.hidden=true;say('Unable to load authorizations. Please retry.');retry.hidden=false;}
  finally{busy=false;updateButtons();}
}
async function authorize(row){
  if(busy||row.disabled||row.connected)return;
  busy=true;updateButtons();say('Authorizing…');
  try{
    const data=await request('/authorize',{provider:row.provider});
    if(!data)return;
    const url=new URL(data.authorization_url);
    const expected=row.provider==='google_drive'?'https://accounts.google.com/o/oauth2/v2/auth':'https://www.dropbox.com/oauth2/authorize';
    if(url.origin+url.pathname!==expected||url.username||url.password||url.hash)throw Error('Invalid authorization URL');
    location.assign(url.href);
  }catch{say('Authorization failed. Please retry.');}
  finally{busy=false;updateButtons();}
}
function confirmRevoke(row){
  if(busy||row.disabled||!row.connected)return;
  selected=row;
  $('authorization-dialog-account').textContent=row.connection.display_identity;
  dialog.showModal();$('authorization-cancel').focus();
}
$('authorization-cancel').onclick=()=>dialog.close();
dialog.onclose=()=>{selected=null;};
$('authorization-confirm').onclick=async()=>{
  if(busy||!selected)return;
  const row=selected;dialog.close();busy=true;updateButtons();say('Revoking access…');
  let notice='Access revoked.';
  try{
    const result=await request('/revoke',{provider:row.provider,connection_id:row.connection.connection_id,expected_version:row.connection.version,confirm:true});
    if(!result)return;
    if(result.status!=='disconnected')throw Error('Invalid revoke result');
  }catch{notice='Unable to revoke access. Please retry.';}
  finally{busy=false;}
  await load(notice);
};
retry.onclick=()=>load();
list.closest('main').ornaView={refresh(warm){
  if(!warm&&!busy)list.hidden=true;
  return load('',warm);
}};
await load(authorizationResult(pendingResult)||'');
