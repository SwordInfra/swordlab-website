import assert from 'node:assert/strict';

export async function testAuthorizationManagement(browser,url){
  const locales=[['en-US','Authorization Management'],['zh-CN','授权管理'],['zh-TW','授權管理'],['ja-JP','認証管理']];
  for(const [locale,title] of locales){
    for(const theme of ['light','dark']){
      const page=await browser.newPage({locale,colorScheme:theme,viewport:{width:theme==='dark'?375:1440,height:900}});
      let connected=true,canAuthorize=true,configured=true,fail=false,revokes=0;
      const errors=[];
      page.on('pageerror',e=>errors.push(e.message));
      try{
        await page.route('**/api/**',route=>{
          const path=new URL(route.request().url()).pathname;
          if(path==='/api/auth/get-session')return route.fulfill({json:{user:{id:'reader',name:'Reader',emailVerified:true}}});
          if(path.endsWith('/storage-auth/v1/connections'))return route.fulfill({json:{can_authorize:canAuthorize,providers:[{provider:'google_drive',configured},{provider:'dropbox',configured:true}],connections:[{provider:'google_drive',connection_id:'a'.repeat(43),status:connected?'connected':'disconnected',display_identity:'reader@example.test',version:2}]}});
          if(path.endsWith('/storage-auth/v1/revoke')){
            revokes++;assert.deepEqual(route.request().postDataJSON(),{provider:'google_drive',connection_id:'a'.repeat(43),expected_version:2,confirm:true});
            if(fail)return route.fulfill({status:503,json:{error:'storage_auth_unavailable'}});
            connected=false;return route.fulfill({json:{status:'disconnected'}});
          }
          if(path.endsWith('/storage-auth/v1/authorize')){
            assert.deepEqual(route.request().postDataJSON(),{provider:'dropbox'});
            return route.fulfill({json:{authorization_url:'https://www.dropbox.com/oauth2/authorize?state=fixture'}});
          }
          return route.fulfill({status:404,json:{}});
        });
        await page.route('https://www.dropbox.com/oauth2/authorize?*',route=>route.fulfill({body:'<html><body>Test OAuth destination</body></html>',contentType:'text/html'}));
        await page.goto(url+'/console/orna/authorizations/');
        await page.locator('#authorization-list').waitFor({state:'visible'});
        assert.equal(await page.locator('h1').innerText(),title);
        assert.equal(await page.locator('.settings-nav-item[aria-current="page"]').innerText(),title);
        const actions=page.locator('.authorization-action');
        assert.ok(await actions.evaluateAll(buttons=>{
          const styles=buttons.map(b=>getComputedStyle(b)),rects=buttons.map(b=>b.getBoundingClientRect());
          return styles[0].backgroundColor===styles[1].backgroundColor&&styles[0].color===styles[1].color&&rects[0].width===rects[1].width&&rects[0].height===rects[1].height;
        }));
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        await actions.first().click();await page.locator('#authorization-dialog').waitFor({state:'visible'});
        await page.locator('#authorization-cancel').click();assert.equal(revokes,0);
        fail=true;await actions.first().click();await page.locator('#authorization-confirm').click();
        await page.waitForFunction(()=>!document.querySelector('.authorization-action').disabled);
        assert.equal(revokes,1);assert.equal(await page.locator('[data-storage-provider=google_drive] .authorization-status').getAttribute('data-status'),'connected');
        fail=false;await actions.first().click();await page.locator('#authorization-confirm').click();
        await page.waitForFunction(()=>document.querySelector('[data-storage-provider=google_drive] .authorization-status').dataset.status==='disconnected');
        assert.equal(revokes,2);
        canAuthorize=false;await page.reload();await page.locator('#authorization-list').waitFor({state:'visible'});
        assert.ok(await actions.first().isDisabled());assert.ok(await actions.last().isDisabled());
        canAuthorize=true;configured=false;await page.reload();await page.locator('#authorization-list').waitFor({state:'visible'});
        assert.ok(await actions.first().isDisabled());assert.ok(await actions.last().isEnabled());
        await page.screenshot({path:'artifacts/orna-authorizations-'+locale+'-'+theme+'.png',fullPage:true});
        await Promise.all([page.waitForURL('https://www.dropbox.com/oauth2/authorize?*'),actions.last().click()]);
        assert.deepEqual(errors,[]);
      }finally{await page.close();}
    }
  }
}
