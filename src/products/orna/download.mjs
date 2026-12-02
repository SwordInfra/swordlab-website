const platforms={macos:{key:'orna/macos/latest.dmg',type:'application/x-apple-diskimage',label:'macOS',ext:'dmg',name:/^attachment; filename=Orna-Installer-(?:macOS-)?([0-9]+(?:\.[0-9]+){0,3})\.dmg$/},windows:{key:'orna/windows/latest.exe',type:'application/octet-stream',label:'Windows',ext:'exe',name:/^attachment; filename=Orna-Installer-(?:Windows-)?([0-9]+(?:\.[0-9]+){2})\.exe$/}};
const macSetup={key:'orna/macos/setup/latest.dmg',type:'application/x-apple-diskimage',label:'macOS',ext:'dmg',prefix:'Orna-Setup',name:/^attachment; filename=Orna-Setup-macOS-([0-9]+(?:\.[0-9]+){2})\.dmg$/};
const headers={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'};
const unavailable=(status)=>new Response(null,{status,headers});
export const downloadMacOS=(request,bucket)=>downloadInstaller(request,bucket,platforms.macos);
export const downloadMacSetup=(request,bucket)=>downloadInstaller(request,bucket,macSetup);
export const downloadWindows=(request,bucket)=>downloadInstaller(request,bucket,platforms.windows);
async function downloadInstaller(request,bucket,platform){
  if(!['GET','HEAD'].includes(request.method))return new Response(null,{status:405,headers:{...headers,Allow:'GET, HEAD'}});
  if(!bucket)return unavailable(503);
  try{
    const object=await (request.method==='HEAD'?bucket.head(platform.key):bucket.get(platform.key));
    if(!object)return unavailable(404);
    const version=platform.name.exec(object.httpMetadata?.contentDisposition||'')?.[1];
    if(!version||version.split('.').some(n=>Number(n)>65535) || !Number.isSafeInteger(object.size)||object.size<=0){
      await object.body?.cancel();
      return unavailable(503);
    }
    return new Response(request.method==='HEAD'?null:object.body,{headers:{
      ...headers,'Content-Type':platform.type,'Content-Disposition':'attachment; filename='+(platform.prefix||'Orna-Installer')+'-'+platform.label+'-'+version+'.'+platform.ext,'Content-Length':String(object.size)
    }});
  }catch{return unavailable(503);}
}

// The extension feed pointer is updated only after the immutable ZIP upload.
export async function extensionVersion(request,bucket){
  if(request.method!=='GET')return new Response(null,{status:405,headers:{...headers,Allow:'GET'}});
  if(!bucket)return unavailable(503);
  try{
    const object=await bucket.head('orna/extension/update.json');
    if(!object)return unavailable(404);
    const version=/^attachment; filename=Orna-Extension-((?:0|[1-9][0-9]{0,4})(?:\.(?:0|[1-9][0-9]{0,4})){2})\.json$/.exec(object.httpMetadata?.contentDisposition||'')?.[1];
    if(!version||version.split('.').some(n=>Number(n)>65535)||!Number.isSafeInteger(object.size)||object.size<=0||object.size>16384)return unavailable(503);
    return Response.json({version},{headers});
  }catch{return unavailable(503);}
}
