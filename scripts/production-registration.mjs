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

export async function checkRegistrationDeployment(inviteCode,transport=fetch){
 insist(typeof inviteCode==='string'&&/^[A-Z2-9]{24}$/.test(inviteCode),'invalid test invite secret');
 const get=path=>jsonRequest(transport,ORIGIN+path);
 const {status,data}=await get('/api/account/config');
 insist(status===200&&data?.accountAvailable===true&&data.registrationAvailable===true&&data.inviteRequired===true&&
  typeof data.turnstileSiteKey==='string'&&data.turnstileSiteKey.length>0&&!testSiteKey.test(data.turnstileSiteKey),
  'unexpected production registration configuration');
 const session=await get('/api/auth/get-session');
 insist(session.status===200&&session.data===null,'unexpected anonymous session');
 const entitlements=await get('/api/products/orna/billing/v1/entitlements');
 insist(entitlements.status===401&&entitlements.data?.error==='sign_in_required','anonymous entitlements not denied');

 // A real production test invitation must not exempt a caller from Turnstile.
 // Deliberately submit only a dummy challenge; .invalid never belongs to a
 // real recipient. A successful signup is a failure, never a passed test.
 const rejected=await jsonRequest(transport,ORIGIN+'/api/auth/sign-up/email',{
  method:'POST',
  headers:{origin:ORIGIN,'content-type':'application/json'},
  body:JSON.stringify({name:'CI security probe',email:'orna-ci-'+randomUUID()+'@example.invalid',
    password:randomUUID(),inviteCode,turnstileToken:DUMMY})
 });
 insist(rejected.status===400&&rejected.data?.error==='verification_failed','production dummy challenge was not rejected as expected');
 return {registration_available:true,invite_only:true,anonymous_session:true,anonymous_entitlements_denied:true,dummy_challenge_denied:true};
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
  console.log(JSON.stringify(await checkRegistrationDeployment(process.env.SWORDLAB_TEST_INVITE_CODE)));
  console.log(JSON.stringify(await checkTurnstileProvider()));
  console.log('PASS: deployed registration security and Siteverify provider contract (not a successful production registration)');
 }catch(error){
  // Never dump a response, request, token, email, or stack trace.
  console.error('FAIL: '+error.message);process.exitCode=1;
 }
}
