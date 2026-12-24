import {checkBrandSelect} from './brand-select-browser-test.mjs';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import worker from '../src/index.mjs';

export async function testConsoleLayout(browser,url){
  const page=await browser.newPage({locale:'zh-CN',viewport:{width:1440,height:900}});
  let readerEnabled=false,readerVersion=null,translationModel=null;
  const translationWrites=[],reveals=[];
  let plan='plus',usageFailure=false,full=false,retained=true,above=false,onlineEnabled=false;
  const errors=[];
  let deviceFixture=null;
  const removed=[];
  const now=Date.now();
  const sampleDevices=Array.from({length:10},(_,i)=>({id:'device-'+i,browser:'edge',platform:i%2?'windows':'mac',ip:i===1?'2001:db8:1234:5678:abcd:ef01:2345:6789':'192.0.2.'+(10+i),created_at:now-(i+1)*86400000,last_active_at:now-i*65000}));

  const capabilities=()=>({cloud_sync:plan!=='free',local_pdf_storage:plan==='pro',online_pdf_storage:plan!=='free'});
  const usage=()=>({effective_plan:plan,storage_bytes:plan==='free'?(retained?220000000:0):above?23e9:full?20e9:3.6e9,synced_records:plan==='free'?(retained?8:0):above?1200:full?1000:128,
    limits:{storage_bytes:plan==='free'?0:plan==='plus'?20e9:100e9,synced_records:plan==='free'?0:plan==='plus'?1000:null},
    capabilities:capabilities(),retention:plan==='free'?{state:retained?'retained':'unentitled',deadline:Date.UTC(2027,1,4)}:{state:'eligible'}});
  try{
    page.on('pageerror',e=>errors.push(e.message));
    await page.route('**/api/**',route=>{
      const path=new URL(route.request().url()).pathname;
      if(path==='/api/auth/get-session')return route.fulfill({json:{user:{id:'reader',name:'Reader',emailVerified:true}}});
      if(path.endsWith('/billing/v1/cloud-usage'))return route.fulfill(usageFailure?{status:503,json:{}}:{json:usage()});
      if(path==='/api/products/orna/translation/config/reveal'){
        reveals.push([route.request().method(),route.request().postDataJSON()]);
        return route.fulfill({json:{api_key:'sk-saved-revealed-key'}});
      }
      if(path==='/api/products/orna/translation/config'){
        const method=route.request().method();
        if(method==='POST'){
          const body=route.request().postDataJSON();translationWrites.push(body);translationModel=body.model;
        }else if(method==='DELETE'){translationWrites.push('DELETE');translationModel=null;}
        return route.fulfill({json:translationModel?{configured:true,model:translationModel}:{configured:false}});
      }
      if(path.endsWith('/orna/settings')){
        if(route.request().method()==='POST'){
          const body=route.request().postDataJSON();
          assert.deepEqual(body,{reader_enabled:!readerEnabled,expected_reader_updated_at:readerVersion});
          readerEnabled=body.reader_enabled;readerVersion=Date.now();
        }
        return route.fulfill({json:{reader_enabled:readerEnabled,reader_preference_updated_at:readerVersion,reader_entitled_until:Number.MAX_SAFE_INTEGER,sync_mode:plan==='free'?'off':'orna_cloud',sync_local_pdfs:false,store_online_pdfs:onlineEnabled,online_pdf_preference:'source',updated_at:100,capabilities:capabilities(),providers:[{mode:'off',available:true},{mode:'orna_cloud',available:plan!=='free'}]}});
      }
      if(path.endsWith('/orna/devices')){
        if(route.request().method()==='POST'){
          const {device_id}=route.request().postDataJSON();removed.push(device_id);
          deviceFixture.devices=deviceFixture.devices.filter(d=>d.id!==device_id);deviceFixture.online=deviceFixture.devices.length;
          return route.fulfill({json:{ok:true}});
        }
        return route.fulfill({json:deviceFixture??{plan,online:above?5:3,limit:3,devices:[]}});
      }
      return route.fulfill({status:404,json:{}});
    });
    const env={BETTER_AUTH_SECRET:'fixture-only-test-secret-at-least-32-bytes',AUTH_DB:{},ASSETS:{fetch:async request=>new Response(await readFile(new URL('../public'+new URL(request.url).pathname+'index.html',import.meta.url),'utf8'),{headers:{'Content-Type':'text/html'}})}};
    await page.route(url+'/console/orna/devices/',async route=>{
      const response=await worker.fetch(new Request('https://swordlab.dev/console/orna/devices/'),env,{});
      return route.fulfill({status:response.status,headers:Object.fromEntries(response.headers),body:await response.text()});
    });
    const checkSyncLayout=async(expectedPlan)=>{
      await page.locator('[data-account-nav][data-session-state=signed-in]').waitFor();
      for(const selector of ['.menu-toggle','.nav-docs','.nav-pricing','.nav-download','.nav-console[aria-current=page]','.nav-profile','.site-language','.theme-toggle'])assert.ok(await page.locator('.site-header '+selector).isVisible(),selector);
      assert.equal(await page.locator('#sync-panel .settings-description,.sync-settings-divider').count(),0);
      assert.deepEqual(await page.locator('#sync-panel .settings-card h2').allTextContents(),['云端用量','同步模式','PDF 设置']);
      assert.equal(await page.locator('#cloud-plan').innerText(),'Orna '+expectedPlan);
      assert.equal(await page.locator('#cloud-plan').getAttribute('data-plan'),expectedPlan.toLowerCase());
      assert.equal(await page.locator('[aria-labelledby=pdf-storage-title] > .settings-hint').innerText(),'管理 PDF 文件的同步与存储方式。');
      assert.ok(await page.locator('#cloud-plan').evaluate(el=>{
        const style=getComputedStyle(el),mark=getComputedStyle(el,'::before');
        if(el.dataset.plan==='free')return style.color===getComputedStyle(document.querySelector('#cloud-usage-description')).color&&mark.content==='none'&&mark.maskImage==='none';
        return ['plus','pro'].includes(el.dataset.plan)&&style.color===(document.documentElement.dataset.theme==='light'?'rgb(134, 89, 11)':'rgb(239, 198, 111)')&&mark.maskImage!=='none'&&mark.width==='15px';
      }));
      assert.ok(await page.locator('#sync-options .sync-option').evaluateAll(rows=>rows.every(row=>{
        const input=row.querySelector('input'),copy=row.querySelector('span'),rect=row.getBoundingClientRect(),control=input.getBoundingClientRect();
        return getComputedStyle(row).borderTopWidth==='0px'&&control.left>=copy.getBoundingClientRect().right-1&&control.right<=rect.right+1&&(!input.checked||getComputedStyle(row).backgroundColor!=='rgba(0, 0, 0, 0)');
      })));
      assert.equal(await page.locator('#sync-options input:checked').count(),1);
      assert.deepEqual(await Promise.all(['cloud','local-pdf','online-pdf'].map(id=>page.locator('#'+id+'-entitlement').isVisible())),[expectedPlan==='Free',expectedPlan!=='Pro',expectedPlan==='Free']);
      assert.ok(await page.evaluate(()=>{
        const bounds=el=>el.getBoundingClientRect();
        const switches=[...document.querySelectorAll('#pdf-storage-options .pdf-switch')];
        const radios=[...document.querySelectorAll('#sync-options input[type=radio]')];
        const aligned=controls=>controls.every(el=>Math.abs(bounds(el).right-bounds(controls[0]).right)<1);
        const hints=[...document.querySelectorAll('.entitlement-hint:not([hidden])')];
        return aligned(switches)&&aligned(radios)&&hints.every(hint=>{
          const copy=hint.parentElement,desc=copy.querySelector('small'),style=getComputedStyle(hint),icon=hint.querySelector('svg');
          return bounds(hint).top>=bounds(desc).bottom&&bounds(hint).right<=bounds(copy).right+1&&style.borderTopWidth==='0px'&&style.backgroundColor==='rgba(0, 0, 0, 0)'&&bounds(icon).width===12;
        });
      }));
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    };
    for(const theme of ['dark','light']){
      await page.emulateMedia({colorScheme:theme});
      for(const width of [1440,375]){
        await page.setViewportSize({width,height:900});
        plan='plus';full=false;
        await page.goto(url+'/console/orna/');
        await page.locator('#cloud-usage-metrics').waitFor();
        await checkSyncLayout('Plus');
        assert.equal(await page.locator('#cloud-usage-title').innerText(),'云端用量');
        assert.equal(await page.locator('#local-pdf-entitlement').innerText(),'Pro 专享');
        assert.ok(await page.locator('#local-pdf-entitlement').isVisible());
        assert.ok(await page.locator('input[name=sync_local_pdfs]').isVisible());
        assert.ok(await page.locator('input[name=sync_local_pdfs]').isDisabled());
        assert.ok(await page.locator('input[name=store_online_pdfs]').isEnabled());
        assert.equal(await page.locator('#online-pdf-entitlement').isVisible(),false);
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
    assert.ok(await page.locator('input[name=sync_local_pdfs]').isEnabled());
    assert.ok(await page.locator('input[name=store_online_pdfs]').isEnabled());
    assert.equal(await page.locator('#online-pdf-entitlement').isVisible(),false);
    for(const theme of ['dark','light']){
      await page.emulateMedia({colorScheme:theme});
      await page.reload();await page.locator('#cloud-usage-metrics').waitFor();
      await checkSyncLayout('Pro');
      await page.screenshot({path:'artifacts/orna-cloud-pro-'+theme+'.png',fullPage:true});
    }
    onlineEnabled=true;
    for(const theme of ['dark','light']){
      await page.emulateMedia({colorScheme:theme});
      for(const width of [1440,375,320]){
        await page.setViewportSize({width,height:900});
        await page.reload();await page.locator('#cloud-usage-metrics').waitFor();
        await checkSyncLayout('Pro');
        const preferred=page.locator('select[name=online_pdf_preference]');
        assert.ok(await preferred.isVisible());
        assert.ok(await preferred.isEnabled());
        assert.ok(await page.locator('.online-pdf-group .pdf-subsetting-marker').isVisible());
        assert.ok(await page.locator('#online-pdf-preference').evaluate(el=>{
          const marker=el.querySelector('.pdf-subsetting-marker'),copy=el.querySelector('.pdf-setting-copy'),parent=el.parentElement.querySelector('label.pdf-setting');
          return el.getBoundingClientRect().top>=parent.getBoundingClientRect().bottom-1&&marker.getBoundingClientRect().right<copy.getBoundingClientRect().left&&el.getBoundingClientRect().right<=el.parentElement.getBoundingClientRect().right+1;
        }));
        await checkBrandSelect(page.locator('#pdf-provider'),width===320?'orna-provider-mobile-'+theme:null);
        await checkBrandSelect(preferred,width===1440?'orna-pdf-picker-'+theme:null);
        assert.equal(await preferred.inputValue(),'source');
        if(width===1440)await page.screenshot({path:'artifacts/orna-pdf-nested-'+theme+'.png',fullPage:true});
      }
    }
    onlineEnabled=false;
    plan='free';
    for(const theme of ['dark','light']){
      await page.emulateMedia({colorScheme:theme});
      for(const width of [1440,375,320]){
        await page.setViewportSize({width,height:900});
        await page.reload();await page.locator('#cloud-retained').waitFor();
        await checkSyncLayout('Free');
        assert.ok(await page.locator('#cloud-usage-metrics').isVisible());
        assert.ok(await page.locator('#cloud-entitlement').isVisible());
        assert.ok(await page.locator('#cloud-retained-note').isVisible());
        assert.equal(await page.locator('#cloud-retained-deadline').count(),0);
        assert.ok(await page.locator('#pdf-storage-options').isVisible());
        assert.equal(await page.locator('#cloud-storage-value').innerText(),'0.22 GB');
        assert.equal(await page.locator('#cloud-records-value').innerText(),'8');
        for(const id of ['storage','records']){
          const bar=page.locator('#cloud-'+id);
          assert.ok(await bar.isVisible());
          assert.equal(await bar.getAttribute('aria-hidden'),'true');
          assert.deepEqual(await bar.evaluate(el=>({value:el.value,max:el.max,unavailable:el.classList.contains('quota-unavailable')})),{value:0,max:1,unavailable:true});
          assert.equal(await page.locator('#cloud-'+id+'-note').innerText(),'套餐不包含');
        }
        for(const [name,badge,text] of [['sync_local_pdfs','local-pdf-entitlement','Pro 专享'],['store_online_pdfs','online-pdf-entitlement','Plus / Pro 专享']]){
          const input=page.locator('input[name='+name+']');
          assert.ok(await input.isVisible());
          assert.ok(await input.isDisabled());
          assert.ok(await page.locator('#'+badge).isVisible());
          assert.equal(await page.locator('#'+badge).innerText(),text);
        }
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        if(width===1440)await page.screenshot({path:'artifacts/orna-cloud-free-'+theme+'.png',fullPage:true});
      }
    }
    await page.setViewportSize({width:1440,height:900});
    retained=false;await page.reload();await page.locator('#cloud-usage-metrics').waitFor();
    assert.equal(await page.locator('#cloud-retained').isVisible(),false);
    assert.equal(await page.locator('#cloud-storage-value').innerText(),'0 GB');
    assert.equal(await page.locator('#cloud-records-value').innerText(),'0');
    plan='plus';usageFailure=true;await page.reload();
    await page.locator('#cloud-usage-message').waitFor();
    assert.ok(await page.locator('#local-pdf-entitlement').isVisible());
    assert.ok(await page.locator('#sync-form').isVisible());
    await page.goto(url+'/console/orna/devices/');
    await page.locator('[data-account-nav][data-session-state=signed-in]').waitFor();
    assert.ok(await page.locator('.nav-console[aria-current=page]').isVisible());
    await page.locator('#device-progress.quota-full').waitFor();
    assert.ok(await page.evaluate(()=>document.querySelector('#device-progress').closest('.settings-card')!==document.querySelector('#device-list').closest('.settings-card')));
    above=true;await page.reload();await page.locator('#device-progress.quota-full').waitFor();
    assert.deepEqual(await page.locator('#device-progress').evaluate(el=>({max:el.max,value:el.value})),{max:3,value:3});
    assert.match(await page.locator('#device-count').innerText(),/5 \/ 3/);
    assert.equal(await page.locator('#device-capacity').innerText(),await page.evaluate(()=>SwordLabI18n.t('Above device limit')));
    assert.ok(await page.locator('#device-limit-note').isVisible());
    assert.match(await page.locator('#device-limit-note').innerText(),/足够/);
    for(const device of sampleDevices)device.last_active_at=Date.now()-Number(device.id.split('-')[1])*65000;
    for(const [fixturePlan,limit,count] of [['pro',10,2],['plus',3,3],['free',1,1],['pro',10,0]]){
      deviceFixture={plan:fixturePlan,limit,online:count,devices:sampleDevices.slice(0,count)};
      await page.reload();await page.locator('#device-content').waitFor();
      assert.equal(await page.locator('#device-plan').innerText(),'Orna '+fixturePlan[0].toUpperCase()+fixturePlan.slice(1));
      assert.equal(await page.locator('#device-plan').getAttribute('data-plan'),fixturePlan);
      assert.equal(await page.locator('#device-limit-note').isVisible(),count>=limit);
      assert.equal(await page.locator('.device-row').count(),count);
      for(const theme of ['dark','light']){
        await page.emulateMedia({colorScheme:theme});
        await page.waitForFunction(value=>document.documentElement.dataset.theme===value,theme);
        for(const width of [1440,375,320]){
          await page.setViewportSize({width,height:900});
          assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'devices overflow '+fixturePlan+' '+theme+' '+width);
          assert.ok(await page.locator('#device-plan').evaluate((el,plan)=>(getComputedStyle(el,'::before').content!=='none')===(plan!=='free'),fixturePlan));
          if(count){
            await page.waitForFunction(()=>{
              const buttons=[...document.querySelectorAll('.device-remove')];
              const probe=document.createElement('button');probe.className='primary';document.body.append(probe);
              const expected=getComputedStyle(probe).backgroundColor,foreground=getComputedStyle(probe).color;probe.remove();
              return buttons.every(b=>b.classList.contains('primary')&&getComputedStyle(b).backgroundColor===expected&&getComputedStyle(b).color===foreground&&Math.abs(b.getBoundingClientRect().right-buttons[0].getBoundingClientRect().right)<1);
            });
            assert.ok(await page.locator('.device-active time').first().getAttribute('title'));
            assert.ok(await page.locator('.device-login time').first().getAttribute('datetime'));
            if(width===1440&&fixturePlan==='pro')await page.screenshot({path:'artifacts/orna-devices-'+theme+'.png',fullPage:true});
          }
        }
      }
      if(count===0)assert.ok(await page.locator('.device-empty').isVisible());
    }
    sampleDevices[0].last_active_at=Date.now();
    deviceFixture={plan:'pro',limit:10,online:2,devices:sampleDevices.slice(0,2)};
    await page.setViewportSize({width:1440,height:900});
    await page.reload();await page.locator('.device-remove').first().waitFor();
    for(const locale of ['en','zh-CN','zh-TW','ja']){
      await page.evaluate(value=>SwordLabI18n.setPreference(value),locale);
      assert.equal(await page.locator('#device-usage-title').innerText(),await page.evaluate(()=>SwordLabI18n.t('Device usage')));
      assert.equal(await page.locator('.device-active span').first().innerText(),await page.evaluate(()=>SwordLabI18n.t('Last active')));
      assert.equal(await page.locator('.device-active time').first().innerText(),await page.evaluate(()=>SwordLabI18n.t('Just now')));
    }
    await page.evaluate(()=>SwordLabI18n.setPreference('zh-CN'));
    await page.locator('.device-remove').first().click();await page.locator('#device-dialog[open]').waitFor();
    assert.equal(await page.locator('#device-dialog-name').innerText(),'Microsoft Edge · macOS');
    assert.equal(await page.locator('#device-dialog-ip').innerText(),await page.evaluate(()=>SwordLabI18n.t('IP: {0}','192.0.2.10')));
    assert.equal(await page.locator('#device-confirm').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(169, 52, 77)');
    assert.equal(await page.locator('#device-dialog').getByText(await page.evaluate(()=>SwordLabI18n.t('Removing a device signs it out without deleting its local reading data.')),{exact:true}).count(),1);
    assert.equal(await page.locator('#device-list').getByText(await page.evaluate(()=>SwordLabI18n.t('Removing a device signs it out without deleting its local reading data.')),{exact:true}).count(),0);
    await page.screenshot({path:'artifacts/orna-device-remove-dialog.png',fullPage:true});
    await page.locator('#device-cancel').click();assert.equal(removed.length,0);
    await page.locator('.device-remove').first().click();
    await page.locator('#device-confirm').click();await page.waitForFunction(()=>document.querySelectorAll('.device-row').length===1);
    assert.deepEqual(removed,['device-0']);assert.match(await page.locator('#device-count').innerText(),/1 \/ 10/);
    // Reader settings must not reuse the "Reading" record-status translation.
    plan='plus';
    await page.setViewportSize({width:1440,height:900});
    await page.goto(url+'/console/orna/reading/');
    await page.waitForFunction(()=>!document.getElementById('reader-enabled').disabled);
    assert.equal(await page.locator('#reader-entitlement').count(),0,'Reader has no paid entitlement badge');
    const translation=page.locator('#ai-model');
    for(const fragment of ['translation-config','ai-model']){
      await page.goto(url+'/console/orna/reading/#'+fragment);
      assert.equal(await translation.evaluate(card=>card.contains(document.querySelector(':target'))),true);
    }
    const provider=translation.locator('#translation-provider'),model=translation.locator('#translation-model');
    const apiKey=translation.locator('#translation-key'),toggle=translation.locator('#translation-key-toggle');
    const save=translation.locator('[type=submit]');
    await translation.locator('#translation-form').waitFor();
    for(const [locale,title] of [['en','Reader'],['zh-CN','阅读器'],['zh-TW','閱讀器'],['ja','リーダー']]){
      await page.evaluate(value=>SwordLabI18n.setPreference(value),locale);
      await page.waitForFunction(value=>document.querySelector('h1').textContent.trim()===value,title);
      assert.equal(await page.locator('.settings-nav-item[aria-current="page"]').innerText(),title);
      assert.equal(await translation.locator('h2').innerText(),await page.evaluate(()=>SwordLabI18n.t('AI model')));
      assert.match(await translation.locator('small').innerText(),/AI Chat/);
      const labels=await page.evaluate(()=>['Provider','Model','Save','Show API key'].map(s=>SwordLabI18n.t(s)));
      assert.deepEqual([await translation.locator('#translation-provider-label').innerText(),
        await translation.locator('#translation-model-label').innerText(),await save.innerText(),await toggle.getAttribute('aria-label')],labels);
    }
    await page.evaluate(()=>SwordLabI18n.setPreference('zh-CN'));
    assert.equal(await save.innerText(),'保存');
    assert.equal(await translation.locator('select,datalist,#translation-key-hint,p:visible').count(),0);
    const details=translation.locator('#ai-model-hint');
    assert.ok(await details.isHidden());
    await translation.locator('#ai-model-info').click();
    await details.waitFor();
    assert.match(await details.innerText(),/选中.*AI Chat.*PDF.*服务商/);
    await page.keyboard.press('Escape');
    await details.waitFor({state:'hidden'});
    const openPicker=async trigger=>{
      await trigger.click();
      assert.equal(await trigger.getAttribute('aria-expanded'),'true');
      const list=page.locator('#'+await trigger.getAttribute('aria-controls'));
      assert.equal(await list.getAttribute('role'),'listbox');
      assert.ok(await list.isVisible());
      return list;
    };
    for(const theme of ['light','dark']){
      await page.emulateMedia({colorScheme:theme});
      await page.waitForFunction(value=>document.documentElement.dataset.theme===value,theme);
      for(const width of [1440,390]){
        await page.setViewportSize({width,height:900});
        const card=page.locator('.settings-card[aria-labelledby="reader-label"]'),info=page.locator('#reader-info'),hint=page.locator('#reader-hint');
        assert.equal(await apiKey.inputValue(),'');
        assert.equal((await provider.innerText()).trim(),'DeepSeek');
        assert.equal((await model.innerText()).trim(),'Flash');
        const before=await card.boundingBox();
        const second=await translation.boundingBox();
        assert.ok(second.y>=before.y+before.height-1,'AI model follows the Reader setting');
        assert.ok(second.x>=0&&second.x+second.width<=width+1,'AI model card fits viewport');
        const styled=await translation.evaluate((section)=>{
          const reader=document.querySelector('.settings-card[aria-labelledby="reader-label"]');
          const primary=document.createElement('button');primary.className='primary';section.append(primary);
          const cardStyle=el=>{const s=getComputedStyle(el);return [s.backgroundColor,s.borderColor,s.borderRadius]};
          const inputStyle=el=>{const s=getComputedStyle(el);return [s.backgroundColor,s.borderRadius,s.color,s.height]};
          const buttonStyle=el=>{const s=getComputedStyle(el);return [s.backgroundColor,s.color,s.borderRadius]};
          const save=section.querySelector('[type=submit]'),model=section.querySelector('#translation-model'),key=section.querySelector('#translation-key');
          const provider=section.querySelector('#translation-provider'),toggle=section.querySelector('#translation-key-toggle');
          const matches={
            card:JSON.stringify(cardStyle(section))===JSON.stringify(cardStyle(reader)),
            fields:JSON.stringify(inputStyle(model))===JSON.stringify(inputStyle(provider))&&
              [model,provider].every(el=>el.matches('button[aria-haspopup=listbox]')&&parseFloat(getComputedStyle(el).borderRadius)>0),
            action:JSON.stringify(buttonStyle(save))===JSON.stringify(buttonStyle(primary)),
            fits:[provider,model,key,toggle,save].every(el=>{const box=el.getBoundingClientRect();return box.width>0&&box.left>=0&&box.right<=innerWidth+1;})
          };
          primary.remove();return matches;
        });
        assert.deepEqual(styled,{card:true,fields:true,action:true,fits:true},'AI model uses the Console design system');
        if(width===1440)await page.screenshot({path:'artifacts/orna-reader-translation-'+theme+'.png',fullPage:true});
        const initialHeight=second.height;
        const menu=await openPicker(model);
        assert.equal((await translation.boundingBox()).height,initialHeight,'Model menu overlays the form without pushing controls down');
        assert.equal(await menu.locator('[aria-selected=true]').innerText(),'Flash');
        assert.deepEqual((await menu.getByRole('option').allInnerTexts()).slice(0,2),['Flash','Pro']);
        const bounds=await menu.boundingBox();
        assert.ok(bounds.x>=0&&bounds.x+bounds.width<=width+1,'Model menu fits viewport');
        // Capture the open picker before any key is entered or retrieved.
        const variant=width===1440?'':'mobile-';
        await page.screenshot({path:'artifacts/orna-reader-model-menu-'+variant+theme+'.png',fullPage:true,animations:'disabled'});
        await page.keyboard.press('Escape');
        assert.equal(await model.getAttribute('aria-expanded'),'false');
        assert.ok(await model.evaluate(el=>el===document.activeElement));
        const iconStyle=await info.evaluate(el=>{
          const icon=el.querySelector('svg'),style=getComputedStyle(el),rgb=value=>value.match(/[0-9.]+/g).slice(0,3).map(Number);
          const lum=values=>values.map(v=>{v/=255;return v<=.04045?v/12.92:((v+.055)/1.055)**2.4;}).reduce((a,v,i)=>a+v*[.2126,.7152,.0722][i],0);
          const a=lum(rgb(style.color)),b=lum(rgb(getComputedStyle(el.closest('.settings-card')).backgroundColor));
          return {width:el.getBoundingClientRect().width,height:el.getBoundingClientRect().height,icon:icon.getBoundingClientRect().width,contrast:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)};
        });
        assert.ok(iconStyle.width>=28&&iconStyle.height>=28&&iconStyle.icon>=20&&iconStyle.contrast>=3,JSON.stringify(iconStyle));
        await info.click();
        await page.waitForFunction(()=>document.getElementById('reader-info').getAttribute('aria-expanded')==='true');
        assert.ok(await hint.isVisible());
        assert.deepEqual(await card.boundingBox(),before,'Popover must not shift layout');
        const box=await hint.boundingBox();
        assert.ok(box.x>=0&&box.x+box.width<=width+1&&box.y>=0&&box.y+box.height<=901,'Popover fits viewport');
        if(width===1440)await page.screenshot({path:'artifacts/orna-reader-info-'+theme+'.png',fullPage:true});
        await page.keyboard.press('Escape');
        await page.waitForFunction(()=>!document.getElementById('reader-hint').matches(':popover-open'));
        await info.click();
        await page.locator('h1').click();
        await page.waitForFunction(()=>!document.getElementById('reader-hint').matches(':popover-open'));
      }
    }
    await page.locator('#reader-enabled').check();
    await page.waitForFunction(()=>!document.getElementById('reader-enabled').disabled);
    assert.equal(readerEnabled,true);
    assert.equal(await page.locator('#reader-entitlement').count(),0,'Reader has no paid entitlement badge');
    plan='pro';
    await page.reload();
    await page.waitForFunction(()=>!document.getElementById('reader-enabled').disabled);
    assert.equal(await page.locator('#reader-entitlement').count(),0,'Reader has no paid entitlement badge');
    plan='free';
    await page.reload();
    await page.waitForFunction(()=>!document.getElementById('reader-enabled').disabled);
    assert.equal(await page.locator('#reader-entitlement').count(),0,'Free has no paid entitlement badge');
    assert.ok(await page.locator('#reader-enabled').isChecked(),'downgrade preserves the saved preference');
    await page.locator('#reader-enabled').uncheck();
    await page.waitForFunction(()=>!document.getElementById('reader-enabled').disabled);
    assert.equal(readerEnabled,false,'Free user can disable Edge Reader');
    await page.locator('#reader-enabled').check();
    await page.waitForFunction(()=>!document.getElementById('reader-enabled').disabled);
    assert.equal(readerEnabled,true,'Free user can enable Edge Reader');
    await page.reload();
    await page.waitForFunction(()=>!document.getElementById('reader-enabled').disabled);
    assert.ok(await page.locator('#reader-enabled').isChecked(),'Free preference survives reload');
    // Free users can configure BYOK, switch models without re-entering the key,
    // and remove it. Only an explicit reveal may retrieve a stored key.
    await page.locator('#translation-form').waitFor();
    const providers=await openPicker(provider);
    assert.equal(await providers.locator('[aria-selected=true]').innerText(),'DeepSeek');
    await translation.locator('h2').click();
    assert.ok(await providers.isHidden(),'Outside click closes provider menu');
    await (await openPicker(model)).getByRole('option',{name:'Pro',exact:true}).click();
    assert.equal((await model.innerText()).trim(),'Pro');
    const assertMasked=async(configured=false)=>{
      assert.equal(await apiKey.inputValue(),'');
      assert.equal(await apiKey.getAttribute('type'),'password');
      assert.equal(await toggle.getAttribute('aria-pressed'),'false');
      assert.equal(await toggle.isEnabled(),configured);
      assert.ok(await apiKey.isEditable());
    };
    await assertMasked();
    await apiKey.fill('sk-test-reader-ui');
    await toggle.click();
    assert.equal(await apiKey.getAttribute('type'),'text');
    assert.equal(await toggle.getAttribute('aria-pressed'),'true');
    assert.equal(await toggle.getAttribute('aria-label'),'隐藏 API Key');
    await toggle.click();
    assert.equal(await apiKey.getAttribute('type'),'password');
    assert.equal(await apiKey.inputValue(),'sk-test-reader-ui');
    await toggle.click();
    await save.click();
    await page.locator('#translation-remove:enabled').waitFor();
    assert.deepEqual(translationWrites,[{model:'deepseek-v4-pro',api_key:'sk-test-reader-ui'}]);
    await assertMasked(true);
    await page.reload();
    await page.locator('#translation-remove:enabled').waitFor();
    await assertMasked(true);
    assert.match(await apiKey.getAttribute('placeholder'),/^•+$/);
    assert.deepEqual(reveals,[],'Editing a draft and reloading never requests a saved key');
    const revealSavedKey=async()=>{
      await toggle.click();
      await page.waitForFunction(()=>document.querySelector('#translation-key-toggle').getAttribute('aria-pressed')==='true');
      assert.equal(await apiKey.getAttribute('type'),'text');
      assert.ok(!await apiKey.isEditable());
      assert.equal(await apiKey.inputValue(),'sk-saved-revealed-key');
    };
    await revealSavedKey();
    assert.deepEqual(reveals,[['POST',{}]]);
    await toggle.click();
    await assertMasked(true);
    // Cancel a slow reveal. Finishing the old request cannot expose the key.
    const delayed=Promise.withResolvers();
    await page.route('**/api/products/orna/translation/config/reveal',route=>delayed.resolve(route),{times:1});
    await toggle.click();
    const request=await delayed.promise;
    assert.equal(await toggle.getAttribute('aria-busy'),'true');
    await toggle.click();
    await assertMasked(true);
    await request.fulfill({json:{api_key:'sk-delayed-revealed-key'}});
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    await assertMasked(true);
    await revealSavedKey();
    assert.equal((await model.innerText()).trim(),'Pro');
    await openPicker(model);
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    assert.equal((await model.innerText()).trim(),'Flash');
    await save.click();
    await page.waitForFunction(()=>document.querySelector('#translation-form [type=submit]').disabled===false);
    assert.deepEqual(translationWrites[1],{model:'deepseek-flash'});
    await assertMasked(true);
    const widths=await page.locator('#translation-form').evaluate(form=>[...form.querySelectorAll('.translation-actions button')].map(el=>el.getBoundingClientRect().width));
    assert.ok(Math.abs(widths[0]-widths[1])<1,'Translation action buttons have equal widths');
    await page.locator('#translation-remove').click();
    await page.locator('#translation-remove').waitFor({state:'hidden'});
    assert.deepEqual(translationWrites[2],'DELETE');
    await assertMasked();
    assert.ok(await apiKey.evaluate(el=>el.required));
    // Preserve existing IDs, even when their friendly label is shared.
    const custom=translation.locator('#translation-custom-model');
    for(const saved of ['deepseek-v4-flash','deepseek-example']){
      translationModel=saved;
      await page.reload();
      await page.locator('#translation-remove:enabled').waitFor();
      await assertMasked(true);
      if(saved==='deepseek-v4-flash')assert.equal((await model.innerText()).trim(),'Flash');
      else assert.equal(await custom.inputValue(),saved);
      await revealSavedKey();
      await save.click();
      await page.locator('#translation-remove:enabled').waitFor();
      assert.deepEqual(translationWrites.at(-1),{model:saved});
      await assertMasked(true);
    }
    translationModel=null;
    // A response from the parallel translation card can arrive first.
    for(const [status,destination] of [[401,'/account/?product=orna&view=reading'],[403,'/products/orna/activate/?continue=reading']]){
      await page.route('**/api/products/orna/translation/config',r=>r.fulfill({status,json:{error:status===401?'sign_in_required':'orna_activation_required'}}));
      const target=page.waitForURL(url+destination,{timeout:6000});
      await page.goto(url+'/console/orna/reading/',{waitUntil:'commit'});
      await target;
    }
    assert.deepEqual(errors,[]);
  }finally{await page.close();}
}
