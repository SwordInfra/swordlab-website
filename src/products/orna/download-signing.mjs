import {AwsClient} from 'aws4fetch';

const artifact=/^orna\/crx\/releases\/[a-f0-9]{64}\/Orna-[0-9]+(?:\.[0-9]+){2}\.crx$/;
const profile=/^orna\/crx\/profiles\/Orna-edge\.mobileconfig$/;
const chromeProfile='orna/crx/profiles/Orna-chrome.mobileconfig';
const fixtureArtifact=/^orna\/crx-ci\/[a-f0-9]{32}\/Orna-[0-9]+(?:\.[0-9]+){2}\.crx$/;
const fixtureProfile=/^orna\/crx-ci\/[a-f0-9]{32}\/Orna-(?:edge|chrome)\.mobileconfig$/;
export const validDirectDownload=key=>typeof key==='string'&&(artifact.test(key)||profile.test(key)||fixtureArtifact.test(key)||fixtureProfile.test(key));
// Chrome profile is issued only through authenticated same-origin installation routes.
const validDownloadKey=key=>key===chromeProfile||validDirectDownload(key);
export const downloadSigningReady=env=>/^[a-f0-9]{32}$/.test(env.ORNA_DOWNLOADS_R2_ACCOUNT_ID||'')&&!!env.ORNA_DOWNLOADS_R2_ACCESS_KEY_ID&&!!env.ORNA_DOWNLOADS_R2_SECRET_ACCESS_KEY;
export async function signDownload(env,key,method='GET'){
 if(!downloadSigningReady(env)||!validDownloadKey(key)||!['GET','HEAD'].includes(method))throw Error('Download authorization unavailable');
 const url=new URL('https://'+env.ORNA_DOWNLOADS_R2_ACCOUNT_ID+'.r2.cloudflarestorage.com/swordlab-downloads/'+key);
 url.searchParams.set('X-Amz-Expires','600');
 const client=new AwsClient({accessKeyId:env.ORNA_DOWNLOADS_R2_ACCESS_KEY_ID,secretAccessKey:env.ORNA_DOWNLOADS_R2_SECRET_ACCESS_KEY,service:'s3',region:'auto'});
 return (await client.sign(url,{method,aws:{signQuery:true}})).url;
}

export function validDownloadObject(object,key){
 const isProfile=key===chromeProfile||profile.test(key)||fixtureProfile.test(key),mime=isProfile?'application/x-apple-aspen-config':'application/x-chrome-extension';
 return validDownloadKey(key)&&!!object&&Number.isSafeInteger(object.size)&&object.size>0&&object.size<=(isProfile?65536:64*1024*1024)&&object.httpMetadata?.contentType===mime&&object.httpMetadata?.cacheControl==='no-store'&&object.httpMetadata?.contentDisposition==='attachment; filename='+key.split('/').at(-1);
}
