import {AwsClient} from 'aws4fetch';

// PDF bytes only. Ownership, catalog CAS, consent, entitlements and quota
// remain in the service layer. R2 keys must never be used for external files.
const pdfMetadata=()=>({httpMetadata:{contentType:'application/pdf',cacheControl:'private, no-store'}});
export function createR2PdfProvider(env){
  const bucket=env.ORNA_STORAGE;
  const signingReady=/^[a-f0-9]{32}$/.test(env.ORNA_R2_ACCOUNT_ID||'')&&!!env.ORNA_R2_ACCESS_KEY_ID&&!!env.ORNA_R2_SECRET_ACCESS_KEY;
  const sign=async(key,method,expires,params={},headers)=>{
    if(!signingReady)throw Error('direct_upload_unconfigured');
    const path=key.split('/').map(encodeURIComponent).join('/');
    const url=new URL('https://'+env.ORNA_R2_ACCOUNT_ID+'.r2.cloudflarestorage.com/orna-storage/'+path);
    for(const [name,value] of Object.entries(params))url.searchParams.set(name,value);
    url.searchParams.set('X-Amz-Expires',String(expires));
    const aws=new AwsClient({accessKeyId:env.ORNA_R2_ACCESS_KEY_ID,secretAccessKey:env.ORNA_R2_SECRET_ACCESS_KEY,region:'auto',service:'s3'});
    return (await aws.sign(url,{method,...(headers?{headers}:{}),aws:{signQuery:true,...(headers?{allHeaders:true}:{})}})).url;
  };
  return {
    id:'orna_cloud',signingReady,
    stat:key=>bucket.head(key),
    read:(key,options)=>bucket.get(key,options),
    write:(key,bytes)=>bucket.put(key,bytes,pdfMetadata()),
    remove:key=>bucket.delete(key),
    startMultipart:key=>bucket.createMultipartUpload(key,pdfMetadata()),
    resumeMultipart:(key,id)=>bucket.resumeMultipartUpload(key,id),
    signRead:key=>sign(key,'GET',7200),
    signPart:(key,id,part,size)=>sign(key,'PUT',600,{uploadId:id,partNumber:String(part)},{'Content-Length':String(size)})
  };
}
