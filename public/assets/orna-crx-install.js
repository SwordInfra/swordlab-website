const BASE='https://assets.swordlab.dev/orna/crx/';
const RELEASE_ENDPOINT='/api/products/orna/install/crx';
const ID=/^[a-p]{32}$/;
const VERSION=/^(0|[1-9]\d{0,4})(\.(0|[1-9]\d{0,4})){2}$/;
const validVersion=v=>typeof v==='string'&&VERSION.test(v)&&v.split('.').every(n=>Number(n)<=65535);
const validId=id=>typeof id==='string'&&ID.test(id);
export function validCrxRelease(r){
 if(!r||!validId(r.id)||!validVersion(r.version)||typeof r.url!=='string')return false;
 const prefix=BASE+'releases/';
 return r.url.startsWith(prefix)&&/^[a-f0-9]{64}$/.test(r.url.slice(prefix.length,prefix.length+64))&&r.url.slice(prefix.length+64)==='/Orna-'+r.version+'.crx';
}
export function parseCrxUpdate(xml,pinnedId){
 if(typeof xml!=='string'||xml.length>4096||!validId(pinnedId))return null;
 const match=/^<\?xml version="1\.0" encoding="UTF-8"\?>\s*<gupdate xmlns="http:\/\/www\.google\.com\/update2\/response" protocol="2\.0"><app appid="([a-p]{32})"><updatecheck codebase="([^"]+)" version="([0-9.]+)"\/><\/app><\/gupdate>\s*$/.exec(xml);
 if(!match||match[1]!==pinnedId)return null;
 const release={id:match[1],url:match[2],version:match[3]};
 return validCrxRelease(release)?release:null;
}
function browserFromUA(ua){
 if(/\b(?:OPR|Vivaldi|YaBrowser|EdgA|EdgiOS|CriOS|SamsungBrowser)\//.test(ua))return null;
 return /\bEdg\//.test(ua)?'edge':null;
}
export function validProfileDownload(url,browser){
 if(typeof url!=='string'||browser!=='edge')return false;
 try{
  const parsed=new URL(url);
  return parsed.protocol==='https:'&&!parsed.port&&!parsed.username&&!parsed.password&&!parsed.hash&&/^[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/.test(parsed.hostname)&&parsed.pathname==='/swordlab-downloads/orna/crx/profiles/Orna-'+browser+'.mobileconfig'&&/^[a-f0-9]{64}$/.test(parsed.searchParams.get('X-Amz-Signature')||'')&&parsed.searchParams.get('X-Amz-Expires')==='600';
 }catch{return false;}
}
export function detectCrxBrowser(ua){return /Macintosh/.test(ua)&&!/\bMobile\b/.test(ua)?browserFromUA(ua):null;}
const cmp=(a,b)=>{const x=a.split('.').map(Number),y=b.split('.').map(Number);for(let i=0;i<3;i++){if(x[i]!==y[i])return x[i]-y[i];}return 0;};
export function probeCrx(api,browser,release,{timeout=2500}={}){
 return new Promise(resolve=>{
  if(browser!=='edge'||!validCrxRelease(release)||!api?.runtime?.sendMessage)return resolve({status:'missing'});
  const timer=setTimeout(()=>resolve({status:'missing'}),timeout);
  const finish=result=>{clearTimeout(timer);resolve(result);};
  try{api.runtime.sendMessage(release.id,{type:'orna-crx-install-status'},reply=>{
   if(api.runtime.lastError||reply?.ready!==true||reply.id!==release.id||reply.channel!=='crx'||reply.browser!==browser||!validVersion(reply.version))return finish({status:'missing'});
   const order=cmp(reply.version,release.version);
   finish({status:order===0?'verified':order<0?'outdated':'newer',version:reply.version});
  });}catch{finish({status:'missing'});}
 });
}
export function openCrxLibrary(api,browser,release,{timeout=5000}={}){
 return new Promise(resolve=>{
  if(browser!=='edge'||!validCrxRelease(release)||!api?.runtime?.sendMessage)return resolve(false);
  const timer=setTimeout(()=>resolve(false),timeout);
  const finish=result=>{clearTimeout(timer);resolve(result);};
  try{api.runtime.sendMessage(release.id,{type:'orna-crx-open-library'},reply=>{
   finish(!api.runtime.lastError&&reply?.opened===true);
  });}catch{finish(false);}
 });
}
export async function verifyCrxUntil(probe,{attempts=20,pause=()=>new Promise(r=>setTimeout(r,1000)),active=()=>true}={}){
 let observed={status:'missing'};
 for(let n=0;n<attempts;n++){
  if(!active())return {status:'cancelled'};
  const result=await probe();
  if(!active())return {status:'cancelled'};
  if(result.status==='verified'||result.status==='newer')return result;
  if(result.status==='outdated')observed=result;
  if(n+1<attempts)await pause();
 }
 return observed;
}

export async function initCrxInstall(doc=document,win=window){
 const root=doc.querySelector('#crx-install');if(!root)return;
 const by=id=>doc.getElementById(id);
 const ua=win.navigator.userAgent,brand=browserFromUA(ua),browser=detectCrxBrowser(ua);
 const browserName=brand==='edge'?'Microsoft Edge':'Your browser';
 const os=/Macintosh/.test(ua)?'macOS':/Windows NT/.test(ua)?'Windows':/Linux/.test(ua)?'Linux':'This device';
 const key='orna-crx-install-v1';
 let release=null,state='loading',generation=0,profileBusy=false,authorizationFrom='download';
 by('crx-browser-name').textContent=browserName;
 by('crx-platform').textContent=os+(os==='macOS'?' · Apple silicon & Intel':'');
 by('crx-detected').hidden=!brand;
 if(brand){by('crx-browser-logo').src='/assets/browser-'+brand+'.svg';by('crx-browser-logo').hidden=false;}else by('crx-generic-browser').hidden=false;
 for(const el of root.querySelectorAll('[data-browser-name]'))el.textContent=browserName;
 by('crx-profile-name').textContent='Orna-'+(browser||'edge')+'.mobileconfig';
 const persist=()=>{try{
  if(release&&['approve','install','verify'].includes(state))win.sessionStorage.setItem(key,JSON.stringify({state,browser,id:release.id,version:release.version,authorizationFrom}));
  else win.sessionStorage.removeItem(key);
 }catch{}};
 function show(next,{focus=true}={}){
  // Only entering Install from an authorization screen changes its return destination.
  if(next==='install'&&(state==='download'||state==='approve'))authorizationFrom=state;
  state=next;generation++;
  root.dataset.state=state;
  for(const el of root.querySelectorAll('[data-crx-step]'))el.hidden=el.dataset.crxStep!==state;
  const step=state==='download'||state==='approve'?1:state==='done'?3:2;
  for(const el of root.querySelectorAll('[data-crx-progress]')){
   const number=Number(el.dataset.crxProgress);el.classList.toggle('complete',number<step);
   el.querySelector('.crx-step-number').textContent=number<step?'✓':number;
   if(number===step)el.setAttribute('aria-current','step');else el.removeAttribute('aria-current');
  }
  by('crx-progress').hidden=['loading','unavailable','unsupported'].includes(state);
  persist();
  if(focus)root.querySelector('[data-crx-step="'+state+'"] h2')?.focus({preventScroll:true});
 }
 function verified(result,{alreadyInstalled=false}={}){
  by('crx-installed-version').textContent='Version '+result.version+' · Verified';
  by('crx-done-title').textContent=alreadyInstalled?'Orna is installed':'You’re all set!';
  by('crx-get-started-label').textContent=alreadyInstalled?'Open Orna':'Get started';
  by('crx-done-description').hidden=alreadyInstalled;
  by('crx-done-note').hidden=alreadyInstalled;
  show('done');
  if(alreadyInstalled)by('crx-progress').hidden=true;
 }
 function mismatch(result){
  by('crx-mismatch-title').textContent=result.status==='newer'?'A newer version is installed':'An update is available';
  by('crx-mismatch-text').textContent='Installed: '+result.version+' · Available: '+release.version+'. '+(result.status==='newer'?'Keep your installed version. Check again when the release listing refreshes.':'Your browser manages Orna updates. Check again after updating or restarting the browser.');
  show('mismatch');
 }
 async function verify(){
  show('verify');
  const token=generation;
  const result=await verifyCrxUntil(()=>probeCrx(win.chrome,browser,release),{active:()=>generation===token});
  if(generation!==token||result.status==='cancelled')return;
  if(result.status==='verified')verified(result);
  else if(result.status==='outdated'||result.status==='newer')mismatch(result);
  else show('error');
 }
 async function downloadProfile(){
  if(!release||profileBusy||state!=='download')return;
  profileBusy=true;
  const token=generation,button=by('crx-download-profile');
  button.disabled=true;
  by('crx-download-error').hidden=true;
  try{
   const response=await win.fetch(RELEASE_ENDPOINT+'/profile/'+browser,{cache:'no-store',signal:AbortSignal.timeout(10000)});
   if(!response.ok)throw Error('Profile authorization failed');
   const {url}=await response.json();
   if(!validProfileDownload(url,browser))throw Error('Invalid profile authorization');
   if(token!==generation)return;
   // Browser downloads the object directly from private R2. No Blob proxy,
   // CORS permission, or temporary URL persisted in session storage.
   const a=doc.createElement('a');
   a.href=url;a.referrerPolicy='no-referrer';doc.body.append(a);a.click();a.remove();
   show('approve');
  }catch{
   if(token===generation)by('crx-download-error').hidden=false;
  }finally{profileBusy=false;button.disabled=false;}
 }
 by('crx-download-profile').addEventListener('click',downloadProfile);
 for(const el of root.querySelectorAll('[data-crx-go]'))el.addEventListener('click',()=>{if(release)show(el.dataset.crxGo==='authorization'?authorizationFrom:el.dataset.crxGo);});
 by('crx-install-link').addEventListener('click',event=>{
  if(!release||state!=='install'){event.preventDefault();return;}
  // Preserve only the approved official path in the cross-origin referrer.
  // Do not send arbitrary URL query strings or fragments to the asset origin.
  if(win.location.search||win.location.hash)win.history.replaceState(null,'',win.location.pathname);
  void verify();
 });
 by('crx-get-started').addEventListener('click',async()=>{
  const button=by('crx-get-started'),error=by('crx-open-error');
  if(state!=='done'||!release||button.disabled)return;
  button.disabled=true;error.hidden=true;
  if(win.location.search||win.location.hash)win.history.replaceState(null,'',win.location.pathname);
  try{error.hidden=await openCrxLibrary(win.chrome,browser,release);}
  finally{button.disabled=false;}
 });
 by('crx-check-update').addEventListener('click',()=>win.location.reload());
 by('crx-reload').addEventListener('click',()=>win.location.reload());
 if(!browser||win.navigator.brave){
  by('crx-unsupported-title').textContent=os==='Windows'?'Windows installation is coming soon':'Open this page in Microsoft Edge on your Mac';
  by('crx-unsupported-text').textContent=os==='Windows'?'The new browser-native Windows installation is not available yet.':'Orna’s new installation is available for Microsoft Edge on macOS.';
  show('unsupported',{focus:false});return;
 }
 try{
  const response=await win.fetch(RELEASE_ENDPOINT,{cache:'no-store',signal:AbortSignal.timeout(10000)});
  if(!response.ok)throw Error('unavailable');
  release=await response.json();
  if(!validCrxRelease(release))throw Error('invalid release');
  by('crx-install-link').href=release.url;by('crx-release-version').textContent='v'+release.version;
  let saved;try{saved=JSON.parse(win.sessionStorage.getItem(key));}catch{}
  const result=await probeCrx(win.chrome,browser,release);
  if(result.status==='verified'){
   const completingInstall=saved?.state==='verify'&&saved.browser===browser&&saved.id===release.id&&saved.version===release.version;
   verified(result,{alreadyInstalled:!completingInstall});return;
  }
  if(result.status==='outdated'||result.status==='newer'){mismatch(result);return;}
  if(saved?.browser===browser&&saved.id===release.id&&saved.version===release.version){
   // Older sessions do not identify the authorization route. Return to its start.
   authorizationFrom=saved.authorizationFrom==='approve'?'approve':'download';
   if(saved.state==='verify'){void verify();return;}
   if(['approve','install'].includes(saved.state)){show(saved.state);return;}
  }
  show('download',{focus:false});
 }catch{release=null;show('unavailable',{focus:false});}
}
if(typeof document!=='undefined')void initCrxInstall();
