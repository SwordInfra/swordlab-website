import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {deviceManagementAsset} from '../src/products/orna/device-ui.mjs';
import {liveBillingPage} from '../src/products/orna/live-billing-ui.mjs';
export async function testOrnaAdmission(browser,url){
 for(const [locale,title,join,activate] of [
 ['en-US','Early Access to Orna','Join the waitlist','Activate Orna'],
 ['zh-CN','抢先体验 Orna','加入候补名单','开通 Orna'],
 ['zh-TW','搶先體驗 Orna','加入候補名單','開通 Orna'],
 ['ja-JP','Orna の先行アクセス','順番待ちに登録','Orna を有効化']]){
  for(const width of [375,1280]){
   const page=await browser.newPage({locale,viewport:{width,height:900},colorScheme:width===375?'dark':'light'});
   try{
    const token='a'.repeat(43),email='reader@example.test',calls=[],errors=[];
    let user=null,state='not_applied',mode='waitlist',valid=true;
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/api/account/config',r=>r.fulfill({json:{accountAvailable:true,registrationAvailable:true,turnstileSiteKey:'test'}}));
    await page.route('**/api/products/orna/billing/v1/entitlements',r=>r.fulfill({json:{trial:{status:'active'}}}));
    await page.route('**/api/auth/get-session',r=>r.fulfill({json:user?{user}:null}));
    await page.route('https://challenges.cloudflare.com/**',r=>r.fulfill({contentType:'application/javascript',body:'window.turnstile={render:(_,o)=>{o.callback("challenge");return 1},reset(){},remove(){}};'}));
    await page.route('**/api/products/orna/admission/v1/**',r=>{
     const op=new URL(r.request().url()).pathname.split('/').at(-1),input=r.request().method()==='POST'?r.request().postDataJSON():null;
     calls.push({op,input});
     if(op==='config')return r.fulfill({json:{mode}});
     if(op==='status')return r.fulfill({json:{mode,status:state,membership:state==='activated'?{activated_at:1,source:'activation'}:null}});
     if(op==='invitation')return r.fulfill(valid&&input.token===token?{json:{valid:true}}:{status:403,json:{error:'invitation_invalid'}});
     if(op==='waitlist'){state='pending';return r.fulfill({json:{ok:true}});}
     if(op==='activate'){if(state!=='approved')return r.fulfill({status:403,json:{error:'orna_activation_required'}});state='activated';return r.fulfill({json:{status:'activated'}});}
     return r.abort();
    });
    await page.goto(url+'/account/?mode=signup');
    await page.locator('#account-form').waitFor();
    assert.equal(await page.locator('#account-kicker').isVisible(),false);
    assert.equal(await page.locator('#invite-label').count(),0);
    assert.equal(await page.locator('#name-label').isVisible(),true);
    assert.equal(await page.locator('#password-label').isVisible(),true);
    await page.goto(url+'/products/orna/early-access/');
    await page.getByRole('heading',{name:title,exact:true}).waitFor();
    await page.locator('#admission-email').fill(email);
    await page.getByRole('button',{name:join,exact:true}).click();
    await page.locator('[data-state="submitted"]').waitFor();
    assert.deepEqual(calls.find(c=>c.op==='waitlist').input,{email,turnstileToken:'challenge'});
    user={id:'reader',name:'Reader',email,emailVerified:true};state='not_applied';
    await page.goto(url+'/console/');
    await page.locator('[data-admission-state="not_applied"]').waitFor();
    await page.locator('#orna-product-action').click();
    await page.getByRole('heading',{name:title,exact:true}).waitFor();
    assert.equal(await page.locator('#admission-email').isVisible(),false);
    await page.getByRole('button',{name:join,exact:true}).click();
    await page.locator('[data-state="submitted"]').waitFor();
    assert.deepEqual(calls.filter(c=>c.op==='waitlist').at(-1).input,{});
    await page.goto(url+'/console/');
    await page.locator('[data-admission-state="pending"]').waitFor();
    assert.equal(await page.locator('#orna-product-action').getAttribute('href'),null);
    state='approved';
    await page.goto(url+'/console/');
    await page.locator('[data-admission-state="approved"]').waitFor();
    assert.equal(await page.locator('#orna-product-action').getAttribute('href'),'/products/orna/activate/');
    await page.goto(url+'/products/orna/activate/#waitlist='+token);
    await page.getByRole('button',{name:activate,exact:true}).waitFor();
    assert.equal(new URL(page.url()).hash,'');
    assert.equal(calls.filter(c=>c.op==='activate').length,0);
    await page.screenshot({path:'artifacts/orna-activation-'+locale+'-'+width+'.png',fullPage:true});
    await page.getByRole('button',{name:activate,exact:true}).click();
    await page.locator('[data-state="activated"]').waitFor();
    assert.deepEqual(calls.filter(c=>c.op==='activate').at(-1).input,{token});
    await page.goto(url+'/console/');
    await page.locator('[data-admission-state="activated"]').waitFor();
    assert.equal(await page.locator('#orna-product-action').getAttribute('href'),'/console/orna/');
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    state='pending';
    await page.goto(url+'/products/orna/activate/#waitlist='+token);
    await page.locator('[data-state="wrong"]').waitFor();
    valid=false;
    await page.goto(url+'/products/orna/activate/#waitlist=invalid');
    await page.locator('[data-state="expired"]').waitFor();
    user=null;valid=true;state='approved';
    await page.goto(url+'/products/orna/activate/#waitlist='+token);
    await page.locator('[data-state="guest"]').waitFor();
    assert.equal(await page.locator('#admission-signup').getAttribute('href'),'/account/?mode=signup&product=orna&view=activation&invited=1');
    assert.ok(!page.url().includes(token));
    user={id:'reader',name:'Reader',email,emailVerified:true};
    await page.goto(url+'/account/?verified=1&product=orna&view=activation');
    await page.waitForURL('**/products/orna/activate/');
    await page.getByRole('button',{name:activate,exact:true}).waitFor();
    state='not_applied';await page.goto(url+'/account/?verified=1&product=orna&view=activation&invited=1');await page.locator('[data-state=wrong]').waitFor();
    state='expired';await page.goto(url+'/console/');await page.locator('[data-admission-state="expired"]').waitFor();
    state='revoked';await page.goto(url+'/console/');await page.locator('[data-admission-state="revoked"]').waitFor();
    mode='open';state='approved';await page.goto(url+'/console/');await page.locator('[data-admission-state="open"]').waitFor();
    await page.locator('#orna-product-action').click();await page.getByRole('button',{name:activate,exact:true}).waitFor();
    await page.route('**/api/products/orna/settings',r=>r.fulfill({status:403,json:{error:'orna_activation_required'}}));
    await page.goto(url+'/console/orna/');await page.waitForURL('**/products/orna/activate/');
    await page.route(url+'/console/orna/devices/',async route=>{
      const original=await readFile(new URL('../public/console/orna/devices/index.html',import.meta.url),'utf8');
      const response=await deviceManagementAsset(new Request('https://swordlab.dev/console/orna/devices/'),{AUTH_DB:{},BETTER_AUTH_SECRET:'s'.repeat(48),ASSETS:{fetch:async()=>new Response(original,{headers:{'Content-Type':'text/html'}})}});
      return route.fulfill({status:response.status,contentType:'text/html',body:await response.text()});
    });
    await page.route('**/api/products/orna/devices',r=>r.fulfill({status:403,json:{error:'orna_activation_required'}}));
    await page.goto(url+'/console/orna/devices/');await page.waitForURL('**/products/orna/activate/?continue=devices');
    await page.route(url+'/console/orna/subscription/**',async route=>{
      const original=await readFile(new URL('../public/console/orna/subscription/index.html',import.meta.url),'utf8');
      return route.fulfill({contentType:'text/html',body:liveBillingPage('/console/orna/subscription/',original,{checkout:true})});
    });
    await page.route('**/api/products/orna/billing/v1/trial',r=>r.fulfill({status:403,json:{error:'orna_activation_required'}}));
    await page.route('**/api/products/orna/billing/v1/checkout',r=>r.fulfill({status:403,json:{error:'orna_activation_required'}}));
    await page.goto(url+'/console/orna/subscription/?plan=plus');await page.waitForURL('**/products/orna/activate/?continue=subscription&plan=plus');
    // A Reader deep link can require both sign-in and product activation.
    user=null;state='approved';
    await page.route('**/api/auth/sign-in/email',r=>{
     user={id:'reader',name:'Reader',email,emailVerified:true};
     return r.fulfill({json:{user}});
    });
    await page.route('**/api/products/orna/settings',r=>{
     if(!user)return r.fulfill({status:401,json:{error:'sign_in_required'}});
     if(state!=='activated')return r.fulfill({status:403,json:{error:'orna_activation_required'}});
     return r.fulfill({json:{reader_enabled:true,reader_preference_updated_at:1}});
    });
    await page.goto(url+'/console/orna/reading/');
    await page.locator('#account-form').waitFor();
    assert.equal(page.url(),url+'/account/?product=orna&view=reading');
    await page.locator('#account-form [name=email]').fill(email);
    await page.locator('#account-form [name=password]').fill('fixture-only');
    await page.locator('#account-form button[type=submit]').click();
    await page.locator('#admission-activate').waitFor();
    assert.equal(page.url(),url+'/products/orna/activate/?continue=reading');
    await page.locator('#admission-activate').click();
    await page.locator('#admission-manage').click();
    await page.locator('#reader-enabled:checked').waitFor({state:'attached'});
    assert.equal(page.url(),url+'/console/orna/reading/');
    await page.goto(url+'/products/orna/activate/?continue=reading%2Fother');
    await page.locator('[data-state="activated"]').waitFor();
    assert.equal(await page.locator('#admission-manage').getAttribute('href'),'/console/orna/');
    assert.deepEqual(errors,[]);
   }finally{await page.close();}
  }
 }
}
