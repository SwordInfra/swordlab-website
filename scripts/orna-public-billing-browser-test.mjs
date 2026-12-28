import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import worker from '../src/index.mjs';
export async function testPublicBilling(browser,url){
  const page=await browser.newPage({locale:'en-US',viewport:{width:1440,height:900}});
  const unexpected=[];
  try{
    await page.route('**/api/**',route=>{
      const path=new URL(route.request().url()).pathname;
      if(path==='/api/auth/get-session')return route.fulfill({json:null});
      unexpected.push(path);return route.fulfill({status:404,json:{}});
    });
    // Verify the active destination is the only filled navigation item in both themes.
    for(const theme of ['dark','light']){
      await page.emulateMedia({colorScheme:theme});
      for(const [path,active] of [['/',null],['/products/orna/','menu-toggle'],['/products/orna/documentation/','nav-docs'],['/products/orna/pricing/','nav-pricing'],['/products/orna/download/','nav-download']]){
        await page.goto(url+path);
        assert.equal(await page.locator('html').getAttribute('data-theme'),theme);
        const entries=await page.locator('.site-header :is(.menu-toggle,.nav-docs,.nav-pricing,.nav-download,.nav-console)').evaluateAll(nodes=>nodes.map(el=>({name:el.className,current:el.getAttribute('aria-current'),background:getComputedStyle(el).backgroundColor})));
        for(const entry of entries){
          assert.equal(entry.current,entry.name===active?'page':null,path+' '+entry.name);
          assert.equal(entry.background==='rgba(0, 0, 0, 0)',entry.name!==active,path+' '+entry.name+' '+theme);
        }
      }
    }
    await page.goto(url+'/products/orna/pricing/');
    for(const [locale,copy] of Object.entries({en:'Read local PDFs across devices','zh-CN':'本地 PDF 跨设备阅读','zh-TW':'本機 PDF 跨裝置閱讀',ja:'ローカル PDF を複数のデバイスで読める'})){
      await page.evaluate(lang=>SwordLabI18n.setPreference(lang),locale);
      const feature=page.locator('.billing-plan').nth(2).locator('li').last();
      assert.equal(await feature.innerText(),copy);
      for(const width of [1440,375,320]){
        await page.setViewportSize({width,height:900});
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),locale+' pricing overflow '+width);
        assert.ok(await feature.isVisible());
      }
    }
    await page.evaluate(()=>SwordLabI18n.setPreference('en'));
    await page.setViewportSize({width:1440,height:900});
    assert.deepEqual(await page.locator('.billing-price strong').allTextContents(),['$0','$5','$10']);
    assert.equal(await page.locator('.billing-cta:disabled').count(),2);
    assert.equal(await page.getByRole('link',{name:'Get started',exact:true}).getAttribute('href'),'/products/orna/download/');
    const language=page.locator('.site-language select');
    for(const width of [1440,768,375,320]){
      await page.setViewportSize({width,height:900});
      for(const locale of ['en','zh-CN','zh-TW','ja']){
        await language.selectOption(locale);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'Pricing overflow: '+width+' / '+locale);
        assert.equal(await page.locator('.billing-cta:disabled').count(),2);
        assert.equal(await page.locator('.billing-plan').count(),3);
        assert.equal(await page.locator('.billing-intro p,.billing-privacy,.billing-preview-note').count(),0);
      }
    }
    await language.selectOption('en');
    for(const [path,title] of [['/terms/','Terms and Conditions'],['/privacy/en/','Privacy Policy'],['/refund-policy/','Refund Policy']]){
      await page.goto(url+path);
      assert.ok(await page.getByRole('heading',{level:1,name:title,exact:true}).isVisible());
      assert.doesNotMatch(await page.locator('main').textContent(),/coming soon|when subscriptions launch|not currently available/i);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    }
    assert.deepEqual(unexpected.filter(path=>path.includes('/billing')),[],'Public static marketing pages do not request account billing data');
  }finally{await page.close();}
  await testRetainVerification(browser,url);
  await testCommercialAccessWithoutCheckout(browser,url);
  await testAuthenticatedRetain(browser,url);
}


export async function testRetainVerification(browser,url){
 const page=await browser.newPage({locale:'en-US'});
 const marketing='/products/orna/';
 let loads=0;const apiCalls=[],errors=[];
 const html=await readFile(new URL('../public'+marketing+'index.html',import.meta.url),'utf8');
 const env={PADDLE_LIVE_CLIENT_TOKEN:'live_fixture',ASSETS:{fetch:async()=>new Response(html,{headers:{'Content-Type':'text/html'}})}};
 try{
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/**',route=>{apiCalls.push(route.request().url());return route.fulfill({status:404,json:{}});});
  await page.route('https://cdn.paddle.com/paddle/v2/paddle.js',route=>{
   loads++;return route.fulfill({contentType:'application/javascript',body:`window.sdkLocation=location.href;window.Paddle={Initialize(options){window.retainInit=options;window.retainCount=(window.retainCount||0)+1;},Checkout:{open(){throw Error('must never open checkout');}}};`});
  });
  await page.route(url+marketing+'**',async route=>{
   const u=new URL(route.request().url());if(u.pathname!==marketing)return route.continue();
   const response=await worker.fetch(new Request('https://swordlab.dev'+u.pathname+u.search),env,{});
   return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});
  });
  for(const path of ['/products/orna/pricing/','/products/orna/pricing/?_ptxn=txn_foreign',marketing+'?_ptxn=txn_foreign',marketing+'?utm_source=chatgpt.com&_ptxn=txn_foreign',marketing+'?%5Fptxn=txn_foreign',marketing+'?_PTXN=txn_foreign',marketing+'?_ptxn=']){
   await page.goto(url+path);
   assert.equal(await page.evaluate(()=>!!window.retainInit),false,path);
  }
  assert.equal(loads,0);
  await page.goto(url+marketing+'#_ptxn=txn_foreign');
  assert.equal(await page.evaluate(()=>window.retainInit?.token),'live_fixture');
  assert.equal(loads,1,'The standard snippet initializes on the marketing document');
  await page.goto(url+'/products/orna/pricing/');
  await page.goto(url+marketing);
  await page.waitForFunction(()=>window.retainInit?.token==='live_fixture');
  assert.equal(loads,2);
  assert.equal(await page.evaluate(()=>window.retainCount),1);
  assert.deepEqual(await page.evaluate(()=>window.retainInit),{token:'live_fixture'});
  assert.equal(await page.evaluate(()=>window.sdkLocation),url+marketing);
  assert.equal(page.url(),url+marketing);
  await page.goto(url+marketing+'?utm_source=chatgpt.com');
  await page.waitForFunction(()=>window.retainInit?.token==='live_fixture');
  assert.equal(loads,3);
  assert.equal(await page.evaluate(()=>window.retainCount),1);
  assert.equal(page.url(),url+marketing+'?utm_source=chatgpt.com');
  for(const search of ['?cache_bust=1','?retain_check=anything','?anything=1']){
   await page.goto(url+marketing+search);
   await page.waitForFunction(()=>window.retainInit?.token==='live_fixture');
   assert.equal(await page.evaluate(()=>window.retainCount),1);
   assert.equal(page.url(),url+marketing+search);
  }
  await page.goto(url+'/products/orna/pricing/');
  assert.equal(await page.locator('.billing-cta:disabled').count(),2);
  assert.equal(await page.evaluate(()=>!!window.retainInit),false);
  assert.equal(loads,6);
  // Test the actual Worker-rendered published Pricing page, not just the
  // static HTML with checkout unavailable. Normal links remain ordinary account navigation.
  const pricing='/products/orna/pricing/';
  const pricingHtml=await readFile(new URL('../public'+pricing+'index.html',import.meta.url),'utf8');
  const publishedEnv={...env,ORNA_CHECKOUT_ENABLED:'true',
   BETTER_AUTH_SECRET:'fixture-only-test-secret-at-least-32-bytes',AUTH_DB:{},
   PADDLE_LIVE_API_KEY:'pdl_live_apikey_fixture',PADDLE_LIVE_PLUS_PRICE_ID:'pri_live_plus',PADDLE_LIVE_PRO_PRICE_ID:'pri_live_pro',
   PADDLE_LIVE_WEBHOOK_SECRET:'fixture-live-signing-secret',
   ASSETS:{fetch:async()=>new Response(pricingHtml,{headers:{'Content-Type':'text/html'}})}};
  await page.route(url+pricing+'**',async route=>{
   const u=new URL(route.request().url());
   const response=await worker.fetch(new Request('https://swordlab.dev'+u.pathname+u.search),publishedEnv,{});
   return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});
  });
  for(const query of ['', '?utm_medium=email']){
   await page.goto(url+pricing+query);
   await page.waitForFunction(()=>window.retainInit?.token==='live_fixture');
   assert.deepEqual(await page.evaluate(()=>window.retainInit),{token:'live_fixture'});
   assert.equal(await page.evaluate(()=>window.retainCount),1);
   assert.equal(await page.getByRole('link',{name:'Get Plus',exact:true}).getAttribute('href'),'/console/orna/subscription/?plan=plus');
  }
  assert.equal(loads,8);
  for(const query of ['?_ptxn=txn_foreign','?%5Fptxn=txn_foreign','?_PTXN=txn_foreign']){
   await page.goto(url+pricing+query);
   assert.equal(await page.evaluate(()=>!!window.Paddle),false);
   assert.ok(await page.getByRole('link',{name:'Get Plus',exact:true}).isVisible());
  }
  assert.equal(loads,8);
  assert.deepEqual(apiCalls.filter(u=>u.includes('/billing/')),[]);
  assert.deepEqual(errors,[]);
 }finally{await page.close();}
}

export async function testCommercialAccessWithoutCheckout(browser,url){
 const page=await browser.newPage({locale:'en-US'}),path='/console/orna/subscription/';
 const html=await readFile(new URL('../public'+path+'index.html',import.meta.url),'utf8');
 const env={ORNA_CHECKOUT_ENABLED:'false',BETTER_AUTH_SECRET:'fixture-only-test-secret-at-least-32-bytes',AUTH_DB:{},ASSETS:{fetch:async()=>new Response(html,{headers:{'Content-Type':'text/html'}})}};
 const errors=[],payments=[];
 try{
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('https://cdn.paddle.com/**',route=>{payments.push('sdk');return route.abort();});
  await page.route('**/api/**',route=>{
   const path=new URL(route.request().url()).pathname;
   if(path==='/api/auth/get-session')return route.fulfill({json:{user:{id:'test',name:'Reader',emailVerified:true}}});
   if(path.endsWith('/billing/v1/trial'))return route.fulfill({json:{effective_plan:'pro',source:'admin_grant',admin_grant:{ends_at:Date.now()+86400000},eligible:true,subscription:null,entitlements:{limits:{storage_bytes:100000000000,synced_records:null,devices:10}}}});
   if(path.endsWith('/billing/v1/usage'))return route.fulfill({json:{storage_bytes:1000000000,synced_records:4,devices:1}});
   if(path.includes('/billing/'))payments.push(path);
   return route.fulfill({status:404,json:{}});
  });
  await page.route(url+path+'**',async route=>{
   const u=new URL(route.request().url());const response=await worker.fetch(new Request('https://swordlab.dev'+u.pathname+u.search),env,{});
   return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});
  });
  await page.goto(url+path+'?plan=pro&_ptxn=txn_foreign');
  await page.locator('#billing-details').waitFor({state:'visible'});
  assert.equal(await page.locator('#billing-plan').textContent(),'Orna Pro');
  assert.equal(await page.locator('#billing-status').textContent(),'Complimentary access');
  assert.equal(await page.locator('#billing-usage').count(),0);
  for(const id of ['change','keep','resume-subscription','trial','pending','manage','sync'])assert.equal(await page.locator('#billing-'+id).isVisible(),false,id);
  assert.deepEqual(payments,[]);assert.deepEqual(errors,[]);
 }finally{await page.close();}
}

// Retain's authenticated-page contract is independent of the paid checkout
// gate, including for existing paid users while new sales are suspended.
export async function testAuthenticatedRetain(browser,url){
 const page=await browser.newPage({locale:'en-US'});
 const root='/console/orna/',routes=[root,root+'subscription/',root+'devices/','/console/'];
 const retain='/api/products/orna/retain/v1/initialize',open='/api/products/orna/console/v1/open/';
 const identityRead=r=>{const path=new URL(r.url()).pathname;return path===retain||path.startsWith(open);};
 const identity={token:'live_fixture',pwCustomer:{id:'ctm_owner'}};
 let owner=true,linked=true,malformed=false,providerLoads=0,retainReads=0,failSdk=false;
 const errors=[],payments=[];
 const env={ORNA_CHECKOUT_ENABLED:'false',BETTER_AUTH_SECRET:'fixture-only-test-secret-at-least-32-bytes',AUTH_DB:{},ASSETS:{fetch:async request=>{
  const path=new URL(request.url).pathname;
  return new Response(await readFile(new URL('../public'+path+'index.html',import.meta.url),'utf8'),{headers:{'Content-Type':'text/html'}});
 }}};
 try{
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('https://cdn.paddle.com/paddle/v2/paddle.js',route=>{
   providerLoads++;
   if(failSdk)return route.abort();
   return route.fulfill({contentType:'application/javascript',body:`window.Paddle={Initialize(o){window.retainOptions=o;window.retainInitializations=(window.retainInitializations||0)+1;},Checkout:{open(){throw Error('must never open checkout');}}};`});
  });
  await page.route('**/api/**',route=>{
   const path=new URL(route.request().url()).pathname;
   if(path===retain||path.startsWith(open)){
    retainReads++;assert.equal(route.request().method(),'GET');
    assert.equal(new URL(route.request().url()).search,'');
    if(!owner)return route.fulfill({status:401,json:{error:'sign_in_required'}});
    const options={initialize:malformed?{token:'test_fixture',pwCustomer:{id:'ctm_owner'}}:linked?identity:null};
    if(path===retain)return route.fulfill({json:options});
    const reads={'retain/v1/initialize':options};
    if(path===open+'devices')reads.devices={plan:'pro',online:0,limit:10,devices:[]};
    if(path===open+'subscription')reads['billing/v1/trial']={effective_plan:'pro',source:'admin_grant',admin_grant:{ends_at:Date.now()+86400000},trial:{status:'not_started'},entitlements:{limits:{}}};
    if(path===open+'cloud'){
      reads.settings={sync_mode:'off',sync_local_pdfs:false,store_online_pdfs:false,capabilities:{cloud_sync:true},providers:[{mode:'off',available:true}]};
      reads['billing/v1/cloud-usage']={effective_plan:'pro',storage_bytes:0,synced_records:0,limits:{storage_bytes:100e9,synced_records:null},capabilities:{cloud_sync:true},retention:{state:'eligible'}};
    }
    return route.fulfill({json:{user:{id:'test',name:'Reader',emailVerified:true},reads}});
   }
   if(path==='/api/auth/get-session')return route.fulfill({json:owner?{user:{id:'test',name:'Reader',emailVerified:true}}:null});
   if(path==='/api/products/orna/settings')return route.fulfill(owner?{json:{sync_mode:'off',sync_local_pdfs:false,store_online_pdfs:false,online_pdf_preference:'source',updated_at:100,capabilities:{cloud_sync:true,local_pdf_storage:true},providers:[{mode:'off',available:true},{mode:'orna_cloud',available:true}]}}:{status:401,json:{}});
   if(path==='/api/products/orna/devices')return route.fulfill(owner?{json:{plan:'pro',online:0,limit:10,devices:[]}}:{status:401,json:{}});
   if(path.endsWith('/billing/v1/trial'))return route.fulfill({json:{effective_plan:'pro',source:'admin_grant',admin_grant:{ends_at:Date.now()+86400000},eligible:false,subscription:null,entitlements:{limits:{storage_bytes:100000000000,synced_records:null,devices:10}}}});
   if(path.endsWith('/billing/v1/cloud-usage'))return route.fulfill({json:{effective_plan:'pro',storage_bytes:0,synced_records:0,limits:{storage_bytes:100e9,synced_records:null},capabilities:{cloud_sync:true,local_pdf_storage:true},retention:{state:'eligible'}}});
   if(path.includes('/billing/')||route.request().method()!=='GET')payments.push(path);
   return route.fulfill({status:404,json:{}});
  });
  for(const path of routes)await page.route(url+path+'**',async route=>{
   const u=new URL(route.request().url());
   if(u.pathname!==path)return route.fallback();
   const response=await worker.fetch(new Request('https://swordlab.dev'+u.pathname+u.search),env,{});
   return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});
  });
  const panels=['#sync-panel','#billing-details','#device-content','#console-products'];
  for(const [i,path] of routes.entries()){
   await page.goto(url+path);
   await page.locator(panels[i]).waitFor({state:'visible'});
   await page.waitForFunction(()=>window.retainOptions?.pwCustomer?.id==='ctm_owner');
   const options=await page.evaluate(()=>({token:window.retainOptions.token,pwCustomer:window.retainOptions.pwCustomer,initializations:window.retainInitializations}));
   assert.deepEqual(options,{...identity,initializations:1},path);
   assert.equal(providerLoads,i+1);
   assert.equal(retainReads,i+1);
  }
  // No identity or malformed data must never trigger a provider SDK load.
  linked=false;
  for(const [i,path] of routes.entries()){
   const read=page.waitForResponse(identityRead);
   await page.goto(url+path);
   await read;
   await page.locator(panels[i]).waitFor({state:'visible'});
   assert.equal(await page.evaluate(()=>!!window.Paddle),false,path);
  }
  assert.equal(providerLoads,routes.length);
  linked=true;malformed=true;
  const bad=page.waitForResponse(identityRead);
  await page.goto(url+root);await bad;
  await page.locator('#sync-panel').waitFor({state:'visible'});
  assert.equal(await page.evaluate(()=>!!window.Paddle),false);
  malformed=false;
  // Do not interpret an untrusted transaction URL as a checkout.
  for(const [i,path] of routes.entries()){
   await page.goto(url+path+'?_ptxn=txn_foreign');
   await page.locator(panels[i]).waitFor({state:'visible'});
   assert.equal(await page.evaluate(()=>!!window.Paddle),false,path);
  }
  assert.equal(providerLoads,routes.length);
  // An unavailable CDN must not block account or settings UI.
  failSdk=true;
  const failed=page.waitForRequest(r=>r.url()==='https://cdn.paddle.com/paddle/v2/paddle.js');
  await page.goto(url+root);await failed;
  await page.locator('#sync-panel').waitFor({state:'visible'});
  assert.equal(await page.evaluate(()=>!!window.Paddle),false);
  failSdk=false;owner=false;
  await page.goto(url+root);
  await page.waitForURL('**/account/?product=orna');
  assert.equal(providerLoads,routes.length+1);
  assert.deepEqual(payments,[]);
  assert.deepEqual(errors,[]);
 }finally{await page.close();}
}
