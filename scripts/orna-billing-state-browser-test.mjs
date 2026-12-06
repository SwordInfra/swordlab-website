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
  {id:'free',plan:'free',price:'Free forever',eligible:true},
  {id:'trial',plan:'pro',price:'7-day Pro trial',trial},
  {id:'expired-trial',plan:'free',price:'Free forever',trial:expired},
  {id:'complimentary',plan:'plus',price:'Complimentary access',grant},
  {id:'plus-over-quota',plan:'plus',sub:subscription('plus'),usage:{storage_bytes:23e9,synced_records:1200,devices:5}},
  {id:'pro',plan:'pro',sub:subscription('pro')},
  {id:'scheduled-downgrade',plan:'pro',sub:subscription('plus','active',{pending_downgrade_at:end}),period:'Renews as Plus on {0}'},
  {id:'canceling',plan:'plus',sub:subscription('plus','active',{cancel_at_period_end:1}),period:'Cancels on {0}'},
  {id:'canceled',plan:'free',price:'Free forever',sub:subscription('plus','canceled'),period:'Subscription ended.'},
  {id:'past-due',plan:'free',price:'Free forever',sub:subscription('plus','past_due'),period:'Payment overdue. Update your payment method.'},
 ];
 let current=cases[0],usageAvailable=true,signedIn=true;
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
   if(p===root+'trial')return route.fulfill({json:{...resolveEntitlements(current.sub??null,current.trial??null,now,current.grant??null),eligible:current.eligible===true}});
   if(p===root+'usage')return route.fulfill(usageAvailable?{json:current.usage??{storage_bytes:0,synced_records:0,devices:1}}:{status:503,json:{error:'billing_usage_unavailable'}});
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
    if(scenario.price)await expectText('price',await translated(scenario.price));
    if(scenario.period){
     const actual=await page.locator('#billing-period').textContent();
     if(scenario.period.includes('{0}')){
      const marker='__DATE__',template=await translated(scenario.period,marker);
      const [prefix,suffix]=template.split(marker);assert.ok(actual.startsWith(prefix)&&actual.endsWith(suffix),actual);
     }else assert.equal(actual,await translated(scenario.period));
    }
    assert.equal(await page.locator('#billing-trial').isVisible(),scenario.eligible===true);
    for(const id of ['plus','pro','manage','pending'])assert.equal(await page.locator('#billing-'+id).isVisible(),false,id);
    assert.equal(await page.locator('#billing-usage').isVisible(),true);
    if(scenario.id==='plus-over-quota'){
     for(const [id,max] of [['storage',20e9],['records',1000],['devices',3]]){
      const bar=await page.locator('#billing-'+id).evaluate(el=>({max:el.max,value:el.value}));
      assert.deepEqual(bar,{max,value:max},id);
     }
     assert.match(await page.locator('#billing-records-value').textContent(),/1,200|1200/);
    }
    if(scenario.plan==='pro')assert.equal(await page.locator('#billing-records-value').textContent(),await translated('{0} / Unlimited','0'));
    for(const [theme,width] of [['light',1440],['dark',375]]){
     await page.emulateMedia({colorScheme:theme});await page.setViewportSize({width,height:900});
     await page.waitForFunction(value=>document.documentElement.dataset.theme===value,theme);
     assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),scenario.id+' '+locale+' '+theme);
     if(locale==='zh-CN'&&['free','trial','plus-over-quota','complimentary','canceled'].includes(scenario.id)){
      await page.screenshot({path:'artifacts/orna-billing-'+scenario.id+'-'+theme+'.png',fullPage:true,animations:'disabled'});
     }
    }
   }
  }
  current=cases[4];usageAvailable=false;await page.goto(url+path);
  await page.locator('#billing-usage-unavailable').waitFor();
  assert.equal(await page.locator('#billing-details').isVisible(),true);
  assert.equal(await page.locator('#billing-usage').isVisible(),false);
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
  console.log('PASS canonical subscription state matrix: 10 entitlement states, four locales, light/dark, quota and unavailable usage');
 }finally{await page.close();}
}
