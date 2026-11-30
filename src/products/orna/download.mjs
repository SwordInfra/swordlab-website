const objectKey='orna/macos/latest.dmg';
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const unavailable=(status)=>new Response(null,{status,headers});
export async function downloadMacOS(request,bucket){
  if(!['GET','HEAD'].includes(request.method))return new Response(null,{status:405,headers:{...headers,Allow:'GET, HEAD'}});
  if(!bucket)return unavailable(503);
  try{
    const object=await (request.method==='HEAD'?bucket.head(objectKey):bucket.get(objectKey));
    if(!object)return unavailable(404);
    const disposition=object.httpMetadata?.contentDisposition;
    if(!/^attachment; filename=Orna-Installer-[0-9]+(?:\.[0-9]+){0,3}\.dmg$/.test(disposition||'') || !Number.isSafeInteger(object.size)||object.size<=0){
      await object.body?.cancel();
      return unavailable(503);
    }
    return new Response(request.method==='HEAD'?null:object.body,{headers:{
      ...headers,'Content-Type':'application/x-apple-diskimage','Content-Disposition':disposition,'Content-Length':String(object.size)
    }});
  }catch{return unavailable(503);}
}
