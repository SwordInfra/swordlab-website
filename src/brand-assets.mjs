import {ornaProductAccessAllowed} from './products/orna/membership.mjs';
import {signDownload,validDownloadObject,validDirectDownload} from './products/orna/download-signing.mjs';
const fixture=/^orna\/crx-ci\/[a-f0-9]{32}\/update\.xml$/;
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
export async function fixturePage(request,env,nonce,{packageDownload=false}={}){
 if(!/^[a-f0-9]{32}$/.test(nonce))return new Response(null,{status:404,headers});
 if(!['GET','HEAD'].includes(request.method))return new Response(null,{status:405,headers:{...headers,Allow:'GET, HEAD'}});
 const prefix='orna/crx-ci/'+nonce+'/';
 try{
 const object=await env.DOWNLOADS.get(prefix+'install.json');
 if(!object)return new Response(null,{status:404,headers});
 if(!Number.isSafeInteger(object.size)||object.size<1||object.size>512)throw Error('Invalid fixture metadata');
 const {initial,browser}=JSON.parse(await object.text());
 if(typeof initial!=='string'||!/^[0-9]{1,5}(?:\.[0-9]{1,5}){2}$/.test(initial)||!['edge','chrome'].includes(browser))throw Error('Invalid fixture metadata');
 if(packageDownload){
  const key=prefix+'Orna-'+initial+'.crx';
  const artifact=await env.DOWNLOADS.head(key);
  if(!artifact)return new Response(null,{status:404,headers});
  if(!validDownloadObject(artifact,key))throw Error('Invalid fixture download metadata');
  return new Response(null,{status:307,headers:{...headers,Location:await signDownload(env,key,request.method)}});
 }
 const html='<!doctype html><meta charset="utf-8"><title>Orna CI fixture</title><a id="install" referrerpolicy="no-referrer-when-downgrade" href="/products/orna/download/ci/'+nonce+'/package.crx">Install test extension</a>';
 return new Response(request.method==='HEAD'?null:html,{headers:{...headers,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'",'Referrer-Policy':'no-referrer-when-downgrade','X-Robots-Tag':'noindex, nofollow'}});
 }catch{return new Response(null,{status:503,headers});}
}
export default {async fetch(request,env){
  const key=new URL(request.url).pathname.slice(1);
  if(key==='swordlab-email.png'){
    if(!['GET','HEAD'].includes(request.method))return new Response(null,{status:405,headers:{Allow:'GET, HEAD'}});
    // The public alias is stable; the actual PNG lives in the unified static tree.
    return env.ASSETS.fetch(new Request(new URL('/assets/swordlab-email.png',request.url),{method:request.method}));
  }
  const download=validDirectDownload(key),crxFeed=key==='orna/crx/update.xml'||fixture.test(key);
  if(!download&&!crxFeed)return new Response(null,{status:404});
  if(!['GET','HEAD'].includes(request.method))return new Response(null,{status:405,headers:{Allow:'GET, HEAD'}});
  try{
    if(download){
      // Production profile issuance is first-party and membership-gated
      // after cutover. Native CRX update payloads and isolated CI fixtures
      // remain available to the browser without web login cookies.
      if(key==='orna/crx/profiles/Orna-edge.mobileconfig'&&!await ornaProductAccessAllowed(env,null))return new Response(null,{status:403,headers});
      const object=await env.DOWNLOADS.head(key);
      if(!object)return new Response(null,{status:404,headers:{'Cache-Control':'no-store'}});
      if(!validDownloadObject(object,key))throw Error('Invalid download metadata');
      const location=await signDownload(env,key,request.method);
      return new Response(null,{status:307,headers:{Location:location,'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
    }
    const head=request.method==='HEAD';
    const object=await (head?env.DOWNLOADS.head(key):env.DOWNLOADS.get(key));
    if(!object)return new Response(null,{status:404,headers:{'Cache-Control':'no-store'}});
    return new Response(head?null:object.body,{headers:{'Content-Type':'text/xml','Content-Length':String(object.size),'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
  }catch{return new Response(null,{status:503,headers:{'Cache-Control':'no-store'}});}
}};
