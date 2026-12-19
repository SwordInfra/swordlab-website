import {parseCrxUpdate,windowsAuthorizationFile} from '../../../public/assets/orna-crx-install.js';
import {downloadSigningReady,signDownload,validDownloadObject} from './download-signing.mjs';
import {publishedNotes,validVersion} from './release-notes.mjs';
const prefix='/api/products/orna/install/crx';
export const initialPackagePath='/products/orna/download/package.crx';
export const chromePackagePath='/products/orna/download/chrome/package.crx';
export const isChromeInstallPath=path=>[prefix+'/chrome',prefix+'/profile/chrome',prefix+'/chrome/windows',prefix+'/chrome/windows/authorize.cmd',prefix+'/chrome/windows/remove.cmd',chromePackagePath].includes(path);
export const isInitialPackagePath=path=>path===initialPackagePath||path===chromePackagePath;
export function isCrxInstallPath(path){return isChromeInstallPath(path)||[prefix,prefix+'/windows',prefix+'/windows/authorize.cmd',prefix+'/windows/remove.cmd',prefix+'/profile/edge',initialPackagePath].includes(path);}
export const isRemovalPath=path=>[prefix+'/windows/remove.cmd',prefix+'/chrome/windows/remove.cmd'].includes(path);
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const fail=(status,error)=>Response.json({error},{status,headers});
export const publicUpdateVersionPath='/api/products/orna/update/version';
async function publishedRelease(env){
 const store=env.DOWNLOADS,id=env.ORNA_CRX_EXTENSION_ID;
 if(!downloadSigningReady(env)||typeof id!=='string'||!/^[a-p]{32}$/.test(id))throw Error('crx_unavailable');
 const object=await store.get('orna/crx/update.xml');
 if(!object||!Number.isSafeInteger(object.size)||object.size<=0||object.size>4096)throw Error('crx_unavailable');
 const release=parseCrxUpdate(await object.text(),id);
 if(!release)throw Error('crx_unavailable');
 return release;
}
export async function publicUpdateVersion(request,env){
 if(request.method!=='GET')return fail(405,'method_not_allowed');
 const from=new URL(request.url).searchParams.get('from');
 if(!validVersion(from))return fail(400,'invalid_version');
 try{
  const release=await publishedRelease(env),key=release.url.slice('https://assets.swordlab.dev/'.length);
  if(!validDownloadObject(await env.DOWNLOADS.head(key),key))return fail(503,'crx_unavailable');
  const notes=await publishedNotes(env.DOWNLOADS,release.version,from);
  return Response.json({id:release.id,version:release.version,notes},{headers});
 }catch{return fail(503,'crx_unavailable');}
}
export async function crxInstallRelease(request,env,{initialDownload=false}={}){
 const path=new URL(request.url).pathname,packageDownload=isInitialPackagePath(path);
 if(request.method!=='GET'&&!(packageDownload&&request.method==='HEAD'))return fail(405,'method_not_allowed');
 if(!isCrxInstallPath(path)||packageDownload&&!initialDownload)return fail(404,'not_found');
 const chrome=isChromeInstallPath(path),browser=chrome?'chrome':'edge';
 const windowsBase=prefix+(chrome?'/chrome':'')+'/windows';
 const windows=[windowsBase,windowsBase+'/authorize.cmd',windowsBase+'/remove.cmd'].includes(path);

 try{
  const store=env.DOWNLOADS,release=await publishedRelease(env);
  const keys=[release.url.slice('https://assets.swordlab.dev/'.length)];
  if(!windows&&!packageDownload)keys.push('orna/crx/profiles/Orna-'+browser+'.mobileconfig');
  const objects=await Promise.all(keys.map(key=>store.head(key)));
  if(objects.some((o,i)=>!validDownloadObject(o,keys[i])))return fail(503,'crx_unavailable');
  if(packageDownload)return new Response(null,{status:307,headers:{...headers,Location:await signDownload(env,keys[0],request.method)}});
  const metadataRelease=initialDownload?{...release,install_url:chrome?chromePackagePath:initialPackagePath}:release;
  if(windows){
   const metadata={...metadataRelease,account:env.ORNA_DOWNLOADS_R2_ACCOUNT_ID,...(chrome?{browser:'chrome'}:{})};
   if(path===windowsBase)return Response.json(metadata,{headers});
   const remove=path.endsWith('/remove.cmd');
   const filename=remove?'Orna-remove-authorization.cmd':'Orna-authorize.cmd';
   const body=windowsAuthorizationFile(metadata,remove?'remove':'apply');
   return new Response(body,{headers:{...headers,'Content-Type':'application/octet-stream','Content-Disposition':'attachment; filename="'+filename+'"'}});
  }
  if(path===prefix||path===prefix+'/chrome')return Response.json(metadataRelease,{headers});
  return Response.json({url:await signDownload(env,'orna/crx/profiles/Orna-'+browser+'.mobileconfig')},{headers});
 }catch{return fail(503,'crx_unavailable');}
}
