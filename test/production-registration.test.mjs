import test from 'node:test';
import assert from 'node:assert/strict';
import {checkRegistrationDeployment, checkTurnstileProvider} from '../scripts/production-registration.mjs';

const code='A'.repeat(24);
const origin='https://swordlab.dev';
const config={accountAvailable:true,registrationAvailable:true,inviteRequired:true,turnstileSiteKey:'0xproduction'};
const fixture=async (input,init={})=>{
 const url=new URL(input);
 assert.equal(url.origin,origin);
 assert.equal(init.redirect,'error');
 if(url.pathname==='/api/account/config')return Response.json(config);
 if(url.pathname==='/api/auth/get-session')return Response.json(null);
 if(url.pathname==='/api/products/orna/billing/v1/entitlements')return Response.json({error:'sign_in_required'},{status:401});
 if(url.pathname==='/api/auth/sign-up/email'){
   assert.equal(init.method,'POST');
   const body=JSON.parse(init.body);
   assert.equal(body.inviteCode,code);
   assert.equal(body.turnstileToken,'XXXX.DUMMY.TOKEN.XXXX');
   assert.match(body.email,/@example\.invalid$/);
   return Response.json({error:'verification_failed'},{status:400});
 }
 throw Error('unexpected path');
};

test('production acceptance is API-only and rejects dummy challenge even with a reusable invite',async()=>{
 assert.deepEqual(await checkRegistrationDeployment(code,fixture),{
  registration_available:true,invite_only:true,anonymous_session:true,anonymous_entitlements_denied:true,dummy_challenge_denied:true
 });
});
test('production checks fail closed and do not claim successful registration',async()=>{
 for(const invalid of ['', 'not-an-invite'])await assert.rejects(checkRegistrationDeployment(invalid,fixture),/invite secret/);
 for(const cfg of [{...config,inviteRequired:false},{...config,turnstileSiteKey:'1x00000000000000000000AA'}])
  await assert.rejects(checkRegistrationDeployment(code,async()=>Response.json(cfg)),/production registration configuration/);
 await assert.rejects(checkRegistrationDeployment(code,async(input,init)=>String(input).endsWith('/sign-up/email')?Response.json({status:'check_email'}):fixture(input,init)),/dummy challenge/);
 await assert.rejects(checkRegistrationDeployment(code,async(input,init)=>String(input).endsWith('/sign-up/email')?Response.json({error:'verification_unavailable'},{status:503}):fixture(input,init)),/dummy challenge/);
});
test('official Siteverify test credentials exercise success, denial and replay without touching production configuration',async()=>{
 let calls=0;
 const replies=[{success:true,hostname:'example.com'},{success:false,'error-codes':['invalid-input-response']},{success:false,'error-codes':['timeout-or-duplicate']}];
 assert.deepEqual(await checkTurnstileProvider(async(url,init)=>{
  assert.equal(url,'https://challenges.cloudflare.com/turnstile/v0/siteverify');
  assert.equal(init.method,'POST');
  assert.equal(init.redirect,'error');
  assert.equal(init.body.get('response'),'XXXX.DUMMY.TOKEN.XXXX');
  assert.match(init.body.get('secret'),new RegExp('^'+(calls+1)+'x0+AA$'));
  return Response.json(replies[calls++]);
 }),{siteverify_accepts_test_token:true,siteverify_rejects_invalid:true,siteverify_rejects_replay:true});
 assert.equal(calls,3);
 await assert.rejects(checkTurnstileProvider(async()=>Response.json({success:true,hostname:'wrong.example'})),/Siteverify success/);
});
