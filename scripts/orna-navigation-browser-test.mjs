import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

export async function testConsoleNavigation(browser,url){
  const root='/console/orna/',page=await browser.newPage({locale:'zh-CN'});
  page.setDefaultTimeout(5000);
  let release,owner='a',trial=0,checkout=0,devices=0;
  const errors=[];
  let resume;
  const delayed=new Promise(resolve=>{resume=resolve;});
  const gate=new Promise(resolve=>{release=resolve;});
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname;
    const send=json=>route.fulfill({json});
    if(path==='/api/auth/get-session'){
      await gate;
      return send({user:{id:owner,emailVerified:true,name:owner}});
    }
    if(path.endsWith('/trial')){
      trial++;
      return send({effective_plan:'free',source:'free',entitlements:{limits:{}},trial:{status:'not_started'}});
    }
    if(path.endsWith('/checkout')){checkout++;return send({ready:true,checkout:null});}
    if(path.endsWith('/devices')){
      if(++devices===2)await delayed;
      return send({plan:'pro',online:devices,limit:10,devices:[]});
    }
    if(path.endsWith('/translation/config'))return send({configured:false});
    if(path.endsWith('/connections'))return send({can_authorize:true,providers:['google_drive','dropbox'].map(provider=>({provider,configured:true})),connections:[]});
    if(path.endsWith('/initialize'))return send({initialize:null});
    if(path.endsWith('/settings'))return send({sync_mode:'off',sync_local_pdfs:false,store_online_pdfs:false,capabilities:{cloud_sync:true},providers:[{mode:'off',available:true}]});
    if(path.endsWith('/cloud-usage'))return send({effective_plan:'pro',storage_bytes:0,synced_records:0,limits:{storage_bytes:100e9,synced_records:null},capabilities:{cloud_sync:true},retention:{state:'eligible'}});
    if(path.endsWith('/clear'))return send({scope:'all_reading_data',user_id:owner,reset_version:0,clearing:false,settings_updated_at:0,remaining:{catalog:0,progress:0,uploads:0,activity:0}});
    return route.abort();
  });
  await page.route(url+root+'subscription/',async route=>{
    const body=await readFile('public/console/orna/subscription/index.html','utf8');
    await route.fulfill({contentType:'text/html',body:body.replace('data-checkout-enabled="false"','data-checkout-enabled="true"')});
  });
  const go=async(path,selector)=>{
    await page.locator('.settings-nav-item[href="'+root+path+'"]').click();
    await page.waitForURL(url+root+path);
    await page.locator(selector).waitFor();
    assert.equal(await page.locator('.settings-nav-item[aria-current=page]').getAttribute('href'),root+path);
    assert.ok(await page.evaluate(()=>window.header===document.querySelector('header')));
    assert.equal(await page.getByRole('main').count(),1);
  };
  try{
    const started=page.waitForResponse(r=>r.url().endsWith('/trial'));
    await page.goto(url+root+'subscription/',{waitUntil:'commit'});
    await started;
    await page.waitForFunction(()=>performance.getEntriesByType('resource').some(r=>r.name.endsWith('/checkout')));
    assert.equal(trial,1);assert.equal(checkout,1);
    assert.equal(await page.locator('#billing-details').isVisible(),false);
    release();
    await page.locator('#billing-details').waitFor();
    await page.evaluate(()=>{window.header=document.querySelector('header');});
    await go('reading/','#translation-form');
    await page.fill('#translation-key','temporary');
    const title=await page.title();
    await go('devices/','#device-content');
    assert.equal(await page.locator('#translation-key').inputValue(),'');
    assert.notEqual(await page.title(),title);
    await go('data/','#clear-action');
    const refresh=page.waitForRequest(r=>r.url().endsWith('/orna/devices'));
    await page.goBack();
    await refresh;
    // Cached content is already present while the next network read is blocked.
    assert.equal(await page.locator('#device-online').innerText(),'1');
    assert.ok(await page.locator('#device-content').isVisible());
    resume();
    await page.waitForFunction(()=>document.querySelector('#device-online').textContent==='2');
    assert.equal(devices,2);
    await page.goForward();
    await page.locator('#clear-action').waitFor();
    await go('authorizations/','#authorization-list');
    await go('','#cloud-usage-metrics');
    await go('subscription/','#billing-details');
    await page.waitForFunction(()=>performance.getEntriesByType('resource').filter(r=>r.name.endsWith('/trial')).length===2);
    assert.equal(trial,2);
    await page.evaluate(()=>SwordLabI18n.setPreference('en'));
    assert.equal(await page.title(),'Orna Subscription — SwordLab');
    assert.equal(await page.locator('main:visible h1').innerText(),'Subscription');
    // A different account in another tab must discard the entire old shell.
    owner='b';
    await Promise.all([page.waitForEvent('domcontentloaded'),page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')))]);
    await page.waitForFunction(()=>document.querySelector('.nav-profile-name').textContent==='b');
    assert.equal(await page.locator('main').count(),1);
    assert.deepEqual(errors,[]);
  }finally{resume();release();await page.close();}
}

export async function testEarlyReads(browser,url){
  const page=await browser.newPage();
  page.setDefaultTimeout(4000);
  let unblock;
  const gate=new Promise(r=>{unblock=r;});
  const calls=[];
  await page.route('**/assets/site-i18n-catalog.js',async r=>{await gate;await r.continue();});
  await page.route('**/api/**',async route=>{
    const path=new URL(route.request().url()).pathname;
    calls.push(path);
    if(path.endsWith('/get-session'))return route.fulfill({json:{user:{id:'a',name:'A',emailVerified:true}}});
    if(path.endsWith('/devices'))return route.fulfill({json:{plan:'pro',online:0,limit:10,devices:[]}});
    if(path.endsWith('/translation/config'))return route.fulfill({json:{configured:false}});
    return route.fulfill({json:{initialize:null}});
  });
  try{
    const early=page.waitForRequest(r=>r.url().endsWith('/orna/devices'));
    await page.goto(url+'/console/orna/devices/',{waitUntil:'commit'});
    await early;
    unblock();
    await page.locator('#device-content').waitFor();
    await page.waitForFunction(()=>performance.getEntriesByType('resource').some(r=>r.name.endsWith('/console/orna/reading/')));
    assert.equal(calls.filter(c=>c.endsWith('/devices')).length,1);
    assert.equal(calls.filter(c=>c.endsWith('/get-session')).length,1);
    assert.equal(calls.filter(c=>c.endsWith('/translation/config')).length,0);
    await page.locator('.settings-nav-item[href="/console/orna/reading/"]').evaluate(el=>el.click());
    await page.locator('#translation-form').waitFor();
    assert.equal(calls.filter(c=>c.endsWith('/translation/config')).length,1);
  }finally{unblock();await page.close();}
}

export async function testSingleSession(browser,url){
  const {bundle}=await import("./build-console.mjs");
  const {builtConsole}=await import('../src/products/orna/console-asset.mjs');
  const page=await browser.newPage();
  page.setDefaultTimeout(5000);
  // Cold views and sidebar visits must still work if every JS asset stalls.
  const moduleRequests=[];
  await page.route(/\/assets\/[^/?]+\.m?js(?:\?|$)/,route=>{
    moduleRequests.push(new URL(route.request().url()).pathname);
    return route.abort();
  });
  const root='/console/orna/',calls=[],errors=[];
  let owner='one';
  const reads={
    'settings':{user_id:'one',sync_mode:'off',sync_local_pdfs:false,store_online_pdfs:false,capabilities:{cloud_sync:true},providers:[{mode:'off',available:true}]},
    'billing/v1/cloud-usage':{effective_plan:'pro',storage_bytes:0,synced_records:0,limits:{storage_bytes:100e9,synced_records:null},capabilities:{cloud_sync:true},retention:{state:'eligible'}},
    'billing/v1/trial':{effective_plan:'free',source:'free',entitlements:{limits:{}},trial:{status:'not_started'}},
    'billing/v1/checkout':{ready:true,checkout:null},
    'devices':{plan:'pro',online:0,limit:10,devices:[]},
    'translation/config':{configured:false},
    'storage-auth/v1/connections':{can_authorize:true,providers:['google_drive','dropbox'].map(provider=>({provider,configured:true})),connections:[]},
    'retain/v1/initialize':{initialize:null},
    'data/v1/clear':{scope:'all_reading_data',user_id:'one',reset_version:0,clearing:false,settings_updated_at:0,remaining:{catalog:0,progress:0,uploads:0,activity:0}}
  };
  page.on('pageerror',e=>errors.push(e.message));
  await page.route(url+root+'**',async route=>{
    const target=new URL(route.request().url());
    const req=new Request(target,{headers:await route.request().allHeaders()});
    const env={AUTH_ORIGIN:target.origin,AUTH_DB:{},BETTER_AUTH_SECRET:'x'.repeat(32),
      ORNA_CHECKOUT_ENABLED:'true',PADDLE_LIVE_API_KEY:'pdl_live_apikey_fixture',PADDLE_LIVE_CLIENT_TOKEN:'live_fixture',
      PADDLE_LIVE_PLUS_PRICE_ID:'pri_live_plus',PADDLE_LIVE_PRO_PRICE_ID:'pri_live_pro',PADDLE_LIVE_WEBHOOK_SECRET:'fixture-live-signing-secret'};
    const response=builtConsole(req,env,target,bundle);
    await route.fulfill({contentType:'text/html',body:await response.text()});
  });
  await page.route('**/api/**',route=>{
    const path=new URL(route.request().url()).pathname;
    calls.push(path);
    if(!path.startsWith('/api/products/orna/console/v1/open/'))return route.fulfill({status:500,json:{}});
    return route.fulfill({json:{user:{id:owner,name:owner,emailVerified:true},reads}});
  });
  try{
    const views=[['subscription/','billing-details'],['devices/','device-content'],['','cloud-usage-metrics'],['reading/','translation-form'],['authorizations/','authorization-list'],['data/','clear-action']];
    for(const [path,id] of views){
      calls.length=0;
      await page.goto(url+root+path);
      await page.locator('#'+id).waitFor();
      await page.waitForFunction(()=>document.querySelector('.nav-profile-name').textContent==='one');
      if(path==='subscription/')assert.equal(await page.locator('[data-live-billing]').getAttribute('data-checkout-enabled'),'true');
      const english=await page.locator('main h1').textContent();
      for(const locale of ['zh-CN','zh-TW','ja','en']){
        await page.evaluate(value=>SwordLabI18n.setPreference(value),locale);
        const title=await page.locator('main h1').textContent();
        assert.equal(title===english,locale==='en',path+locale);
      }
      assert.deepEqual(calls,['/api/products/orna/console/v1/open/'+(path.slice(0,-1)||'cloud')]);
    }
    const initialEpoch=await page.evaluate(()=>performance.timeOrigin);
    for(const [path,id] of [...views,views[0]]){
      calls.length=0;
      await page.locator('.settings-nav-item[href="'+root+path+'"]').evaluate(el=>el.click());
      await page.waitForURL(url+root+path);
      await page.locator('#'+id).waitFor();
      await page.waitForLoadState('networkidle');
      assert.equal(await page.evaluate(()=>performance.timeOrigin),initialEpoch);
      assert.deepEqual(calls,['/api/products/orna/console/v1/open/'+(path.slice(0,-1)||'cloud')]);
    }
    assert.deepEqual(errors,[]);
    assert.deepEqual(moduleRequests,[]);
    owner='two';
    await Promise.all([page.waitForEvent('domcontentloaded'),page.locator('.settings-nav-item[href="'+root+'devices/"]').click()]);
    await page.waitForFunction(()=>document.querySelector('.nav-profile-name').textContent==='two');
    assert.equal(await page.locator('main').count(),1);
  }finally{await page.close();}
}
