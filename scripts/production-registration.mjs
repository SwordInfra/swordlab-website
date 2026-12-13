// API-only acceptance. Never send a real verification token, create a paid
// account, or change the deployed Turnstile configuration.
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
const ORIGIN='https://swordlab.dev';
const SITEVERIFY='https://challenges.cloudflare.com/turnstile/v0/siteverify';
const DUMMY='XXXX.DUMMY.TOKEN.XXXX';
const testSiteKey=/^[123]x0{20}[A-Z]{2}$/;
const insist=(condition,message)=>{if(!condition)throw Error(message);};
async function jsonRequest(transport,url,options={}){
 try{
  const response=await transport(url,{...options,redirect:'error',signal:AbortSignal.timeout(15000)});
  return {status:response.status,data:await response.json()};
 }catch{throw Error('API request failed or returned invalid JSON');}
}

export async function checkRegistrationDeployment(transport=fetch,{expect='waitlist'}={}){
 insist(['legacy','waitlist','open'].includes(expect),'invalid expected admission mode');
 const get=path=>jsonRequest(transport,ORIGIN+path);
 const {status,data}=await get('/api/account/config');
 insist(status===200&&data?.accountAvailable===true&&data.registrationAvailable===true&&data.inviteRequired===(expect==='legacy')&&
  typeof data.turnstileSiteKey==='string'&&data.turnstileSiteKey.length>0&&!testSiteKey.test(data.turnstileSiteKey),
  'unexpected production registration configuration');
 const admission=await get('/api/products/orna/admission/v1/config');
 insist(expect==='legacy'?admission.status===404:admission.status===200&&admission.data?.mode===expect,'unexpected product admission mode');
 const install=await get('/api/products/orna/install/crx');
 if(expect!=='legacy')insist(install.status===401&&install.data?.error==='sign_in_required','anonymous initial installation not denied');
 const version=await get('/api/products/orna/update/version');
 insist(version.status===200&&/^[a-p]{32}$/.test(version.data?.id)&&/^\d+\.\d+\.\d+$/.test(version.data?.version)&&Object.keys(version.data).length===2,'public version discovery unavailable');
 const session=await get('/api/auth/get-session');
 insist(session.status===200&&session.data===null,'unexpected anonymous session');
 const entitlements=await get('/api/products/orna/billing/v1/entitlements');
 insist(entitlements.status===401&&entitlements.data?.error==='sign_in_required','anonymous entitlements not denied');
 // Negative probe only: no reusable code, no actual recipient or valid challenge.
 const rejected=await jsonRequest(transport,ORIGIN+'/api/auth/sign-up/email',{
  method:'POST',headers:{origin:ORIGIN,'content-type':'application/json'},
  body:JSON.stringify({name:'CI security probe',email:'orna-ci-'+randomUUID()+'@example.invalid',password:randomUUID(),turnstileToken:DUMMY})
 });
 insist(rejected.status===400&&rejected.data?.error==='verification_failed','production dummy challenge was not rejected as expected');
 if(expect!=='legacy'){
  const retired=await jsonRequest(transport,ORIGIN+'/api/account/waitlist',{method:'POST',headers:{origin:ORIGIN,'content-type':'application/json'},body:'{}'});
  insist(retired.status===404,'legacy account waitlist remains available');
 }
 return {registration_available:true,admission:expect,invite_only:expect==='legacy',anonymous_session:true,anonymous_entitlements_denied:true,dummy_challenge_denied:true,public_update_version:version.data.version,...(expect==='legacy'?{}:{anonymous_install_denied:true,legacy_waitlist_retired:true})};
}

export async function checkTurnstileProvider(transport=fetch){
 // Official, intentionally public Cloudflare testing credentials. They are
 // sent only to Siteverify, never configured on a deployed Worker.
 // https://developers.cloudflare.com/turnstile/troubleshooting/testing/
 const verify=async prefix=>{
  const form=new FormData();
  form.set('secret',prefix+'x0000000000000000000000000000000AA');
  form.set('response',DUMMY);
  return jsonRequest(transport,SITEVERIFY,{method:'POST',body:form});
 };
 const success=await verify('1');
 insist(success.status===200&&success.data?.success===true&&success.data.hostname==='example.com','unexpected Siteverify success contract');
 const failure=await verify('2');
 insist(failure.status===200&&failure.data?.success===false&&failure.data['error-codes']?.includes('invalid-input-response'),'unexpected Siteverify denial contract');
 const replay=await verify('3');
 insist(replay.status===200&&replay.data?.success===false&&replay.data['error-codes']?.includes('timeout-or-duplicate'),'unexpected Siteverify replay contract');
 return {siteverify_accepts_test_token:true,siteverify_rejects_invalid:true,siteverify_rejects_replay:true};
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
 try{
  console.log(JSON.stringify(await checkRegistrationDeployment(fetch,{expect:process.argv[2]||'waitlist'})));
  console.log(JSON.stringify(await checkTurnstileProvider()));
  console.log('PASS: deployed registration security and Siteverify provider contract (not a successful production registration)');
 }catch(error){
  // Never dump a response, request, token, email, or stack trace.
  console.error('FAIL: '+error.message);process.exitCode=1;
 }
}
