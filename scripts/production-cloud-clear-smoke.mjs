import {pathToFileURL} from 'node:url';

const origin='https://swordlab.dev';
const path='/api/products/orna/data/v1/clear';
const check=(condition,label)=>{if(!condition)throw Error(label);};
export async function checkCloudClearDeployment(fetcher=fetch){
  const get=(url,options={})=>fetcher(origin+url,{redirect:'manual',cache:'no-store',signal:AbortSignal.timeout(15000),...options});
  const page=await get('/console/orna/data/');
  check(page.status===200,'Data Management unavailable');
  const html=await page.text();
  check(html.includes('id="clear-card"')&&html.includes('/assets/orna-data-clear.mjs'),'Cloud clear UI not deployed');
  const denied=await get(path);
  check(denied.status===401,'Clear route unavailable or unauthenticated status not denied');
  check((await denied.json()).error==='sign_in_required','Unexpected unauthenticated status response');
  check(denied.headers.get('cache-control')?.includes('no-store'),'Clear status must not be cached');
  for(const endpoint of [path,path+'/batch']){
    const crossOrigin=await get(endpoint,{method:'POST',headers:{origin:'https://example.invalid','content-type':'application/json'},body:'{}'});
    check(crossOrigin.status===403&&(await crossOrigin.json()).error==='invalid_origin','Clear origin guard unavailable');
  }
  return {console_ui:true,unauthenticated_denied:true,origin_guard:true,destructive_requests:0};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  try{console.log(JSON.stringify(await checkCloudClearDeployment()));}
  catch(error){console.error('FAIL: '+error.message);process.exitCode=1;}
}
