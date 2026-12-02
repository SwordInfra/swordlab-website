import {signDownload,validDownloadObject} from './products/orna/download-signing.mjs';
const feeds=new Set(['orna/macos/update.json','orna/extension/update.json','orna/windows/update.json']);
const extension=/^orna\/extension\/releases\/[a-f0-9]{64}\/Orna-Extension-[0-9]+(?:\.[0-9]+){2}\.zip$/;
const release=/^orna\/macos\/releases\/[a-f0-9]{64}\/Orna-Installer-[0-9]+(?:\.[0-9]+){0,3}\.dmg$/;
const windows=/^orna\/windows\/releases\/[a-f0-9]{64}\/Orna-Installer-[0-9]+(?:\.[0-9]+){2}\.exe$/;
const crx=/^orna\/crx\/releases\/[a-f0-9]{64}\/Orna-[0-9]+(?:\.[0-9]+){2}\.crx$/;
const profiles=new Set(['orna/crx/profiles/Orna-edge.mobileconfig','orna/crx/profiles/Orna-chrome.mobileconfig']);
export default {async fetch(request,env){
  const key=new URL(request.url).pathname.slice(1);
  if(key==='swordlab-email.png'){
    if(!['GET','HEAD'].includes(request.method))return new Response(null,{status:405,headers:{Allow:'GET, HEAD'}});
    // The public alias is stable; the actual PNG lives in the unified static tree.
    return env.ASSETS.fetch(new Request(new URL('/assets/swordlab-email.png',request.url),{method:request.method}));
  }
  const manifest=feeds.has(key),zip=extension.test(key),exe=windows.test(key),crxPackage=crx.test(key),crxFeed=key==='orna/crx/update.xml',profile=profiles.has(key);
  if(!manifest&&!zip&&!exe&&!crxPackage&&!crxFeed&&!profile&&!release.test(key))return new Response(null,{status:404});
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
    return new Response(head?null:object.body,{headers:{'Content-Type':crxFeed?'text/xml':crxPackage?'application/x-chrome-extension':profile?'application/x-apple-aspen-config':manifest?'application/json':zip?'application/zip':exe?'application/octet-stream':'application/x-apple-diskimage','Content-Length':String(object.size),'Cache-Control':manifest||crxFeed||profile?'no-store':'public, max-age=31536000, immutable','X-Content-Type-Options':'nosniff',...(profile?{'Content-Disposition':'attachment; filename='+key.split('/').at(-1)}:{})}});
  }catch{return new Response(null,{status:503,headers:{'Cache-Control':'no-store'}});}
}};
