import {parseCrxUpdate} from '../../../public/assets/orna-crx-install.js';
import brandAssets from '../../brand-assets.mjs';
const prefix='/api/products/orna/install/crx';
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const fail=(status,error)=>Response.json({error},{status,headers});
export async function crxInstallRelease(request,env){
 if(request.method!=='GET')return fail(405,'method_not_allowed');
 if(env.ORNA_CRX_INSTALL_ENABLED!=='true')return fail(404,'crx_not_available');
 const path=new URL(request.url).pathname;
 const browser=path===prefix+'/profile/edge'?'edge':path===prefix+'/profile/chrome'?'chrome':null;
 if(path!==prefix&&!browser)return fail(404,'not_found');
 try{
  const store=env.DOWNLOADS,id=env.ORNA_CRX_EXTENSION_ID;
  if(typeof id!=='string'||!/^[a-p]{32}$/.test(id))return fail(503,'crx_unavailable');
  const object=await store.get('orna/crx/update.xml');
  if(!object||!Number.isSafeInteger(object.size)||object.size<=0||object.size>4096)return fail(503,'crx_unavailable');
  const xml=await object.text(),release=parseCrxUpdate(xml,id);
  if(!release)return fail(503,'crx_unavailable');
  const keys=[release.url.slice('https://assets.swordlab.dev/'.length),...['edge','chrome'].map(b=>'orna/crx/profiles/Orna-'+b+'.mobileconfig')];
  const objects=await Promise.all(keys.map(key=>store.head(key)));
  if(objects.some((o,i)=>!o||!Number.isSafeInteger(o.size)||o.size<=0||o.size>(i===0?64*1024*1024:65536)))return fail(503,'crx_unavailable');
  if(path===prefix)return Response.json(release,{headers});
  return brandAssets.fetch(new Request('https://assets.swordlab.dev/orna/crx/profiles/Orna-'+browser+'.mobileconfig'),env);
 }catch{return fail(503,'crx_unavailable');}
}
