import {parseCrxUpdate,windowsAuthorizationCommands} from '../../../public/assets/orna-crx-install.js';
import {downloadSigningReady,signDownload,validDownloadObject} from './download-signing.mjs';
const prefix='/api/products/orna/install/crx';
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const fail=(status,error)=>Response.json({error},{status,headers});
export async function crxInstallRelease(request,env){
 if(request.method!=='GET')return fail(405,'method_not_allowed');
 if(env.ORNA_CRX_INSTALL_ENABLED!=='true')return fail(404,'crx_not_available');
 const path=new URL(request.url).pathname;
 const browser=path===prefix+'/profile/edge'?'edge':null;
 const windows=path===prefix+'/windows'||path===prefix+'/windows/authorize.cmd'||path===prefix+'/windows/remove.cmd';
 if(path!==prefix&&!browser&&!windows)return fail(404,'not_found');
 try{
  const store=env.DOWNLOADS,id=env.ORNA_CRX_EXTENSION_ID;
  if(!downloadSigningReady(env)||typeof id!=='string'||!/^[a-p]{32}$/.test(id))return fail(503,'crx_unavailable');
  const object=await store.get('orna/crx/update.xml');
  if(!object||!Number.isSafeInteger(object.size)||object.size<=0||object.size>4096)return fail(503,'crx_unavailable');
  const xml=await object.text(),release=parseCrxUpdate(xml,id);
  if(!release)return fail(503,'crx_unavailable');
  const keys=[release.url.slice('https://assets.swordlab.dev/'.length)];
  if(!windows)keys.push('orna/crx/profiles/Orna-edge.mobileconfig');
  const objects=await Promise.all(keys.map(key=>store.head(key)));
  if(objects.some((o,i)=>!validDownloadObject(o,keys[i])))return fail(503,'crx_unavailable');
  if(windows){
   const metadata={...release,account:env.ORNA_DOWNLOADS_R2_ACCOUNT_ID};
   if(path===prefix+'/windows')return Response.json(metadata,{headers});
   const remove=path.endsWith('/remove.cmd');
   const command=windowsAuthorizationCommands(metadata)[remove?'remove':'apply'];
   // All dynamic fields are strict hex/extension IDs. Reject CMD metacharacters
   // that could break the quoted PowerShell argument; do not use encoded commands.
   if(/[\"%\r\n]/.test(command))return fail(503,'crx_unavailable');
   const filename=remove?'Orna-remove-authorization.cmd':'Orna-authorize.cmd';
   const body=['@echo off','title Orna authorization - SwordLab','echo SwordLab - Orna','echo.', '"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoLogo -NoProfile -NonInteractive -Command "'+command+'"','if errorlevel 1 (','  echo.','  echo Authorization could not be completed. No conflicting policies should be overwritten.','  pause','  exit /b 1',')','echo.','echo Return to the Orna installation page.','timeout /t 3 /nobreak >nul','exit /b 0',''].join('\r\n');
   return new Response(body,{headers:{...headers,'Content-Type':'application/octet-stream','Content-Disposition':'attachment; filename="'+filename+'"'}});
  }
  if(path===prefix)return Response.json(release,{headers});
  return Response.json({url:await signDownload(env,'orna/crx/profiles/Orna-'+browser+'.mobileconfig')},{headers});
 }catch{return fail(503,'crx_unavailable');}
}
