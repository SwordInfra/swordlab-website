const feeds=new Set(['orna/macos/update.json','orna/extension/update.json','orna/windows/update.json']);
const extension=/^orna\/extension\/releases\/[a-f0-9]{64}\/Orna-Extension-[0-9]+(?:\.[0-9]+){2}\.zip$/;
const release=/^orna\/macos\/releases\/[a-f0-9]{64}\/Orna-Installer-[0-9]+(?:\.[0-9]+){0,3}\.dmg$/;
const windows=/^orna\/windows\/releases\/[a-f0-9]{64}\/Orna-Installer-[0-9]+(?:\.[0-9]+){2}\.exe$/;
export default {async fetch(request,env){
  const key=new URL(request.url).pathname.slice(1);
  if(key==='swordlab-email.png')return env.ASSETS.fetch(request);
  const manifest=feeds.has(key),zip=extension.test(key),exe=windows.test(key);
  if(!manifest&&!zip&&!exe&&!release.test(key))return new Response(null,{status:404});
  if(!['GET','HEAD'].includes(request.method))return new Response(null,{status:405,headers:{Allow:'GET, HEAD'}});
  try{
    const head=request.method==='HEAD';
    const object=await (head?env.DOWNLOADS.head(key):env.DOWNLOADS.get(key));
    if(!object)return new Response(null,{status:404,headers:{'Cache-Control':'no-store'}});
    return new Response(head?null:object.body,{headers:{'Content-Type':manifest?'application/json':zip?'application/zip':exe?'application/octet-stream':'application/x-apple-diskimage','Content-Length':String(object.size),'Cache-Control':manifest?'no-store':'public, max-age=31536000, immutable','X-Content-Type-Options':'nosniff'}});
  }catch{return new Response(null,{status:503,headers:{'Cache-Control':'no-store'}});}
}};
