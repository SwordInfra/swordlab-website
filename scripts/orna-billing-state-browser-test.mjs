import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {liveBillingPage} from '../src/products/orna/live-billing-ui.mjs';
import {resolveEntitlements,TRIAL_DURATION_MS} from '../src/products/orna/billing.mjs';

const path='/console/orna/subscription/',root='/api/products/orna/billing/v1/';
const day=86400000,now=Date.now(),end=now+day;
const subscription=(plan,status='active',extra={})=>({plan,status,period_start_at:now-day,period_end_at:end,cancel_at_period_end:0,updated_at:now,...extra});
const trial={started_at:now-day,ends_at:now-day+TRIAL_DURATION_MS};
const expired={started_at:now-TRIAL_DURATION_MS,ends_at:now};
const grant={plan:'plus',started_at:now-day,ends_at:end};

// Use the actual entitlement resolver, not a second browser-side pricing model.
// The real Worker authentication, quota accounting and billing mutations are
// covered by D1 integration suites; this fixture never calls Paddle.
export async function testBillingStateMatrix(browser,url){
 const page=await browser.newPage({locale:'en-US',viewport:{width:1440,height:900}});
 const html=await readFile(new URL('../public'+path+'index.html',import.meta.url),'utf8');
 const cases=[
  {id:'free',plan:'free'},
  {id:'trial',plan:'pro',status:'Trial active',trial},
  {id:'expired-trial',plan:'free',trial:expired},
  {id:'complimentary',plan:'plus',status:'Complimentary access',grant},
  {id:'complimentary-canceled',plan:'pro',status:'Complimentary access',grant:{...grant,plan:'pro',ends_at:end+365*day},sub:subscription('plus','canceled')},
  {id:'trial-canceled',plan:'pro',status:'Trial active',trial,sub:subscription('plus','canceled')},
  {id:'complimentary-with-paid',plan:'pro',status:'Complimentary access',grant:{...grant,plan:'pro',ends_at:end+365*day},sub:subscription('plus'),accessNote:true},
  {id:'plus',plan:'plus',status:'Active',sub:subscription('plus')},
  {id:'pro',plan:'pro',status:'Active',sub:subscription('pro')},
  {id:'scheduled-downgrade',plan:'pro',status:'Change scheduled',sub:subscription('plus','active',{pending_downgrade_at:end}),scheduled:'Switches to Plus when the paid period ends.'},
  {id:'canceling',plan:'plus',status:'Change scheduled',sub:subscription('plus','active',{cancel_at_period_end:1}),scheduled:'Switches to Free when the paid period ends.'},
  {id:'canceled',plan:'free',sub:subscription('plus','canceled')},
  {id:'past-due',plan:'free',status:'Payment overdue',sub:subscription('plus','past_due'),accessNote:true},
 ];
 let current=cases[0],statusAvailable=true,signedIn=true;
 const errors=[],unexpected=[];
 try{
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('https://cdn.paddle.com/**',route=>{unexpected.push('Paddle SDK');return route.abort();});
  await page.route(url+path+'**',route=>route.fulfill({contentType:'text/html',body:liveBillingPage(path,html,{checkout:false})}));
  await page.route('**/api/**',route=>{
   const req=route.request(),p=new URL(req.url()).pathname;
   if(req.method()!=='GET'){unexpected.push(req.method()+' '+p);return route.fulfill({status:405,json:{}});}
   if(p==='/api/auth/get-session')return route.fulfill({json:signedIn?{user:{id:'fixture',emailVerified:true}}:null});
   if(p==='/api/products/orna/retain/v1/initialize')return route.fulfill({json:{initialize:null}});
   if(p===root+'trial')return route.fulfill(statusAvailable?{json:{...resolveEntitlements(current.sub??null,current.trial??null,now,current.grant??null),eligible:false}}:{status:503,json:{error:'trial_unavailable'}});
   unexpected.push(p);return route.fulfill({status:404,json:{}});
  });
  const translated=(source,...args)=>page.evaluate(([s,a])=>SwordLabI18n.t(s,...a),[source,args]);
  const expectText=async(id,expected)=>assert.equal(await page.locator('#billing-'+id).textContent(),expected,current.id+' '+id);
  for(const scenario of cases){
   current=scenario;
   await page.goto(url+path);await page.locator('#billing-details').waitFor();
   // Cover all languages and both themes without duplicating payment actions.
   // Theme follows the emulated system; language uses the public preference API.
   for(const locale of ['en','zh-CN','zh-TW','ja']){
    await page.evaluate(value=>SwordLabI18n.setPreference(value),locale);
    assert.equal(await page.locator('html').getAttribute('lang'),locale);
    await expectText('plan',await translated('Orna {0}',{free:'Free',plus:'Plus',pro:'Pro'}[scenario.plan]));
    assert.equal(await page.locator('#billing-status').isVisible(),!!scenario.status);
    if(scenario.status)await expectText('status',await translated(scenario.status));
    assert.equal(await page.locator('#billing-plan-kind').count(),0);
    assert.ok(await page.locator('#billing-price').textContent());
    assert.equal(await page.locator('#billing-identity').getAttribute('data-plan'),scenario.plan);
    assert.equal(await page.locator('#billing-access-note').isVisible(),!!scenario.accessNote);
    assert.equal(await page.locator('#billing-scheduled-note').isVisible(),!!scenario.scheduled);
    if(scenario.scheduled)await expectText('scheduled-note',await translated(scenario.scheduled));
    if(scenario.id==='complimentary-canceled'||scenario.id==='trial-canceled'){
      const card=page.locator('[aria-labelledby=billing-current-title]');
      assert.equal(await card.getByText(await translated('Subscription ended.'),{exact:true}).count(),0);
      assert.equal(await card.getByText(await translated('Subscription ended'),{exact:true}).count(),0);
      assert.equal(await card.getByText(await translated(scenario.status),{exact:true}).count(),1);
      await expectText('period-label',await translated(scenario.id==='complimentary-canceled'?'Access ends':'Trial ends'));
      assert.ok(await page.locator('#billing-period').textContent());
    }
    // Automatic trial has no manual activation control. Cloud usage and
    // online-device capacity are tested on their dedicated pages instead.
    assert.equal(await page.locator('#billing-trial').count(),0);
    assert.equal(await page.locator('#billing-trial-note').isVisible(),['trial','trial-canceled'].includes(scenario.id));
    assert.equal(await page.locator('#billing-trial-badge').count(),0);
    for(const id of ['change','keep','resume-subscription','manage','pending','sync'])assert.equal(await page.locator('#billing-'+id).isVisible(),false,id);
    assert.equal(await page.locator('#billing-usage').count(),0);
    for(const [theme,width] of [['light',1440],['dark',375]]){
     await page.emulateMedia({colorScheme:theme});await page.setViewportSize({width,height:900});
     await page.waitForFunction(value=>document.documentElement.dataset.theme===value,theme);
     assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),scenario.id+' '+locale+' '+theme);
     if(locale==='zh-CN'&&['free','trial','plus','complimentary','canceled'].includes(scenario.id)){
      await page.screenshot({path:'artifacts/orna-billing-'+scenario.id+'-'+theme+'.png',fullPage:true,animations:'disabled'});
     }
    }
   }
  }
  current=cases[4];statusAvailable=false;await page.goto(url+path);
  await page.locator('#billing-retry').waitFor();
  assert.equal(await page.locator('#billing-details').isVisible(),false);
  statusAvailable=true;await page.locator('#billing-retry').click();
  await page.locator('#billing-details').waitFor();
  assert.equal(await page.locator('#billing-retry').isVisible(),false);
  // Authentication UI has its own browser suite; capture only the canonical
  // redirect destination here, without starting unrelated signup requests.
  await page.route(url+'/account/**',route=>route.fulfill({contentType:'text/html',body:'<!doctype html><title>Sign-in destination</title>'}));
  signedIn=false;await page.goto(url+path,{waitUntil:'commit'});
  // The session check can replace the location while the old document is
  // still loading. Match the committed destination rather than waiting for
  // the canceled navigation's load event (as in testLiveBilling).
  const loginURL=()=>page.url()===url+'/account/?product=orna&billing=subscription';
  for(let attempt=0;attempt<100&&!loginURL();attempt++)await new Promise(resolve=>setTimeout(resolve,100));
  assert.ok(loginURL(),'signed-out subscription redirect: '+page.url());
  assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
  console.log('PASS canonical subscription state matrix: 13 entitlement states, four locales, light/dark, automatic trial and status retry');
 }finally{await page.close();}
}
