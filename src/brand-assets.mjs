import {signDownload,validDownloadObject} from './products/orna/download-signing.mjs';
const crx=/^orna\/crx\/releases\/[a-f0-9]{64}\/Orna-[0-9]+(?:\.[0-9]+){2}\.crx$/;
const profiles=new Set(['orna/crx/profiles/Orna-edge.mobileconfig','orna/crx/profiles/Orna-chrome.mobileconfig']);
export default {async fetch(request,env){
  const key=new URL(request.url).pathname.slice(1);
  if(key==='swordlab-email.png'){
    if(!['GET','HEAD'].includes(request.method))return new Response(null,{status:405,headers:{Allow:'GET, HEAD'}});
    // The public alias is stable; the actual PNG lives in the unified static tree.
    return env.ASSETS.fetch(new Request(new URL('/assets/swordlab-email.png',request.url),{method:request.method}));
  }
  const crxPackage=crx.test(key),crxFeed=key==='orna/crx/update.xml',profile=profiles.has(key);
  if(!crxPackage&&!crxFeed&&!profile)return new Response(null,{status:404});
  if(!['GET','HEAD'].includes(request.method))return new Response(null,{status:405,headers:{Allow:'GET, HEAD'}});
  try{
    if(crxPackage||profile){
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
