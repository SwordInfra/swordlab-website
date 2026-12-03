import {setCopy} from './site-copy.mjs';
// Profile success feedback is transient; authentication and error messages persist.
export function createAccountMessage(el,isProfile,{schedule=setTimeout,cancel=clearTimeout}={}){
  let timer=null;
  return function message(text,tone='error'){
    if(timer!==null){cancel(timer);timer=null;}
    setCopy(el,text);el.hidden=!text;el.dataset.tone=text?tone:'info';
    if(text&&tone==='success'&&isProfile()){
      timer=schedule(()=>{timer=null;setCopy(el,'');el.hidden=true;el.dataset.tone='info';},3000);
    }
  };
}
const $=id=>document.getElementById(id);
const MAX_FILE=2*1024*1024, MAX_AVATAR=64*1024;
async function thumbnail(file){
  if(!['image/jpeg','image/png'].includes(file.type)||file.size>MAX_FILE||!file.size)throw Error('Choose a JPG or PNG file no larger than 2 MB.');
  const bitmap=await createImageBitmap(file);
  try{
    if(bitmap.width*bitmap.height>40_000_000)throw Error('This image is too large to process.');
    const canvas=document.createElement('canvas');canvas.width=canvas.height=256;
    const ctx=canvas.getContext('2d');ctx.fillStyle='#ffffff';ctx.fillRect(0,0,256,256);
    const side=Math.min(bitmap.width,bitmap.height);
    ctx.drawImage(bitmap,(bitmap.width-side)/2,(bitmap.height-side)/2,side,side,0,0,256,256);
    for(const quality of [.85,.7,.55,.4]){
      const data=canvas.toDataURL('image/jpeg',quality);
      if(data.startsWith('data:image/jpeg;base64,')&&data.length<=MAX_AVATAR)return data;
    }
    throw Error('Unable to resize this photo. Try another image.');
  }finally{bitmap.close();}
}
export function installProfile({api,message,onExpired}){
  let user=null,busy=false;
  const nameForm=$('profile-name-form'),passwordForm=$('profile-password-form'),file=$('profile-file');
  const controls=['profile-upload','profile-remove','profile-edit','profile-name-cancel','profile-password-toggle','profile-password-cancel','signout'].map($);
  function render(next){
    user=next;
    $('profile-name').textContent=user.name;
    $('profile-email').textContent=user.email;
    $('profile-initials').textContent=Array.from(user.name.trim()).slice(0,2).join('').toUpperCase();
    const photo=typeof user.image==='string'&&/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(user.image)&&user.image.length<=MAX_AVATAR;
    $('profile-image').hidden=!photo;$('profile-initials').hidden=photo;$('profile-remove').hidden=!photo;
    if(photo)$('profile-image').src=user.image;else $('profile-image').removeAttribute('src');
  }
  function edit(open){
    nameForm.hidden=!open;$('profile-name-display').hidden=open;
    if(open){$('profile-name-input').value=user.name;$('profile-name-input').focus();$('profile-name-input').select();}
    else $('profile-edit').focus();
  }
  function password(open){
    passwordForm.hidden=!open;$('profile-password-toggle').setAttribute('aria-expanded',String(open));
    passwordForm.reset();
    if(open)passwordForm.elements.currentPassword.focus();
  }
  function setBusy(value){
    busy=value;for(const el of controls)el.disabled=value;
    for(const el of [...nameForm.elements,...passwordForm.elements])el.disabled=value;
  }
  async function save(action,success,fallback){
    if(busy||!user)return false;
    setBusy(true);message('');
    try{await action();message(success,'success');return true;}
    catch(error){if(error.status===401){onExpired();return false;}
      message(error.status===429?'Too many attempts. Please try again later.':error.code==='INVALID_PASSWORD'?'Current password is incorrect.':fallback);return false;}
    finally{setBusy(false);}
  }
  async function update(patch){await api('/api/auth/update-user',patch);render({...user,...patch});}
  $('profile-edit').onclick=()=>edit(true);
  $('profile-name-cancel').onclick=()=>edit(false);
  nameForm.addEventListener('keydown',event=>{if(event.key==='Escape'&&!busy){event.preventDefault();edit(false);}});
  nameForm.onsubmit=async event=>{
    event.preventDefault();const name=$('profile-name-input').value.trim();
    if(name.length<2||name.length>64){message('Use 2–64 characters for your username.');return;}
    if(name===user.name){edit(false);return;}
    if(await save(()=>update({name}),'Username updated.','Unable to update your username. Try again.'))edit(false);
  };
  $('profile-upload').onclick=()=>file.click();
  file.onchange=async()=>{
    const selected=file.files[0];file.value='';if(!selected||busy)return;
    await save(async()=>update({image:await thumbnail(selected)}),'Profile photo updated.','Unable to upload photo. Choose a JPG or PNG no larger than 2 MB and try again.');
  };
  $('profile-remove').onclick=()=>save(()=>update({image:null}),'Profile photo removed.','Unable to remove photo. Try again.');
  $('profile-password-toggle').onclick=()=>password(passwordForm.hidden);
  $('profile-password-cancel').onclick=()=>password(false);
  passwordForm.onsubmit=async event=>{
    event.preventDefault();const {currentPassword,newPassword,confirmation}=passwordForm.elements;
    if(newPassword.value!==confirmation.value){message('New passwords do not match.');return;}
    if(newPassword.value===currentPassword.value){message('Choose a different password.');return;}
    if(await save(()=>api('/api/auth/change-password',{currentPassword:currentPassword.value,newPassword:newPassword.value}),'Password updated.','Unable to change password. Check your current password and try again.'))password(false);
  };
  return {get busy(){return busy;},render,reset(){user=null;nameForm.hidden=true;$('profile-name-display').hidden=false;password(false);file.value='';$('profile-settings').hidden=true;$('profile-image').removeAttribute('src');$('profile-name').textContent=$('profile-email').textContent=$('profile-initials').textContent='';}};
}
