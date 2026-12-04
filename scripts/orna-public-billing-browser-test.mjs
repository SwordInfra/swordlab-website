import assert from 'node:assert/strict';
export async function testPublicBilling(browser,url){
  const page=await browser.newPage({locale:'en-US',viewport:{width:1440,height:900}});
  let signedIn=false;
  const unexpected=[];
  try{
    await page.route('**/api/**',route=>{
      const path=new URL(route.request().url()).pathname;
      if(path==='/api/auth/get-session')return route.fulfill({json:signedIn?{user:{name:'Reader',emailVerified:true}}:null});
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
    await page.goto(url+'/console/orna/subscription/');
    await page.waitForURL('**/account/?product=orna');
    signedIn=true;
    for(const path of ['/console/orna/subscription/','/console/orna/devices/']){
      await page.goto(url+path);
      await page.locator('.billing-subscription').waitFor();
      assert.equal(await page.locator('.orna-settings-sidebar [aria-current="page"]').count(),1);
      assert.ok(await page.getByRole('heading',{name:'Coming soon'}).isVisible());
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    }
    assert.deepEqual(unexpected.filter(path=>path.includes('/billing')),[],'No commercial API calls in prelaunch UI');
  }finally{await page.close();}
}
