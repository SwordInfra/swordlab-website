import {checkBrandSelect} from './brand-select-browser-test.mjs';
import assert from 'node:assert/strict';
import {ORNA_CRX_ID} from '../public/assets/orna-crx-install.js';

export async function testSiteLocales(browser,url) {
  const page=await browser.newPage({locale:'zh-CN',viewport:{width:768,height:900},userAgent:'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/158.0.0.0 Safari/537.36 Edg/158.0.0.0'});
  try{
    await page.route('**/api/auth/get-session',r=>r.fulfill({json:null}));
    await page.route('**/api/products/orna/install/crx**',r=>r.fulfill({json:{id:ORNA_CRX_ID,version:'0.0.64',url:'https://assets.swordlab.dev/orna/crx/releases/'+'b'.repeat(64)+'/Orna-0.0.64.crx'}}));
    await page.addInitScript(()=>{Object.defineProperty(navigator,'userAgentData',{value:{platform:'macOS',mobile:false}});});
    await page.goto(url+'/');
    // Scan the original markup of every localized public page, including
    // hidden dialogs and installation states, not merely the landing page.
    const missing=await page.evaluate(async()=>{
      const paths=['/','/products/orna/','/products/orna/download/','/products/orna/documentation/','/account/','/console/','/console/orna/','/privacy/','/products/orna/pricing/','/console/orna/subscription/','/console/orna/devices/'];
      const catalog=globalThis.SwordLabTranslations['zh-CN'];
      const uncovered=[];
      for(const path of paths){
        const html=await (await fetch(path)).text();
        const doc=new DOMParser().parseFromString(html,'text/html');
        const check=raw=>{
          const source=raw?.trim().replace(/\s+/g,' ');
          if(source&&/[A-Za-z]/.test(source)&&!Object.hasOwn(catalog,source))uncovered.push({path,source});
        };
        const walker=doc.createTreeWalker(doc.documentElement,4);
        for(let n=walker.nextNode();n;n=walker.nextNode()){
          if(n.parentElement?.closest('script,style,template,[data-i18n-ignore]'))continue;
          check(n.nodeValue);
        }
        for(const el of doc.querySelectorAll('[aria-label],[title],[placeholder],[alt],meta[name="description"]')){
          if(el.closest('[data-i18n-ignore]'))continue;
          for(const name of ['aria-label','title','placeholder','alt','content'])check(el.getAttribute(name));
        }
      }
      return uncovered;
    });
    assert.deepEqual(missing,[],'Public UI text missing from locale catalog');
    const picker=page.locator('.site-language select'),label=page.locator('.site-language-current');
    assert.equal(await picker.inputValue(),'auto');
    for(const width of [320,768]){
      await page.setViewportSize({width,height:900});
      await checkBrandSelect(picker,'locale-picker-'+width);
    }
    assert.equal(await label.textContent(),'简体中文');
    assert.match(await page.locator('footer').textContent(),/以人为本，设计有温度的软件/);
    assert.equal(await page.locator('#brand-story-title').textContent(),'每一页，皆有迹可循');
    assert.match(await page.locator('.brand-story-copy p').first().textContent(),/《第二次莫伊图拉之战》。$/);
    assert.equal(await page.locator('#availability,.roadmap-note,.hero-copy .lede,.benefit-status').count(),0);
    const preview=page.locator('.reading-preview');
    assert.equal(await page.locator('.visual-ai + .benefit-copy h3').textContent(),'AI 伴读，字里行间皆可问');
    assert.deepEqual(await page.locator('.ai-bubble span').allTextContents(),['翻译','AI Chat']);
    for(const lang of ['en','zh-CN','zh-TW','ja']){
      await picker.selectOption(lang);
      for(const theme of ['light','dark']){
        if(await page.locator('html').getAttribute('data-theme')!==theme)await page.locator('.theme-toggle').click();
        const image=await preview.evaluate(async el=>{
          const shot=new Image();
          shot.src=getComputedStyle(el).backgroundImage.slice(5,-2);
          await shot.decode();
          return [new URL(shot.src).pathname,shot.naturalWidth,shot.naturalHeight];
        });
        assert.deepEqual(image,['/assets/orna-home/'+lang+'-'+theme+'.jpg',1254,866]);
      }
    }
    await page.locator('.theme-toggle').click();
    for(const width of [1440,1024,800,768,731,730,600,430,375,320]){
      await page.setViewportSize({width,height:900});
      for(const lang of ['en','zh-CN','zh-TW','ja']){
        await picker.selectOption(lang);
        if(lang==='ja'){
          await page.evaluate(()=>document.fonts.ready);
          assert.equal(await page.locator('#brand-story-title').textContent(),'一ページずつ、記憶に刻む');
          assert.equal(await page.locator('#cross-device-title').textContent(),'デバイスを越えて、読書の続きから。');
          assert.match(await page.locator('.brand-story-copy p').first().textContent(),/『第二次マグ・トゥレドの戦い』。$/);
          assert.match(await page.locator('footer').textContent(),/人に寄り添う、温もりのあるソフトウェア/);
        }
        await page.evaluate(()=>document.fonts.ready);
        const badHeadings=await page.locator('main h1,main h2,main h3').evaluateAll(nodes=>nodes.filter(n=>{
          const range=document.createRange();range.selectNodeContents(n);
          const text=range.getBoundingClientRect(),bounds=n.getBoundingClientRect();
          return text.left<bounds.left-1||text.right>bounds.right+1;
        }).map(n=>n.textContent));
        assert.deepEqual(badHeadings,[],'Headings overflow at '+width+' / '+lang);
        const clipped=await page.locator('.reading-preview,.ai-sheet,.ai-bubble,.ai-selection,.visual-ai .visual-chip').evaluateAll(nodes=>nodes.some(node=>{
          const rect=node.getBoundingClientRect(),bounds=node.closest('.preview-library,.benefit-visual').getBoundingClientRect();
          return rect.left<bounds.left-1||rect.right>bounds.right+1||rect.bottom>bounds.bottom+1||node.scrollWidth>node.clientWidth+1;
        }));
        assert.equal(clipped,false,'Preview overflow at '+width+' / '+lang);
      }
    }
    await page.setViewportSize({width:768,height:900});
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
    for(const [lang,expected] of [['zh-CN','下载描述文件'],['zh-TW','下載描述檔'],['ja','プロファイルをダウンロード'],['en','Download Profile']]){
      await picker.selectOption(lang);
      assert.equal(await page.locator('#crx-download-profile .crx-macos-only').textContent(),expected);
    }
    await picker.selectOption('auto');
    await page.locator('[data-crx-step=download] [data-crx-go=policy]').click();
    assert.equal(await page.locator('[data-crx-step=policy] [data-crx-go=install]').count(),1);
    assert.ok(await page.locator('[data-crx-step=policy] .crx-macos-only').first().isVisible());
    assert.ok(await page.locator('[data-crx-step=policy] .crx-windows-only').first().isHidden());
    assert.equal(await page.locator('#crx-policy-continue-label').textContent(),'重启后继续');
    assert.equal((await page.locator('[data-crx-step=policy] p.crx-macos-only').textContent()).trim(),'请按 Command + Q（⌘Q）完全退出 Microsoft Edge，然后重新打开浏览器，使授权生效。');
    for(const [lang,expected] of [['zh-TW','重新啟動後繼續'],['ja','再起動後に続行'],['en','Continue after restart']]){
      await picker.selectOption(lang);
      assert.equal(await page.locator('#crx-policy-continue-label').textContent(),expected);
    }
    await picker.selectOption('auto');
    await page.evaluate(()=>sessionStorage.removeItem('orna-crx-install-v1'));
    await page.goto(url+'/products/orna/download/');
    await page.locator('[data-crx-step=policy]').waitFor();
    assert.equal(await page.locator('#crx-policy-continue-label').textContent(),'重启后继续');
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
    await page.goto(url+'/privacy/');
    for(const [lang,heading,notice,link] of [
      ['zh-CN','隐私政策','本隐私政策的译文仅供参考。如译文与英文原文存在任何不一致或歧义，应以英文原文为准。','查看英文原文'],
      ['zh-TW','隱私政策','本隱私政策的譯文僅供參考。如譯文與英文原文存在任何不一致或歧義，應以英文原文為準。','查看英文原文'],
      ['ja','プライバシーポリシー','本プライバシーポリシーの翻訳は、参考情報として提供するものです。翻訳文と英語の原文との間に相違または解釈上の疑義が生じた場合は、英語の原文が優先されます。','英語の原文を読む'],
      ['en','Privacy Policy','Translations of this Privacy Policy are provided for reference only. In the event of any inconsistency or ambiguity between a translation and the English original, the English original shall prevail.','View the English original']
    ]){
      await picker.selectOption(lang);
      assert.equal(await page.locator('main h1').count(),1);
      assert.equal(await page.locator('main h1').textContent(),heading);
      assert.ok((await page.locator('.privacy-language-notice').textContent()).startsWith(notice));
      assert.equal(await page.locator('#privacy-policy h2').count(),5);
      const paragraphs=await page.locator('#privacy-policy p').allTextContents();
      assert.ok(paragraphs.every(p=>p.trim().length>0));
      const clearCopy={'zh-CN':'清空全部阅读数据','zh-TW':'清空全部閱讀資料',ja:'すべての読書データを消去',en:'Clear all reading data'};
      assert.ok(paragraphs.some(p=>p.includes(clearCopy[lang])),lang+' clear scope');
      const translationCopy={
        'zh-CN':['密钥及所选模型加密存储','文本直接发送给 DeepSeek'],
        'zh-TW':['金鑰與所選模型加密儲存','文字直接傳送至 DeepSeek'],
        ja:['キーと選択したモデルをアカウントごとに暗号化して保存','テキストのみを DeepSeek に直接送信'],
        en:['stores the key and selected model encrypted','text selected for translation directly to DeepSeek']
      };
      assert.ok(paragraphs.some(p=>translationCopy[lang].every(copy=>p.includes(copy))),lang+' translation privacy');
      const chatCopy={
        'zh-CN':['PDF 片段','本地文件路径','聊天记录'],
        'zh-TW':['PDF 片段','本機檔案路徑','聊天記錄'],
        ja:['PDF の抜粋','ローカルファイルのパス','チャット履歴'],
        en:['PDF excerpts','local file path','chat history']
      };
      assert.ok(paragraphs.some(p=>p.includes('AI Chat')&&chatCopy[lang].every(copy=>p.includes(copy))),lang+' AI Chat privacy');
      assert.deepEqual(await page.locator('#privacy-policy a').evaluateAll(links=>links.map(link=>link.getAttribute('href'))),['https://www.paddle.com/legal/privacy','mailto:contact@swordlab.dev']);
      const policy=await page.locator('#privacy-policy').textContent();
      // Reading Activity is a signed-in feature even on Free or with Cloud Sync Off.
      const activityCopy={
        'zh-CN':/所有已登录账号（包括 Free）均自动同步每日阅读时长增量，不受订阅套餐或云同步设置影响/,
        'zh-TW':/所有已登入帳號（包括 Free）均自動同步每日閱讀時長增量，不受訂閱方案或雲端同步設定影響/,
        ja:/Free を含むすべてのサインイン済みアカウントは、契約プランやクラウド同期設定に関係なく日ごとの読書時間の増分を自動同期します/,
        en:/All signed-in accounts, including Free, automatically synchronize daily time increments regardless of subscription or Cloud Sync settings/
      };
      assert.match(policy,activityCopy[lang]);
      const retentionCopy={
        'zh-CN':[/失去 Cloud Sync 权益只会限制访问，不会因此删除云端数据/,/恢复符合条件的权益后，可根据当前套餐和同步设置访问剩余云端数据/],
        'zh-TW':[/失去 Cloud Sync 權益只會限制存取，不會因此刪除雲端資料/,/恢復符合條件的權益後，可依目前方案和同步設定存取剩餘雲端資料/],
        ja:[/Cloud Sync の利用権を失うとアクセスは制限されますが、それだけを理由にクラウドデータが削除されることはありません/,/対象プランの利用権を回復すると、現在のプランと同期設定に応じて残っているデータにアクセスできます/],
        en:[/Losing Cloud Sync entitlement restricts access but does not by itself delete cloud data/,/Restoring an eligible entitlement restores access to remaining cloud data subject to your plan and sync settings/]
      };
      for(const expected of retentionCopy[lang])assert.match(policy,expected);
      assert.doesNotMatch(policy,/60\s*(?:continuous\s+)?(?:days|天|日)/i);
      assert.match(await page.locator('#privacy-policy').textContent(),/Paddle/);
      if(lang!=='en')assert.doesNotMatch(await page.locator('#privacy-policy').textContent(),/Orna does not upload progress by default/);
      else assert.match(await page.locator('#privacy-policy').textContent(),/Orna does not upload progress by default/);
      const original=page.getByRole('link',{name:link,exact:true});
      assert.equal(await original.getAttribute('href'),'/privacy/en/');
      await original.click();
      await page.waitForURL('**/privacy/en/');
      // Keep all sections when changing language, even as the policy grows.
      assert.equal(paragraphs.length,await page.locator('#privacy-policy p').count());
      assert.equal(await page.locator('html').getAttribute('lang'),'en');
      assert.equal(await page.locator('main h1').textContent(),'Privacy Policy');
      assert.match(await page.locator('#privacy-policy').textContent(),/Orna does not upload progress by default/);
      assert.equal(await page.evaluate(()=>localStorage.getItem('swordlab-language')),lang);
      await page.reload();
      assert.equal(await page.locator('html').getAttribute('lang'),'en');
      await page.getByRole('link',{name:'View in your preferred language',exact:true}).click();
      await page.waitForURL('**/privacy/');
      assert.equal(await page.locator('main h1').textContent(),heading);
      assert.equal(await picker.inputValue(),lang);
    }
    await picker.selectOption('zh-TW');
    await page.reload();
    assert.equal(await page.locator('main h1').textContent(),'隱私政策');
    await picker.selectOption('auto');
    assert.equal(await page.locator('main h1').textContent(),'隐私政策');
    console.log('Browser passed: locale preference, Chinese punctuation, installation, and privacy policy');
  } finally {await page.close();}
}
