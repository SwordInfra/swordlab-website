import assert from 'node:assert/strict';

export async function testProductConsole(browser,url){
  const translations=[
    ['en-US','Product List','Browser-native reading companion','Manage','Manage Orna'],
    ['zh-CN','产品列表','浏览器原生阅读伴侣','管理','管理 Orna'],
    ['zh-TW','產品列表','瀏覽器原生閱讀伴侶','管理','管理 Orna'],
    ['ja-JP','製品一覧','ブラウザーで使う読書ツール','管理','Orna を管理'],
  ];
  for(const [locale,title,slogan,action,accessibleName] of translations){
    for(const colorScheme of ['dark','light']){
      const page=await browser.newPage({locale,colorScheme,viewport:{width:1440,height:900}});
      const errors=[];
      try{
        page.on('pageerror',error=>errors.push(error.message));
        await page.route('**/api/auth/get-session',route=>route.fulfill({json:{user:{id:'reader',name:'Reader',email:'reader@example.test',emailVerified:true}}}));
        await page.route('**/api/products/orna/admission/v1/config',route=>route.fulfill({status:404,json:{}}));
        await page.route('**/api/products/orna/retain/v1/initialize',route=>route.fulfill({json:{initialize:null}}));
        for(const width of [1440,375,320]){
          await page.setViewportSize({width,height:900});
          await page.goto(url+'/console/');
          await page.locator('#console-products').waitFor();
          await page.locator('[data-account-nav][data-session-state=signed-in]').waitFor();
          assert.ok(await page.locator('.nav-console[aria-current=page]').isVisible());
          for(const selector of ['.menu-toggle','.nav-docs','.nav-pricing','.nav-download','.nav-profile','.site-language','.theme-toggle'])assert.ok(await page.locator('.site-header '+selector).isVisible(),selector);
          assert.equal(await page.locator('.site-header [aria-current=page]').count(),1);
          assert.equal(await page.locator('main h1').count(),1);
          assert.equal(await page.locator('.console-identity,.console-brand,.console-label').count(),0);
          assert.equal(await page.title(),title+' — SwordLab');
          assert.equal(await page.locator('h1').innerText(),title);
          assert.equal(await page.locator('.console-heading').evaluate(el=>getComputedStyle(el).borderBottomWidth),'1px');
          assert.equal(await page.locator('.console-heading').evaluate(el=>getComputedStyle(el).borderBottomStyle),'solid');
          const card=page.locator('.product-card');
          assert.equal(await card.locator('.product-card-type').innerText(),slogan);
          assert.equal(await card.locator('.product-card-action').innerText(),action);
          assert.equal(await card.getAttribute('href'),'/console/orna/');
          assert.equal(await card.getAttribute('aria-label'),accessibleName);
          assert.equal(await card.locator('a,button').count(),0);
          assert.equal(await page.locator('.console-heading p,.product-card p,.product-card-footer').count(),0);
          assert.equal(await page.locator('html').getAttribute('data-theme'),colorScheme);
          assert.ok(await page.evaluate(()=>{
            const bounds=selector=>document.querySelector(selector).getBoundingClientRect();
            const card=bounds('.product-card'),info=bounds('.product-card-info'),action=bounds('.product-card-action'),logo=bounds('.product-card-header img');
            return document.documentElement.scrollWidth<=innerWidth&&bounds('.console-heading').bottom<card.top&&bounds('.console-heading').left===card.left&&logo.right<=info.left&&info.right<=action.left&&action.right<=card.right&&action.bottom<=card.bottom;
          }),locale+' '+colorScheme+' '+width+'px must not overflow');
          if(width!==320&&(locale==='en-US'||locale==='zh-CN'))await page.screenshot({path:'artifacts/product-console-'+locale+'-'+colorScheme+'-'+width+'.png',fullPage:true});
        }
        assert.deepEqual(errors,[]);
      }finally{await page.close();}
    }
  }
  console.log('Product console: four locales, two themes, three viewport widths passed');
}
