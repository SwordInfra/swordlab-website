import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import worker from '../src/index.mjs';

export async function testConsoleLayout(browser,url){
  const page=await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:900}});
  let plan='plus',usageFailure=false,full=false,retained=true,above=false;
  const errors=[];
  const capabilities=()=>({cloud_sync:plan!=='free',local_pdf_storage:plan==='pro'});
  const usage=()=>({effective_plan:plan,storage_bytes:above?23e9:full?20e9:3.6e9,synced_records:above?1200:full?1000:128,
    limits:{storage_bytes:plan==='free'?0:plan==='plus'?20e9:100e9,synced_records:plan==='free'?0:plan==='plus'?1000:null},
    capabilities:capabilities(),retention:plan==='free'?{state:retained?'retained':'unentitled',deadline:Date.UTC(2027,1,4)}:{state:'eligible'}});
  try{
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/api/**',route=>{
      const path=new URL(route.request().url()).pathname;
      if(path.endsWith('/billing/v1/cloud-usage'))return route.fulfill(usageFailure?{status:503,json:{}}:{json:usage()});
      if(path.endsWith('/orna/settings'))return route.fulfill({json:{sync_mode:plan==='free'?'off':'orna_cloud',sync_local_pdfs:false,store_online_pdfs:false,online_pdf_preference:'source',updated_at:100,capabilities:capabilities(),providers:[{mode:'off',available:true},{mode:'orna_cloud',available:plan!=='free'}]}});
      if(path.endsWith('/orna/devices'))return route.fulfill({json:{plan,online:above?5:3,limit:3,devices:[]}});
      return route.fulfill({status:404,json:{}});
    });
    const env={ORNA_COMMERCIALIZATION_ENABLED:'true',BETTER_AUTH_SECRET:'fixture-only-test-secret-at-least-32-bytes',AUTH_DB:{},ASSETS:{fetch:async request=>new Response(await readFile(new URL('../public'+new URL(request.url).pathname+'index.html',import.meta.url),'utf8'),{headers:{'Content-Type':'text/html'}})}};
    await page.route(url+'/console/orna/devices/',async route=>{
      const response=await worker.fetch(new Request('https://swordlab.dev/console/orna/devices/'),env,{});
      return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});
    });
    for(const theme of ['dark','light']){
      await page.emulateMedia({colorScheme:theme});
      for(const width of [1440,375]){
        await page.setViewportSize({width,height:900});
        plan='plus';full=false;
        await page.goto(url+'/console/orna/');
        await page.locator('#cloud-usage-metrics').waitFor();
        assert.equal(await page.locator('#cloud-usage-title').innerText(),'云端用量');
        assert.equal(await page.locator('#local-pdf-entitlement').innerText(),'Pro 专享');
        assert.ok(await page.locator('#local-pdf-entitlement').isVisible());
        assert.equal(await page.locator('input[name=sync_local_pdfs]').isVisible(),false);
        assert.ok(await page.evaluate(()=>document.querySelector('#cloud-usage').getBoundingClientRect().bottom<document.querySelector('#sync-form').getBoundingClientRect().top));
        assert.ok(await page.locator('#cloud-usage-title').evaluate(el=>getComputedStyle(el).color===getComputedStyle(document.body).color));
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        if(width===1440)await page.screenshot({path:'artifacts/orna-cloud-usage-'+theme+'.png',fullPage:true});
      }
    }
    await page.setViewportSize({width:1440,height:900});
    full=true;await page.reload();await page.locator('#cloud-storage.quota-full').waitFor();
    assert.ok(await page.locator('#cloud-records.quota-full').isVisible());
    above=true;await page.reload();await page.locator('#cloud-records.quota-full').waitFor();
    for(const [id,max] of [['storage',20e9],['records',1000]]){
      assert.deepEqual(await page.locator('#cloud-'+id).evaluate(el=>({max:el.max,value:el.value})),{max,value:max});
    }
    assert.match(await page.locator('#cloud-storage-value').innerText(),/23/);
    assert.match(await page.locator('#cloud-records-value').innerText(),/1,200|1200/);
    assert.equal(await page.locator('#cloud-records-note').innerText(),await page.evaluate(()=>SwordLabI18n.t('Above quota')));
    await page.screenshot({path:'artifacts/orna-cloud-above-quota.png',fullPage:true});
    above=false;plan='pro';full=false;await page.reload();await page.locator('#cloud-usage-metrics').waitFor();
    assert.equal(await page.locator('#cloud-records').isVisible(),false);
    assert.equal(await page.locator('#cloud-records-note').innerText(),'不限数量');
    assert.equal(await page.locator('#local-pdf-entitlement').isVisible(),false);
    assert.ok(await page.locator('input[name=sync_local_pdfs]').isVisible());
    plan='free';await page.reload();await page.locator('#cloud-retained').waitFor();
    assert.equal(await page.locator('#cloud-usage-metrics').isVisible(),false);
    assert.ok(await page.locator('#cloud-entitlement').isVisible());
    assert.ok(await page.locator('#cloud-retained-deadline').isVisible());
    assert.equal(await page.locator('#pdf-storage-options').isVisible(),false);
    retained=false;await page.reload();await page.locator('#cloud-plan').waitFor();
    assert.equal(await page.locator('#cloud-retained').isVisible(),false);
    plan='plus';usageFailure=true;await page.reload();
    await page.locator('#cloud-usage-message').waitFor();
    assert.ok(await page.locator('#local-pdf-entitlement').isVisible());
    assert.ok(await page.locator('#sync-form').isVisible());
    await page.goto(url+'/console/orna/devices/');
    await page.locator('#device-progress.quota-full').waitFor();
    assert.ok(await page.evaluate(()=>document.querySelector('#device-progress').closest('.settings-card')!==document.querySelector('#device-list').closest('.settings-card')));
    above=true;await page.reload();await page.locator('#device-progress.quota-full').waitFor();
    assert.deepEqual(await page.locator('#device-progress').evaluate(el=>({max:el.max,value:el.value})),{max:3,value:3});
    assert.match(await page.locator('#device-count').innerText(),/5 \/ 3/);
    assert.equal(await page.locator('#device-capacity').innerText(),await page.evaluate(()=>SwordLabI18n.t('Above device limit')));
    assert.deepEqual(errors,[]);
  }finally{await page.close();}
}
