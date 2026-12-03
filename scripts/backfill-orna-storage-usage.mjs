// Release-only operation. Never imported by the Worker.
// Run after migrations 0010–0011 and the new Worker deployment.
import {AwsClient} from 'aws4fetch';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';

export async function backfillStorageUsage({query,head,apply=false}){
  let cursor='',checked=0,missing=0;
  for(;;){
    const rows=await query('SELECT object_key FROM orna_pdf_storage WHERE size_bytes IS NULL AND object_key>? ORDER BY object_key LIMIT 100',[cursor]);
    if(!rows.length)break;
    for(const {object_key:key} of rows){
      cursor=key;checked++;
      const size=await head(key);
      if(!Number.isSafeInteger(size)||size<0){missing++;continue;}
      if(apply)await query('UPDATE orna_pdf_storage SET size_bytes=? WHERE object_key=? AND size_bytes IS NULL',[String(size),key]);
    }
  }
  // Only this release script performs aggregate verification. A single
  // consistent statement checks for unknown sizes and counter discrepancies.
  const [verification]=await query(`SELECT
    (SELECT COUNT(*) FROM orna_pdf_storage WHERE size_bytes IS NULL) AS unknown,
    (SELECT COUNT(*) FROM user u LEFT JOIN
      (SELECT user_id,SUM(bytes) AS bytes FROM (SELECT user_id,size_bytes AS bytes FROM orna_pdf_storage UNION ALL SELECT user_id,cover_size AS bytes FROM orna_pdf_metadata) GROUP BY user_id) p
      ON p.user_id=u.id WHERE u.orna_storage_bytes<>COALESCE(p.bytes,0)) AS mismatched`,[]);
  return {checked,missing,unknown:Number(verification.unknown),mismatched:Number(verification.mismatched)};
}

async function main(){
  const args=process.argv.slice(2);
  if(args.some(a=>a!=='--apply')||args.length>1)throw Error('Usage: node scripts/backfill-orna-storage-usage.mjs [--apply]');
  const apply=args.includes('--apply');
  const account=process.env.ORNA_R2_ACCOUNT_ID||process.env.CLOUDFLARE_ACCOUNT_ID;
  const token=process.env.CLOUDFLARE_API_TOKEN;
  const accessKeyId=process.env.ORNA_R2_ACCESS_KEY_ID,secretAccessKey=process.env.ORNA_R2_SECRET_ACCESS_KEY;
  if(!/^[a-f0-9]{32}$/.test(account||'')||!token||!accessKeyId||!secretAccessKey)throw Error('Set CLOUDFLARE_API_TOKEN, ORNA_R2_ACCOUNT_ID, ORNA_R2_ACCESS_KEY_ID and ORNA_R2_SECRET_ACCESS_KEY');
  const config=JSON.parse(await readFile(new URL('../wrangler.jsonc',import.meta.url),'utf8'));
  const database=config.d1_databases.find(db=>db.binding==='AUTH_DB').database_id;
  const bucket=config.r2_buckets.find(r2=>r2.binding==='ORNA_STORAGE').bucket_name;
  const d1='https://api.cloudflare.com/client/v4/accounts/'+account+'/d1/database/'+database+'/query';
  const query=async(sql,params)=>{
    const response=await fetch(d1,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify({sql,params}),signal:AbortSignal.timeout(30000)});
    if(!response.ok)throw Error('D1 query failed: HTTP '+response.status);
    const result=await response.json();
    if(!result.success||!result.result?.[0]?.success)throw Error('D1 query rejected');
    return result.result[0].results;
  };
  const aws=new AwsClient({accessKeyId,secretAccessKey,region:'auto',service:'s3'});
  const head=async key=>{
    const path=key.split('/').map(encodeURIComponent).join('/');
    const response=await aws.fetch('https://'+account+'.r2.cloudflarestorage.com/'+bucket+'/'+path,{method:'HEAD',signal:AbortSignal.timeout(30000)});
    if(response.status===404)return null;
    if(!response.ok)throw Error('R2 HEAD failed: HTTP '+response.status);
    const length=response.headers.get('content-length');
    return length===null?null:Number(length);
  };
  const result=await backfillStorageUsage({query,head,apply});
  console.log(JSON.stringify({mode:apply?'apply':'dry-run',...result}));
  if(result.missing||result.mismatched||(apply&&result.unknown))process.exitCode=1;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)main().catch(error=>{console.error(error.message);process.exitCode=1;});
