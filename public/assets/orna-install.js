export const EXTENSION_ID='ilpahamkhcndfjpjjoolljlidffdfgof';
const versionAtLeast=v=>{
 if(typeof v!=='string'||!/^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(v))return false;
 const parts=v.split('.').map(Number);
 return parts.every(n=>n<=65535)&&(parts[0]>0||parts[1]>0||parts[2]>=53);
};
export const browserFromUA=ua=>/\bEdg\//.test(ua)?'edge':'chrome';
export function isWebInstallAvailable(response,version){
 return response?.ok&&response.headers.get('content-type')==='application/x-apple-diskimage'&&versionAtLeast(version);
}
export function verifyInstallation(api,browser,{timeout=6000}={}){
 return new Promise(resolve=>{
  const timer=setTimeout(()=>resolve(null),timeout);
  const finish=value=>{clearTimeout(timer);resolve(value);};
  try{
   if(!api?.runtime?.sendMessage)return finish(null);
   api.runtime.sendMessage(EXTENSION_ID,{type:'orna-install-status'},reply=>{
    if(api.runtime.lastError||reply?.ready!==true||reply.browser!==browser||!versionAtLeast(reply.version))return finish(null);
    finish({version:reply.version,browser:reply.browser});
   });
  }catch{finish(null);}
 });
}
export async function initWebInstall(doc=document,win=window){
 const wizard=doc.querySelector('#macos-install');
 if(!wizard)return;
 const entry=doc.querySelector('#orna-web-entry'),legacy=doc.querySelector('#orna-direct-download'),start=doc.querySelector('#orna-install-start');
 let step=0,browser=browserFromUA(win.navigator.userAgent),generation=0,checking=false;
 const persist=()=>{try{win.sessionStorage.setItem('orna-web-install',JSON.stringify({step,browser}));}catch{}};
 const actual=()=>browserFromUA(win.navigator.userAgent);
 const matching=()=>/Macintosh|Mac OS X/.test(win.navigator.userAgent)&&/\b(?:Chrome|Edg)\//.test(win.navigator.userAgent)&&actual()===browser;
 const status=doc.querySelector('#web-verify-status'),verify=doc.querySelector('#web-verify'),done=doc.querySelector('#web-install-done');
 function choose(value){
  browser=value;generation++;checking=false;
  for(const b of wizard.querySelectorAll('[data-browser]'))b.setAttribute('aria-pressed',String(b.dataset.browser===value));
  doc.querySelector('#web-extensions-url').value=value+'://extensions/';
  doc.querySelector('#web-developer-image').src='/assets/orna-install/developer-'+value+'.png';
  doc.querySelector('#web-drag-image').src='/assets/orna-install/drag-'+value+'.png';
  if(!wizard.hidden)persist();
  if(step===3)void check();
 }
 function show(n){
  step=n;generation++;checking=false;
  for(const el of wizard.querySelectorAll('[data-step]'))el.hidden=Number(el.dataset.step)!==n;
  for(const el of wizard.querySelectorAll('[data-progress]')){
   el.classList.toggle('complete',Number(el.dataset.progress)<n);
   if(Number(el.dataset.progress)===n)el.setAttribute('aria-current','step');else el.removeAttribute('aria-current');
  }
  doc.querySelector('#web-install-back').hidden=n===0;
  persist();
  if(n===3)void check();
 }
 async function check(){
  if(checking)return;
  const id=++generation;checking=true;
  done.hidden=true;verify.hidden=false;verify.disabled=true;
  doc.querySelector('#web-verify-title').textContent='Verify installation';
  if(!matching()){
   status.textContent='Open this Install page in '+(browser==='edge'?'Microsoft Edge':'Google Chrome')+' on your Mac to verify that browser.';
   verify.disabled=false;checking=false;return;
  }
  status.textContent='Checking this browser…';
  const result=await verifyInstallation(win.chrome,browser);
  if(id!==generation||step!==3||wizard.hidden)return;
  checking=false;verify.disabled=false;
  if(result){
   doc.querySelector('#web-verify-title').textContent='You’re all set!';
   status.textContent='Orna '+result.version+' is installed and ready.';
   verify.hidden=true;done.hidden=false;
  }else status.textContent='Orna is not ready in this browser yet. Finish loading the prepared folder, then check again. Refresh this page if you just installed Orna.';
 }
 choose(browser);
 start.addEventListener('click',()=>{wizard.hidden=false;show(0);wizard.scrollIntoView({block:'start'});doc.querySelector('#web-install-heading').focus();});
 doc.querySelector('#web-install-close').addEventListener('click',()=>{generation++;checking=false;wizard.hidden=true;try{win.sessionStorage.removeItem('orna-web-install');}catch{}start.focus();});
 for(const b of wizard.querySelectorAll('[data-browser]'))b.addEventListener('click',()=>choose(b.dataset.browser));
 for(const b of wizard.querySelectorAll('[data-next]'))b.addEventListener('click',()=>show(Number(b.dataset.next)));
 doc.querySelector('#web-install-back').addEventListener('click',()=>show(Math.max(0,step-1)));
 verify.addEventListener('click',check);
 win.addEventListener('focus',()=>{if(!wizard.hidden&&step===3&&done.hidden)void check();});
 for(const button of wizard.querySelectorAll('[data-copy]'))button.addEventListener('click',async()=>{
  const input=doc.getElementById(button.dataset.copy),message=doc.querySelector('#web-copy-status');
  try{await win.navigator.clipboard.writeText(input.value);message.textContent='Copied.';}
  catch{input.focus();input.select();message.textContent='Press Command+C to copy the selected text.';}
 });
 try{
  const [response,versionResponse]=await Promise.all([
   win.fetch('/api/products/orna/download/macos-setup',{method:'HEAD',cache:'no-store'}),
   win.fetch('/api/products/orna/download/version',{cache:'no-store'})
  ]);
  const release=versionResponse.ok?await versionResponse.json():null;
  if(!isWebInstallAvailable(response,release?.version))return;
  doc.querySelector('#orna-setup-version').textContent='· v'+release.version;
  entry.hidden=false;legacy.classList.add('legacy-download');
  const old=legacy.querySelector('a');old.firstChild.textContent='Legacy installer ';
  doc.querySelector('#orna-download-status').hidden=true;
  try{
   const saved=JSON.parse(win.sessionStorage.getItem('orna-web-install'));
   if(saved&&['edge','chrome'].includes(saved.browser)&&Number.isInteger(saved.step)&&saved.step>=0&&saved.step<=3){
    wizard.hidden=false;choose(saved.browser);show(saved.step);
   }
  }catch{}
 }catch{/* Retain the working legacy installer entry. */}
}
if(typeof document!=='undefined')void initWebInstall();
