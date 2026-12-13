import test from 'node:test';
import assert from 'node:assert/strict';
import {checkRegistrationDeployment, checkTurnstileProvider} from '../scripts/production-registration.mjs';

const origin='https://swordlab.dev';
const fixture=mode=>async(input,init={})=>{
 const url=new URL(input);
 assert.equal(url.origin,origin);
 assert.equal(init.redirect,'error');
 const legacy=mode==='legacy';
 if(url.pathname==='/api/account/config')return Response.json({accountAvailable:true,registrationAvailable:true,inviteRequired:legacy,turnstileSiteKey:'0xproduction'});
 if(url.pathname==='/api/products/orna/admission/v1/config')return legacy?Response.json({error:'not_found'},{status:404}):Response.json({mode});
 if(url.pathname==='/api/products/orna/install/crx')return legacy?Response.json({version:'1.0.90'}):Response.json({error:'sign_in_required'},{status:401});
 if(url.pathname==='/api/products/orna/update/version')return Response.json({id:'a'.repeat(32),version:'1.0.90'});
 if(url.pathname==='/api/auth/get-session')return Response.json(null);
 if(url.pathname==='/api/products/orna/billing/v1/entitlements')return Response.json({error:'sign_in_required'},{status:401});
 if(url.pathname==='/api/account/waitlist')return Response.json({error:'not_found'},{status:404});
 if(url.pathname==='/api/auth/sign-up/email'){
   assert.equal(init.method,'POST');
   const body=JSON.parse(init.body);
   assert.equal(Object.hasOwn(body,'inviteCode'),false);
   assert.equal(body.turnstileToken,'XXXX.DUMMY.TOKEN.XXXX');
   assert.match(body.email,/@example\.invalid$/);
   return Response.json({error:'verification_failed'},{status:400});
 }
 throw Error('unexpected path');
};
test('production acceptance is secretless and checks staged and independent admission',async()=>{
 for(const mode of ['legacy','waitlist','open']){
  const result=await checkRegistrationDeployment(fixture(mode),{expect:mode});
  assert.equal(result.admission,mode);
  assert.equal(result.invite_only,mode==='legacy');
  assert.equal(result.dummy_challenge_denied,true);
  assert.equal(result.anonymous_install_denied,mode==='legacy'?undefined:true);
  assert.equal(result.public_update_version,'1.0.90');
 }
});
test('production checks fail closed and do not claim successful registration',async()=>{
 const good=fixture('waitlist');
 await assert.rejects(checkRegistrationDeployment(good,{expect:'bad'}),/expected admission mode/);
 await assert.rejects(checkRegistrationDeployment(fixture('legacy')),/registration configuration/);
 for(const [path,body,status,pattern] of [
  ['/api/auth/sign-up/email',{status:'check_email'},200,/dummy challenge/],
  ['/api/auth/sign-up/email',{error:'verification_unavailable'},503,/dummy challenge/],
  ['/api/products/orna/install/crx',{},200,/anonymous initial installation/],
  ['/api/products/orna/update/version',{id:'a'.repeat(32),version:'1.0.90',url:'https://example.test/'},200,/version discovery/],
  ['/api/account/waitlist',{},200,/legacy account waitlist/]
 ])await assert.rejects(checkRegistrationDeployment(async(input,init)=>new URL(input).pathname===path?Response.json(body,{status}):good(input,init)),pattern);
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
