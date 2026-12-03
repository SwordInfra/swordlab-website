import assert from 'node:assert/strict';
import {ORNA_CRX_ID} from '../public/assets/orna-crx-install.js';

export async function testSiteLocales(browser,url) {
  const page=await browser.newPage({locale:'zh-CN',viewport:{width:768,height:900},userAgent:'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/158.0.0.0 Safari/537.36 Edg/158.0.0.0'});
  try{
    await page.route('**/api/auth/get-session',r=>r.fulfill({json:null}));
    await page.route('**/api/products/orna/install/crx**',r=>r.fulfill({json:{id:ORNA_CRX_ID,version:'0.0.64',url:'https://assets.swordlab.dev/orna/crx/releases/'+'b'.repeat(64)+'/Orna-0.0.64.crx'}}));
    await page.addInitScript(()=>{Object.defineProperty(navigator,'userAgentData',{value:{platform:'macOS',mobile:false}});});
    await page.goto(url+'/');
    const picker=page.locator('.site-language select'),label=page.locator('.site-language-current');
    assert.equal(await picker.inputValue(),'auto');
    assert.equal(await label.textContent(),'简体中文');
    assert.equal(await page.locator('#brand-story-title').textContent(),'每一页，皆有迹可循');
    assert.match(await page.locator('.brand-story-copy p').first().textContent(),/《第二次莫伊图拉之战》。$/);
    assert.doesNotMatch(await page.locator('#availability').textContent(),/商店链接/);
    await picker.selectOption('en');
    assert.equal(await label.textContent(),'English');
    assert.equal(await page.locator('#brand-story-title').textContent(),'Every page. Remembered.');
    assert.match(await page.locator('.brand-story-copy p').first().textContent(),/Mag Tuired\.$/);
    await picker.selectOption('auto');
    assert.equal(await label.textContent(),'简体中文');
    assert.equal(await picker.inputValue(),'auto');
    await page.goto(url+'/products/orna/download/');
    const version=page.locator('#crx-release-version');
    await page.locator('[data-crx-step=download]').waitFor();
    await page.locator('[data-crx-step=download] [data-crx-go=policy]').click();
    await page.locator('[data-crx-step=policy] [data-crx-go=install]').click();
    await page.locator('[data-crx-step=install]').waitFor();
    assert.equal(await version.textContent(),'v0.0.64');
    for(const [lang,expected] of [['zh-CN','安装 Orna'],['zh-TW','安裝 Orna'],['ja','Orna をインストール'],['en','Install Orna']]){
      await picker.selectOption(lang);
      assert.equal(await page.locator('#crx-install-link [data-i18n-source]').textContent(),expected);
      assert.equal(await version.textContent(),'v0.0.64');
      assert.equal(await page.locator('[data-crx-step="install"] h2').textContent(),expected);
      assert.equal(await page.locator('html').getAttribute('lang'),lang);
    }
    await picker.selectOption('auto');
    await page.reload();
    await page.locator('[data-crx-step=install]').waitFor();
    assert.equal(await picker.inputValue(),'auto');
    assert.equal(await label.textContent(),'简体中文');
    assert.equal(await page.locator('#crx-install-link [data-i18n-source]').textContent(),'安装 Orna');
    console.log('Browser passed: locale preference, Chinese punctuation, install label and version');
  } finally {await page.close();}
}
