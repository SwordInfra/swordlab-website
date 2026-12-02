import {EXTENSION_ID,fetchRelease,fetchTree,installRelease,validVersion,supportsRelease,supportsReceipt,validInstallToken,archivePath} from './orna-browser-package.js';
export {EXTENSION_ID};
const versionAtLeast=v=>validVersion(v)&&v.split('.').some((n,i)=>Number(n)>(i===2?52:0));
export const browserFromUA=ua=>/\bEdg\//.test(ua)?'edge':/\bChrome\//.test(ua)?'chrome':null;
export const isMacEdge=ua=>/Macintosh/.test(ua)&&browserFromUA(ua)==='edge';
export function isWebInstallAvailable(response,version){
 return response?.ok&&response.headers.get('content-type')==='application/x-apple-diskimage'&&versionAtLeast(version);
}
export function verifyInstallation(api,browser,{timeout=6000,expectedVersion=null,token=null}={}){
 return new Promise(resolve=>{
  const timer=setTimeout(()=>resolve(null),timeout);
  const finish=value=>{clearTimeout(timer);resolve(value);};
  try{
   if(!api?.runtime?.sendMessage)return finish(null);
   api.runtime.sendMessage(EXTENSION_ID,{type:expectedVersion?'orna-browser-install-status':'orna-install-status',...(expectedVersion&&validInstallToken(token)?{token}:{})},reply=>{
    if(api.runtime.lastError||reply?.ready!==true||reply.browser!==browser||!versionAtLeast(reply.version)||(expectedVersion&&reply.version!==expectedVersion))return finish(null);
    finish({version:reply.version,browser:reply.browser});
   });
  }catch{finish(null);}
 });
}
export async function initWebInstall(doc=document,win=window){
 const wizard=doc.querySelector('#macos-install');
 if(!wizard)return;
 const entry=doc.querySelector('#orna-web-entry'),legacy=doc.querySelector('#orna-direct-download'),start=doc.querySelector('#orna-install-start');
 const releaseStatus=doc.querySelector('#orna-download-status'),actual=browserFromUA(win.navigator.userAgent),native=isMacEdge(win.navigator.userAgent);
 let step=0,browser=actual,generation=0,checking=false,busy=false,release=null,prepared=null;
 const storageKey=native?'orna-browser-install':'orna-web-install';
 const persist=()=>{try{win.sessionStorage.setItem(storageKey,JSON.stringify({step,browser,prepared}));}catch{}};
 const matching=()=>/Macintosh/.test(win.navigator.userAgent)&&actual===browser;
 const status=doc.querySelector('#web-verify-status'),verify=doc.querySelector('#web-verify'),done=doc.querySelector('#web-install-done');
 const select=doc.querySelector('#web-select-folder'),prepareStatus=doc.querySelector('#web-prepare-status'),progress=doc.querySelector('#web-write-progress');
 const close=doc.querySelector('#web-install-close'),back=doc.querySelector('#web-install-back');
 for(const el of doc.querySelectorAll('[data-mac-browser]'))el.dataset.currentBrowser=String(el.dataset.macBrowser===actual&&/Macintosh/.test(win.navigator.userAgent));
 if(native){
  legacy.hidden=true;legacy.removeAttribute('data-orna-download');
  doc.querySelector('#web-native-prepare').hidden=false;doc.querySelector('#web-setup-prepare').hidden=true;
  doc.querySelector('#web-native-load').hidden=false;doc.querySelector('#web-setup-load').hidden=true;
  doc.querySelector('#web-prepare-label').textContent='Choose folder';
  doc.querySelector('#web-install-subtitle').textContent='Install directly in Microsoft Edge.';
  doc.querySelector('#web-done-message').textContent='Pin Orna to your toolbar and click its icon to start reading. In-browser updates are coming in a subsequent release.';
  doc.querySelector('[data-browser="chrome"]').disabled=true;
  doc.querySelector('[data-browser="chrome"]').title='Open this page in Chrome to install there.';
 }
 function choose(value){
  if(native&&value!=='edge')return;
  browser=value;generation++;checking=false;
  for(const b of wizard.querySelectorAll('[data-browser]'))b.setAttribute('aria-pressed',String(b.dataset.browser===value));
  doc.querySelector('#web-extensions-url').value=value?value+'://extensions/':'';
  if(value){
   doc.querySelector('#web-developer-image').src='/assets/orna-install/developer-'+value+'.png';
   doc.querySelector('#web-drag-image').src='/assets/orna-install/drag-'+value+'.png';
  }
  if(!wizard.hidden)persist();
  if(step===3)void check();
 }
 function show(n){
  if(native&&n>0&&!prepared)n=0;
  step=n;generation++;checking=false;
  if(prepared)doc.querySelector('#web-selected-folder').textContent=prepared.folder;
  for(const el of wizard.querySelectorAll('[data-step]'))el.hidden=Number(el.dataset.step)!==n;
  for(const el of wizard.querySelectorAll('[data-progress]')){
   el.classList.toggle('complete',Number(el.dataset.progress)<n);
   if(Number(el.dataset.progress)===n)el.setAttribute('aria-current','step');else el.removeAttribute('aria-current');
  }
  back.hidden=n===0;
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
  const result=await verifyInstallation(win.chrome,browser,native?{expectedVersion:prepared?.version,token:prepared?.token}:{});
  if(id!==generation||step!==3||wizard.hidden)return;
  checking=false;verify.disabled=false;
  if(result){
   doc.querySelector('#web-verify-title').textContent='You’re all set!';
   status.textContent='Orna '+result.version+' is installed and ready.';
   if(native&&prepared?.token)doc.querySelector('#web-done-message').textContent='Pin Orna to your toolbar. Future updates are available in Orna’s About page; allow access to the same installation folder when prompted.';
   verify.hidden=true;done.hidden=false;
  }else status.textContent='Orna is not ready in this browser yet. Finish loading the prepared folder, then check again. Refresh this page if you just installed Orna.';
 }
 async function prepare(){
  if(!native||busy||!release)return;
  busy=true;select.disabled=true;close.disabled=true;back.disabled=true;
  prepareStatus.textContent='Choose an empty installation folder…';progress.hidden=true;
  let writing=false;
  try{
   // The picker must run within the user's click activation, before fetches.
   const folder=await win.showDirectoryPicker({mode:'readwrite'});
   if(await folder.queryPermission({mode:'readwrite'})!=='granted')throw Error('Allow Edge to write to your selected folder.');
   for await(const _ of folder.values())throw Error('Choose an empty folder for Orna.');
   prepareStatus.textContent='Verifying the signed Orna release…';
   const tree=await fetchTree(release,win.fetch.bind(win));
   writing=true;progress.max=tree.size;progress.value=0;progress.hidden=false;
   const receipt=await installRelease(folder,tree,{release,onProgress:(n,total)=>{progress.value=n;prepareStatus.textContent='Preparing Orna… '+n+' / '+total+' files';}});
   prepared={folder:folder.name,version:release.version,...(receipt?{token:receipt.token}:{})};
   prepareStatus.textContent='Files prepared.';show(1);
  }catch(error){
   prepareStatus.textContent=error?.name==='AbortError'?'Folder selection cancelled. Choose a folder to continue.':writing?'Installation files could not be completed. Choose a new empty folder to retry.':(error.message||'Unable to prepare Orna. Try again.');
  }finally{busy=false;select.disabled=false;close.disabled=false;back.disabled=false;progress.hidden=true;}
 }
 select.addEventListener('click',prepare);
 choose(browser);
 start.addEventListener('click',()=>{wizard.hidden=false;show(prepared?1:0);wizard.scrollIntoView({block:'start'});doc.querySelector('#web-install-heading').focus();});
 close.addEventListener('click',()=>{if(busy)return;generation++;checking=false;wizard.hidden=true;prepared=null;try{win.sessionStorage.removeItem(storageKey);}catch{}start.focus();});
 for(const b of wizard.querySelectorAll('[data-browser]'))b.addEventListener('click',()=>choose(b.dataset.browser));
 for(const b of wizard.querySelectorAll('[data-next]'))b.addEventListener('click',()=>{if(!browser)return;show(Number(b.dataset.next));});
 back.addEventListener('click',()=>{if(native&&step===1)prepared=null;show(Math.max(0,step-1));});
 verify.addEventListener('click',check);
 win.addEventListener('focus',()=>{if(!wizard.hidden&&step===3&&done.hidden)void check();});
 for(const button of wizard.querySelectorAll('[data-copy]'))button.addEventListener('click',async()=>{
  const input=doc.getElementById(button.dataset.copy),message=doc.querySelector('#web-copy-status');
  try{await win.navigator.clipboard.writeText(input.value);message.textContent='Copied.';}
  catch{input.focus();input.select();message.textContent='Press Command+C to copy the selected text.';}
 });
 try{
  if(native){
   if(typeof win.showDirectoryPicker!=='function'||!win.isSecureContext||!win.crypto?.subtle||typeof win.DecompressionStream!=='function')throw Error('Browser installation requires a current version of Edge on macOS.');
   release=await fetchRelease(win.fetch.bind(win));
   const response=await win.fetch(archivePath(release),{method:'HEAD',signal:AbortSignal.timeout(10000)});
   if(!response.ok||Number(response.headers.get('content-length'))!==release.size)throw Error('Orna release is not available yet.');
   start.firstChild.textContent='Install for Edge ';
   doc.querySelector('#orna-setup-version').textContent='· v'+release.version;
  }else{
   const [response,versionResponse]=await Promise.all([
    win.fetch('/api/products/orna/download/macos-setup',{method:'HEAD',cache:'no-store'}),
    win.fetch('/api/products/orna/download/version',{cache:'no-store'})
   ]);
   const published=versionResponse.ok?await versionResponse.json():null;
   if(!isWebInstallAvailable(response,published?.version))return;
   doc.querySelector('#orna-setup-version').textContent='· v'+published.version;
   legacy.hidden=true;legacy.removeAttribute('data-orna-download');
  }
  entry.hidden=false;releaseStatus.hidden=true;
  try{
   const saved=JSON.parse(win.sessionStorage.getItem(storageKey));
   if(saved&&['edge','chrome'].includes(saved.browser)&&Number.isInteger(saved.step)&&saved.step>=0&&saved.step<=3){
    if(native&&saved.browser==='edge'&&saved.prepared&&typeof saved.prepared.folder==='string'&&saved.prepared.folder.length<=255&&supportsRelease(saved.prepared.version)&&(!supportsReceipt(saved.prepared.version)||validInstallToken(saved.prepared.token)))prepared=saved.prepared;
    wizard.hidden=false;choose(saved.browser);show(saved.step);
   }
  }catch{}
 }catch(error){
  if(native){releaseStatus.hidden=false;releaseStatus.textContent='Browser installation is temporarily unavailable. '+(error.message||'Please try again later.');}
 }
}
if(typeof document!=='undefined')void initWebInstall();
