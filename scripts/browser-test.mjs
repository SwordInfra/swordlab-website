import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import assert from 'node:assert/strict';
import {testInvitations} from './account-invitations-browser-test.mjs';
import {testOrnaAdmission} from './orna-admission-browser-test.mjs';
import {testWaitlistAdmin} from './account-waitlist-browser-test.mjs';
import {testPublicBilling} from './orna-public-billing-browser-test.mjs';
import {testConsoleLayout} from './orna-console-layout-browser-test.mjs';
import {testProductConsole} from './product-console-browser-test.mjs';
import {testCloudExport} from './orna-cloud-export-browser-test.mjs';
import {testLiveBilling} from './orna-live-billing-browser-test.mjs';
import {testBillingStateMatrix} from './orna-billing-state-browser-test.mjs';
import {testSiteLocales} from './i18n-browser-test.mjs';
import {testCrxWizard,testCrxAdmission} from './crx-wizard-browser-test.mjs';
import {testPaddleCheckout,testPaddleManagement} from './paddle-browser-test.mjs';
import { accountEmail, brandLogoURL } from '../src/shared/auth/email.mjs';
const port = 18462;
const url = 'http://127.0.0.1:'+port;
const server = spawn('python3', ['-m','http.server',String(port),'--bind','127.0.0.1','--directory','public'], {stdio:'ignore'});
let browser;
try {
  for (let i=0; i<50; i++) {
    try { if ((await fetch(url)).ok) break; } catch {}
    if(i===49) throw new Error('Preview server did not start');
    await new Promise(resolve=>setTimeout(resolve,100));
  }
  await mkdir('artifacts',{recursive:true});
  browser = await chromium.launch({headless:true});
  await testProductConsole(browser,url);
  for(const width of [1440,375]){
    const page=await browser.newPage({viewport:{width,height:900},colorScheme:width===1440?'dark':'light',locale:width===1440?'en-US':'zh-CN'});
    const users=Array.from({length:26},(_,i)=>({id:'user-'+i,name:i===0?'<script>Reader</script>':'Reader '+i,email:'reader'+i+'@example.test',email_verified:i%2===0,created_at:1796000000000,sync_mode:i===0?'orna_cloud':'off',cloud_record_count:i===0?6:0,web_record_count:i===0?4:0,online_pdf_record_count:i===0?2:0,local_pdf_record_count:0,progress_record_count:i===0?2:0,cloud_storage_bytes:i===0?1572864:i===2?1024:0,last_cloud_sync_at:i===0?1796000000000:null,effective_plan:i===0?'plus':'free',entitlement_source:i===0?'subscription':'free',subscription:i===0?{plan:'plus',active:true,period_end_at:Date.now()+86400000}:null,trial:{status:'not_started'},admin_grant:null}));
    let forbidden=false, rejectGrant=false;
    const mutations=[];
    await page.route('**/admin/api/orna/users**',route=>{
      const request=new URL(route.request().url());
      if(forbidden)return route.fulfill({status:403,json:{error:'forbidden'}});
      if(request.pathname.endsWith('/users')){
        const q=request.searchParams.get('q'),p=Number(request.searchParams.get('page')),limit=Number(request.searchParams.get('limit'));
        const matched=users.filter(u=>(u.name+' '+u.email).toLowerCase().includes(q.toLowerCase()));
        return route.fulfill({json:{users:matched.slice((p-1)*limit,p*limit),total:matched.length,page:p,limit}});
      }
      if(request.pathname.endsWith('/entitlement')&&route.request().method()==='PUT'){
        const user=users.find(u=>request.pathname.endsWith('/'+u.id+'/entitlement'));
        const body=route.request().postDataJSON();
        mutations.push({id:user.id,...body});
        if(rejectGrant)return route.fulfill({status:503,json:{error:'entitlements_unavailable'}});
        user.admin_grant=body.plan==='free'?null:{plan:body.plan,started_at:Date.now(),ends_at:body.ends_at,active:true};
        user.effective_plan=body.plan==='pro'?'pro':user.subscription?.plan||'free';
        user.entitlement_source=body.plan==='pro'?'admin_grant':user.subscription?'subscription':'free';
        return route.fulfill({json:{entitlement:{effective_plan:user.effective_plan}}});
      }
      return route.fulfill({json:{user:users.find(u=>request.pathname.endsWith('/'+u.id))}});
    });
    await page.goto(url+'/admin/orna/');
    assert.equal(await page.locator('a[href="/admin/account/invitations/"]').count(),0);
    assert.equal(await page.locator('html').getAttribute('lang'),'zh-CN');
    await page.getByText('共 26 位用户',{exact:true}).waitFor();
    assert.equal(await page.locator('#admin-rows tr').count(),25);
    assert.equal(await page.locator('#admin-rows script').count(),0);
    // Select by the column header instead of baking in a shifted index.
    const table=page.getByRole('table');
    const headers=await table.getByRole('columnheader').allTextContents();
    const firstRow=page.locator('#admin-rows tr').first();
    assert.equal(await firstRow.locator('td').nth(headers.indexOf('云端记录')).innerText(),'6');
    assert.equal(await firstRow.locator('td').nth(headers.indexOf('套餐')).innerText(),'Plus');
    assert.deepEqual(await page.locator('#admin-rows tr td.admin-storage').allTextContents().then(v=>v.slice(0,4)),['1.5 MiB','0 B','1 KiB','0 B']);
    await page.getByRole('button',{name:'下一页'}).click();
    await page.getByText('第 2 / 2 页').waitFor();
    assert.equal(await page.locator('#admin-rows tr').count(),1);
    await page.getByRole('button',{name:'上一页'}).click();
    await page.getByText('第 1 / 2 页').waitFor();
    await page.getByRole('searchbox',{name:'搜索姓名或邮箱'}).fill('reader0@');
    await page.getByRole('button',{name:'搜索',exact:true}).click();
    await page.getByText('共 1 位用户',{exact:true}).waitFor();
    assert.ok(await page.getByRole('link',{name:'<script>Reader</script>'}).isVisible());
    await page.getByRole('searchbox').fill('');
    await page.getByRole('button',{name:'搜索',exact:true}).click();
    await page.getByText('共 26 位用户',{exact:true}).waitFor();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.screenshot({path:'artifacts/admin-users-'+width+'.png',fullPage:true});
    await page.getByRole('link',{name:'<script>Reader</script>'}).click();
    await page.locator('#detail-title').waitFor();
    assert.equal(await page.locator('#detail-title').innerText(),'<script>Reader</script>');
    assert.deepEqual(await page.locator('#detail-account dt').allTextContents(),['用户 ID','邮箱状态','注册时间']);
    assert.deepEqual(await page.locator('#detail-cloud dt').allTextContents(),['同步模式','云端记录','云端存储','网页记录','在线 PDF 记录','本地 PDF 记录','PDF 进度记录','最近同步']);
    const cloudValues=await page.locator('#detail-cloud dd').allTextContents();
    assert.deepEqual(cloudValues.slice(0,7),['Orna Cloud','6','1.5 MiB','4','2','0','2']);
    assert.ok(cloudValues[7]&&cloudValues[7]!=='—');
    assert.ok(!await page.locator('#detail-cloud').getByText('NaN',{exact:true}).count());
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.screenshot({path:'artifacts/admin-user-detail-'+width+'.png',fullPage:true});
    // Exercise the actual form at both desktop and mobile widths.
    const form=page.locator('#admin-grant');
    const expiry=form.locator('#grant-expiry');
    const reason=form.locator('#grant-reason');
    const plan=form.locator('#grant-plan');
    const save=form.getByRole('button',{name:'保存'});
    const detailPlan=page.locator('#detail-plan');
    const effective=detailPlan.locator('#effective-plan');
    assert.equal(await effective.innerText(),'Plus');
    assert.equal(await detailPlan.locator('#plan-source').innerText(),'付费订阅');
    assert.equal(await detailPlan.locator('#plan-source').getAttribute('data-source'),'subscription');
    assert.match(await detailPlan.locator('#plan-expiry').innerText(),/^订阅有效至 /);
    assert.ok(await detailPlan.locator('#other-access').isHidden());
    assert.equal(await reason.getAttribute('required'),null);
    assert.equal(await page.locator('#grant-current').innerText(),'未赠送');
    const controls=await form.locator('select,input,button').evaluateAll(elements=>elements.map(e=>({height:e.getBoundingClientRect().height,bottom:e.getBoundingClientRect().bottom})));
    assert.ok(controls.every(r=>r.height===40),'form controls have a consistent height');
    if(width===1440)assert.ok(controls.every(r=>Math.abs(r.bottom-controls[0].bottom)<1),'desktop controls align');
    assert.ok(await expiry.isDisabled());
    await plan.selectOption('pro');
    assert.ok(await expiry.isEnabled());
    const future=new Date(Date.now()+30*86400000);
    const local=new Date(future.getTime()-future.getTimezoneOffset()*60000).toISOString().slice(0,10);
    assert.equal(await expiry.getAttribute('type'),'date');
    const expiryDisplay=form.locator('#grant-expiry-display');
    assert.equal(await expiryDisplay.innerText(),'选择日期');
    assert.ok(await expiryDisplay.isVisible());
    // Native chooser chrome is outside the DOM. Verify an actual click calls
    // showPicker, then exercise selection and the exact API deadline.
    await expiry.evaluate(e=>{e.showPicker=()=>{e.dataset.pickerOpened='yes';};});
    await expiry.click();
    assert.equal(await expiry.getAttribute('data-picker-opened'),'yes');
    await expiry.evaluate(e=>{delete e.showPicker;});
    const nextMidnight=new Date(local+'T00:00:00');nextMidnight.setDate(nextMidnight.getDate()+1);
    await expiry.fill(local);
    assert.equal(await expiryDisplay.innerText(),local.replace(/^(\d{4})-(\d{2})-(\d{2})$/,'$1年$2月$3日'));
    await reason.fill('');
    page.once('dialog',dialog=>dialog.dismiss());
    await save.click();
    assert.equal(mutations.length,0);
    rejectGrant=true;
    page.once('dialog',dialog=>dialog.accept());
    await save.click();
    await form.getByText('保存失败，请重试。').waitFor();
    assert.ok(await save.isEnabled());
    rejectGrant=false;
    page.once('dialog',dialog=>dialog.accept());
    await save.click();
    await form.getByText('已保存。',{exact:true}).waitFor();
    assert.equal(await effective.innerText(),'Pro');
    assert.equal(await detailPlan.locator('#plan-source').innerText(),'后台赠送');
    assert.equal(await detailPlan.locator('#plan-source').getAttribute('data-source'),'admin_grant');
    assert.match(await detailPlan.locator('#plan-expiry').innerText(),/^有效至 /);
    assert.equal(await page.locator('#grant-current').innerText(),'已生效');
    assert.match(await detailPlan.locator('#other-access').innerText(),/付费订阅：Plus/);
    assert.deepEqual(mutations.at(-1),{id:'user-0',plan:'pro',ends_at:nextMidnight.getTime(),reason:''});
    await page.screenshot({path:'artifacts/admin-user-grant-'+width+'.png',fullPage:true});
    assert.equal(await expiry.inputValue(),local,'selected date stays the same after saving');
    assert.equal(await expiryDisplay.innerText(),local.replace(/^(\d{4})-(\d{2})-(\d{2})$/,'$1年$2月$3日'));
    // Existing sub-day precision is not silently changed when only the plan changes.
    users[0].admin_grant.ends_at=nextMidnight.getTime()-3600000;
    await page.reload();
    await effective.waitFor();
    await plan.selectOption('plus');
    await reason.fill('调整套餐');
    page.once('dialog',dialog=>dialog.accept());
    await save.click();
    await form.getByText('已保存。',{exact:true}).waitFor();
    assert.equal(mutations.at(-1).ends_at,nextMidnight.getTime()-3600000);

    await plan.selectOption('free');
    assert.ok(await expiry.isDisabled());
    await reason.fill('');
    page.once('dialog',dialog=>dialog.accept());
    await save.click();
    await form.getByText('已保存。',{exact:true}).waitFor();
    assert.equal(await effective.innerText(),'Plus');
    assert.deepEqual(mutations.at(-1),{id:'user-0',plan:'free',ends_at:null,reason:''});

    await page.getByRole('button',{name:'返回用户列表'}).click();
    await page.getByText('共 26 位用户',{exact:true}).waitFor();
    await page.getByRole('link',{name:'Reader 1',exact:true}).click();
    await effective.waitFor();
    assert.equal(await effective.innerText(),'Free');
    assert.ok(await detailPlan.locator('#plan-source').isHidden());
    assert.ok(await detailPlan.locator('#plan-expiry').isHidden());
    await page.screenshot({path:'artifacts/admin-user-free-'+width+'.png',fullPage:true});
    assert.equal(await expiryDisplay.innerText(),'选择日期');
    // Reuse this account for an active trial; Free must not leak its hidden badge state.
    users[1].effective_plan='pro';users[1].entitlement_source='trial';
    users[1].trial={status:'active',started_at:Date.now(),ends_at:Date.now()+7*86400000};
    await page.reload();
    await effective.waitFor();
    assert.equal(await effective.innerText(),'Pro');
    assert.equal(await detailPlan.locator('#plan-source').innerText(),'试用中');
    assert.equal(await detailPlan.locator('#plan-source').getAttribute('data-source'),'trial');
    assert.match(await detailPlan.locator('#plan-expiry').innerText(),/^试用有效至 /);
    assert.ok(await detailPlan.locator('#other-access').isHidden());
    await page.screenshot({path:'artifacts/admin-user-trial-'+width+'.png',fullPage:true});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.getByRole('button',{name:'返回用户列表'}).click();
    await page.getByText('共 26 位用户',{exact:true}).waitFor();
    forbidden=true;await page.reload();
    await page.getByText('需要管理员权限。').waitFor();
    assert.ok(!await page.locator('#admin-list').isVisible());
    await page.close();
  }
  for(const width of [640,375]){
    const page=await browser.newPage({viewport:{width,height:900}});
    const email=accountEmail('welcome');
    await page.setContent(email.html.replace(brandLogoURL,url+'/assets/swordlab-email.png'));
    await page.waitForFunction(()=>document.querySelector('#email-brand img')?.naturalWidth===144);
    const brand=await page.locator('#email-brand').evaluate(el=>{
      const [image,text]=el.querySelectorAll('td');
      const a=image.getBoundingClientRect(), b=text.getBoundingClientRect();
      return {sameRow: Math.abs(a.top+a.height/2-b.top-b.height/2)<2, sideBySide:a.right<=b.left+1};
    });
    assert.ok(brand.sameRow&&brand.sideBySide);
    assert.ok(await page.getByRole('heading',{name:'Welcome to SwordLab.'}).isVisible());
    assert.ok(await page.getByRole('link',{name:'Orna',exact:true}).isVisible());
    assert.ok(await page.getByText('is our first product',{exact:false}).isVisible());
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.screenshot({path:'artifacts/welcome-email-'+width+'.png',fullPage:true});
    const invitation=accountEmail('invite','https://swordlab.dev/account/?waitlist=example');
    await page.setContent(invitation.html.replace(brandLogoURL,url+'/assets/swordlab-email.png'));
    await page.waitForFunction(()=>document.querySelector('#email-brand img')?.naturalWidth===144);
    assert.ok(await page.getByRole('heading',{name:'You’re invited to Orna.'}).isVisible());
    assert.equal(await page.getByRole('link',{name:'Create account →'}).getAttribute('href'),'https://swordlab.dev/account/?waitlist=example');
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.screenshot({path:'artifacts/orna-invitation-email-'+width+'.png',fullPage:true});
    const productInvitation=accountEmail('ornaInvite','https://swordlab.dev/products/orna/activate/#waitlist=example');
    await page.setContent(productInvitation.html.replace(brandLogoURL,url+'/assets/swordlab-email.png'));
    await page.waitForFunction(()=>document.querySelector('#email-brand img')?.naturalWidth===144);
    assert.ok(await page.getByRole('heading',{name:'You’re invited to Orna.'}).isVisible());
    assert.equal(await page.getByRole('link',{name:'Activate Orna →'}).getAttribute('href'),'https://swordlab.dev/products/orna/activate/#waitlist=example');
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    await page.screenshot({path:'artifacts/orna-activation-email-'+width+'.png',fullPage:true});
    await page.close();
  }
  for (const width of [1440, 768, 601, 600, 501, 500, 430, 400, 390, 375, 361, 360, 340, 320]) {
    const page = await browser.newPage({viewport:{width,height:1000},colorScheme:'dark'});
    const errors=[];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(url+'/');
    assert.equal(await page.title(),'SwordLab - Software, designed with humanity');
    const root=page.locator('html');
    assert.equal(await root.getAttribute('data-theme'),'dark');
    const theme=page.getByRole('button',{name:'Switch to light mode'});
    await theme.click();
    assert.equal(await root.getAttribute('data-theme'),'light');
    await page.reload();
    assert.equal(await root.getAttribute('data-theme'),'light');
    await page.getByRole('button',{name:'Switch to dark mode'}).click();
    assert.equal(await root.getAttribute('data-theme'),'dark');
    for (const id of ['features','privacy-first','cross-device']) {
      const section=page.locator('#'+id);
      assert.equal(await section.locator('.benefit-card').count(),3);
      assert.equal(await section.locator('.benefit-visual').count(),3);
      assert.ok(await section.getByRole('heading',{level:2}).isVisible());
    }
    async function assertSlogansFit() {
      const slogans=await page.locator('main h1, main h2, main h3').evaluateAll(headings => headings.map(heading => {
        const range=document.createRange();
        range.selectNodeContents(heading);
        const rect=range.getBoundingClientRect();
        const bounds=heading.getBoundingClientRect();
        const style=getComputedStyle(heading);
        const fontSize=parseFloat(style.fontSize);
        const lineHeight=parseFloat(style.lineHeight);
        const hero=heading.id==='hero-title';
        const fits=rect.left>=bounds.left-1 && rect.right<=bounds.right+1;
        const featureHeading=heading.closest(".pillar")!==null;
        return {text:heading.textContent, fits:fits && (hero ? fontSize>=30 && bounds.height>lineHeight*1.5 && bounds.height<=lineHeight*4+1 : bounds.height<=lineHeight*(featureHeading?2:1)+1), fontSize, hero};
      }));
      assert.equal(slogans.length,14);
      for (const slogan of slogans) {
        assert.ok(slogan.fits, 'Heading layout invalid at '+width+': '+slogan.text+' ('+slogan.fontSize+'px)');
        if(slogan.hero && width>=1200) assert.ok(slogan.fontSize>=48,'Desktop hero heading too small');
      }
    }
    async function assertUnifiedPalette() {
      const palette = await page.evaluate(() => {
        const root = getComputedStyle(document.documentElement);
        const wordmark = getComputedStyle(document.querySelector('.brand-sword'));
        const title = getComputedStyle(document.querySelector('#hero-title em'));
        const accent = getComputedStyle(document.querySelector('.pillar-heading h2 em'));
        const primary = getComputedStyle(document.querySelector('.primary'));
        const miniSave = getComputedStyle(document.querySelector('.mini-save'));
        const sample = document.createElement('span');
        document.body.append(sample);
        const resolve = value => {
          sample.style.color = value;
          return getComputedStyle(sample).color;
        };
        const rgb = color => color.match(/[\d.]+/g).slice(0,3).map(Number);
        const lum = color => rgb(color).map(c=>c/255).map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4).reduce((sum,c,i)=>sum+c*[.2126,.7152,.0722][i],0);
        const contrast = (a,b) => {const x=lum(a), y=lum(b); return (Math.max(x,y)+.05)/(Math.min(x,y)+.05);};
        const brandStart = resolve('var(--wordmark-start)');
        const brandEnd = resolve('var(--wordmark-end)');
        const header = getComputedStyle(document.querySelector('.site-header')).backgroundColor;
        const surfaces = ['--bg','--hero-top','--surface','--surface-raised'].map(t=>resolve('var('+t+')'));
        const result = {
          sameAccent: title.color===accent.color && title.color===resolve('var(--accent)'),
          sameButton:primary.backgroundColor===miniSave.backgroundColor && primary.backgroundColor===resolve('var(--button)'),
          gradient:wordmark.backgroundImage.includes(brandStart) && wordmark.backgroundImage.includes(brandEnd) && wordmark.backgroundClip==='text',
          wordmarkContrast: Math.min(contrast(brandStart,header),contrast(brandEnd,header)),
          accentContrast: Math.min(...surfaces.map(bg=>contrast(title.color,bg))),
          buttonContrast:contrast(primary.color,primary.backgroundColor),
          hoverContrast:contrast(primary.color,resolve('var(--button-hover)'))
        };
        sample.remove();
        return result;
      });
      assert.ok(palette.sameAccent && palette.sameButton && palette.gradient, 'Inconsistent violet palette at '+width);
      assert.ok(palette.wordmarkContrast>=4.5, 'Wordmark contrast too low at '+width+': '+palette.wordmarkContrast);
      assert.ok(palette.accentContrast>=4.5, 'Accent contrast too low at '+width+': '+palette.accentContrast);
      assert.ok(palette.buttonContrast>=4.5 && palette.hoverContrast>=4.5,'Button contrast too low at '+width);
    }
    await assertUnifiedPalette();
    await assertSlogansFit();
    const story=page.locator('.hero #brand-story');
    assert.equal(await story.count(),1);
    assert.ok(await story.evaluate(el=>el.getBoundingClientRect().bottom<=document.querySelector('#features').getBoundingClientRect().top+1));
    assert.ok(await story.getByRole('heading',{name:'Every page. Remembered.'}).isVisible());
    assert.ok(await story.getByRole('link',{name:'The Second Battle of Mag Tuired'}).isVisible());
    assert.equal(await page.locator('.provider-tile').count(),3);
    assert.equal((await page.locator('#hero-title').innerText()).replace(/\s+/g,' ').trim(),'A simple yet powerful browser-native reader.');
    assert.equal(await page.locator('.hero-copy .product-brand span').innerText(),'Orna');
    assert.equal(await page.locator('.hero-copy .lede, .benefit-status').count(),0);
    const evernote=page.locator('.provider-tile img[src="/assets/evernote.svg"]');
    assert.equal(await evernote.count(),1);
    assert.ok(await evernote.evaluate(img=>img.complete&&img.naturalWidth>0));
    assert.equal(await page.locator('.provider-tile').first().locator('b').innerText(),'Orna Cloud');
    const providerFits=await page.locator('.visual-cloud').evaluate(el=>{const stack=el.querySelector('.provider-stack').getBoundingClientRect(), chip=el.querySelector('.visual-chip').getBoundingClientRect(), bounds=el.getBoundingClientRect();return stack.top>=bounds.top && stack.bottom<=chip.top && stack.left>=bounds.left && stack.right<=bounds.right;});
    assert.ok(providerFits,'Cloud options overlap at '+width);
    await page.getByRole('button',{name:'Switch to light mode'}).click();
    await assertUnifiedPalette();
    await assertSlogansFit();
    await page.getByRole('button',{name:'Switch to dark mode'}).click();
    async function assertStudioMark() {
      const mark=page.locator('.site-header .wordmark img');
      assert.ok(await mark.isVisible());
      assert.ok(await mark.evaluate(img=>img.complete && img.naturalWidth>0));
      assert.equal(await mark.getAttribute('src'),'/assets/swordlab.svg');
    }
    await assertStudioMark();
    const footerMark=page.locator('.footer .wordmark img');
    assert.ok(await footerMark.isVisible());
    assert.ok(await footerMark.evaluate(img=>img.complete && img.naturalWidth>0));
    async function assertNavigationFits() {
      const account = page.getByRole('link', {name:'Sign in', exact:true});
      await account.waitFor();
      assert.ok(await account.isVisible());
      assert.equal(await account.getAttribute('href'), '/account/');
      const signup=page.getByRole('link',{name:'Sign up',exact:true});
      assert.ok(await signup.isVisible());
      assert.equal(await signup.getAttribute('href'),'/account/?mode=signup');
      assert.equal(await page.locator('.site-header').getByRole('link',{name:'Contact'}).count(),0);
      const controls = await page.locator('.nav .wordmark, .nav .menu-toggle, .nav .nav-account, .nav .nav-download, .nav .nav-docs, .nav .theme-toggle').evaluateAll(elements => elements.map(element => {
        const rect = element.getBoundingClientRect();
        const shell = element.closest('.nav').getBoundingClientRect();
        return {label:element.textContent.trim() || element.getAttribute('aria-label'), fits:rect.left>=shell.left-1 && rect.right<=shell.right+1 && rect.top>=shell.top-1 && rect.bottom<=shell.bottom+1, rect:{left:rect.left,right:rect.right,top:rect.top,bottom:rect.bottom}};
      }));
      for (const control of controls) assert.ok(control.fits, 'Navigation clipped at '+width+': '+control.label);
      for (const [i,a] of controls.entries()) {
        for (const b of controls.slice(i+1)) {
          assert.ok(!(a.rect.left<b.rect.right-1 && a.rect.right>b.rect.left+1 && a.rect.top<b.rect.bottom-1 && a.rect.bottom>b.rect.top+1), 'Navigation overlap at '+width+': '+a.label+' / '+b.label);
        }
      }
      const layout=await page.locator('.site-header .nav').evaluate(shell=>{
        const brand=shell.querySelector('.wordmark').getBoundingClientRect();
        const menu=shell.querySelector('nav').getBoundingClientRect();
        return {overlap:brand.left<menu.right && brand.right>menu.left && brand.top<menu.bottom && brand.bottom>menu.top, stacked:menu.top>=brand.bottom-1};
      });
      assert.ok(!layout.overlap, 'Brand overlaps navigation at '+width);
      if(width<=600) assert.ok(layout.stacked, 'Expected two-row navigation at '+width);
    }
    await assertNavigationFits();
    assert.equal(await page.locator('.site-header').getByRole('link',{name:'Install',exact:true}).count(),0);
    assert.equal(await page.getByRole('link',{name:'Install Orna',exact:false}).getAttribute('href'),'/products/orna/download/');
    await page.getByRole('link',{name:'Explore Orna',exact:false}).click();
    assert.equal(new URL(page.url()).pathname,'/products/orna/');
    assert.ok(await page.locator('.site-header').getByRole('link',{name:'Documentation',exact:true}).isVisible());
    await page.goto(url+'/');
    await page.getByRole('button',{name:'Switch to light mode'}).click();
    await assertNavigationFits();
    await page.getByRole('button',{name:'Switch to dark mode'}).click();
    const toggle=page.getByRole('button',{name:'Products'});
    await toggle.click();
    const link=page.locator('#product-list a');
    assert.equal(await link.isVisible(),true);
    const box=await page.locator('#product-list').boundingBox();
    assert.ok(box.x>=0 && box.x+box.width<=width,'menu clipped at '+width);
    assert.equal(await toggle.getAttribute('aria-expanded'),'true');
    await page.keyboard.press('Escape');
    assert.equal(await link.isVisible(),false);
    assert.equal(await toggle.getAttribute('aria-expanded'),'false');
    await toggle.click();
    await link.click();
    assert.ok(page.url().endsWith('/products/orna/'));
    assert.equal(await page.title(),'Orna - SwordLab');
    await assertNavigationFits();
    await assertStudioMark();
    await page.getByRole('button',{name:'Switch to light mode'}).click();
    await assertNavigationFits();
    await page.getByRole('button',{name:'Switch to dark mode'}).click();
    await assertSlogansFit();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'overflow '+width);
    const downloadNav=page.locator('.site-header').getByRole('link',{name:'Install',exact:true});
    assert.ok(await downloadNav.isVisible());
    await downloadNav.click();
    assert.ok(page.url().endsWith('/products/orna/download/'));
    assert.equal(await downloadNav.getAttribute('aria-current'),'page');
    await page.locator('[data-crx-step="unsupported"]').waitFor();
    assert.equal(await page.locator('.download-card').count(),0);
    assert.equal(await page.locator('a[href^="/api/products/orna/download/"]').count(),0);
    assert.equal(await page.getByRole('link',{name:'Installation help',exact:false}).count(),0);
    assert.equal(await page.getByText('No developer mode',{exact:false}).count(),0);
    await assertNavigationFits();
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'download page overflow '+width);
    await page.screenshot({path:'artifacts/orna-download-'+width+'.png',fullPage:true});
    await page.locator('.site-header').getByRole('link',{name:'Documentation',exact:true}).click();
    await page.waitForURL('**/products/orna/documentation/',{waitUntil:'load'});
    await page.locator('#installation').waitFor({state:'visible'});
    assert.ok(await page.getByText('The page automatically detects your system and shows only the relevant instructions.',{exact:false}).isVisible());
    assert.equal(await page.getByText(/companion app|unpacked extension|developer mode|native host|legacy installer/i).count(),0);
    assert.ok(await page.getByText('Your browser checks for signed updates and installs them.',{exact:false}).isVisible());
    assert.ok(await page.getByText('Windows authorization file',{exact:true}).isVisible());
    assert.ok(await page.getByText('Download Profile',{exact:true}).isVisible());
    await assertNavigationFits();
    assert.ok(await page.getByRole('heading',{name:'Documentation',exact:true}).isVisible());
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'guide overflow '+width);
    assert.equal(await page.locator('.guide-toc a').count(),9);
    await page.locator('.guide-toc a[href="#cloud-sync"]').click();
    await page.waitForFunction(()=>document.querySelector('.guide-toc a[aria-current]')?.hash==='#cloud-sync');
    assert.ok(await page.locator('.guide-figure img').evaluateAll(images=>images.every(img=>img.complete&&img.naturalWidth>0)));
    await page.locator('.guide-faq details').first().locator('summary').click();
    assert.ok(await page.locator('.guide-faq details').first().getAttribute('open')!==null);
    if(width===1440||width===375||width===320){
      await page.goto(url+'/products/orna/documentation/');
      await page.screenshot({path:'artifacts/orna-documentation-dark-'+width+'.png',fullPage:true});
      await page.getByRole('button',{name:'Switch to light mode'}).click();
      await assertNavigationFits();
      await page.screenshot({path:'artifacts/orna-documentation-light-'+width+'.png',fullPage:true});
      await page.getByRole('button',{name:'Switch to dark mode'}).click();
    }
    await page.goto(url+'/');
    await toggle.click();
    await page.locator('#hero-title').click();
    assert.equal(await link.isVisible(),false);
    if (width===1440 || width===375 || width===320) {
      await page.screenshot({path:'artifacts/landing-'+width+'.png',fullPage:true});
      for (const id of ['features','privacy-first','cross-device','brand-story']) {
        await page.locator('#'+id).screenshot({path:'artifacts/'+id+'-'+width+'.png'});
      }
      await page.evaluate(()=>window.scrollTo(0,0));
      await toggle.click();
      await page.screenshot({path:'artifacts/products-'+width+'.png'});
      await page.keyboard.press('Escape');
      await page.getByRole('button',{name:'Switch to light mode'}).click();
      await assertSlogansFit();
      await page.screenshot({path:'artifacts/light-'+width+'.png',fullPage:true});
    }
    await page.goto(url+'/privacy/');
    await assertStudioMark();
    assert.ok(await page.getByRole('heading',{name:'Privacy Policy',exact:true}).isVisible());
    assert.equal(await root.getAttribute('data-theme'),width===1440||width===375||width===320?'light':'dark');
    // Exercise the account state machine against deterministic API fixtures.
    let registered=false, resendCount=0;
    const signupEmailFails=width===375;
    const inviteRequired=width===1440||width===375;
    const inviteCode='ABCDEFGHJKLMNPQRSTUVWXYZ';
    await page.route('**/api/account/config', route=>route.fulfill({json:{accountAvailable:true,registrationAvailable:true,turnstileSiteKey:'test-site',inviteRequired}}));
    await page.route('**/api/auth/get-session', route=>route.fulfill({json:null}));
    await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit', route=>route.fulfill({contentType:'application/javascript',body:'window.turnstile={render:(_,opts)=>{window.challengeOptions=opts;opts.callback("test-token");return 1},remove:()=>{},reset:()=>{}};'}));
    await page.route('**/api/auth/sign-up/email', async route=>{
      assert.equal(route.request().postDataJSON().email,'reader@example.test');
      assert.equal(route.request().postDataJSON().turnstileToken,'test-token');
      assert.equal(route.request().postDataJSON().inviteCode,inviteRequired?inviteCode:undefined);
      registered=true;await route.fulfill(signupEmailFails?{status:503,json:{error:'email_unavailable'}}:{json:{status:'check_email'}});
    });
    await page.route('**/api/auth/send-verification-email', async route=>{
      assert.equal(route.request().postDataJSON().email,'reader@example.test');
      resendCount++;await route.fulfill(resendCount===1?{status:503,json:{error:'email_unavailable'}}:{json:{status:'check_email'}});
    });
    await page.goto(url+'/account/');
    await assertStudioMark();
    await page.getByRole('button',{name:'Sign in',exact:true}).waitFor();
    assert.ok(!await page.locator('#password-hint').isVisible());
    await page.getByLabel('Password',{exact:true}).fill('short');
    await page.getByLabel('Email',{exact:true}).focus();
    assert.ok(!await page.locator('#password-hint').isVisible());
    assert.ok(!await page.getByRole('button',{name:'Resend verification email'}).isVisible());
    await page.goto(url+'/account/?mode=signup');
    await page.getByRole('heading',{name:'Sign up',exact:true}).waitFor();
    await page.getByLabel('Display name').fill('Reader');
    await page.getByLabel('Email',{exact:true}).fill('reader@example.test');
    const password=page.getByLabel('Password',{exact:true});
    assert.ok(!await page.locator('#password-hint').isVisible());
    await password.fill('short');
    await page.getByLabel('Email',{exact:true}).focus();
    assert.ok(await page.locator('#password-hint').isVisible());
    assert.equal(await page.locator('#password-hint').getAttribute('data-tone'),'error');
    assert.equal(await password.getAttribute('aria-invalid'),'true');
    await password.fill('test-password-123');
    assert.ok(!await page.locator('#password-hint').isVisible());
    assert.equal(await password.getAttribute('aria-invalid'),null);
    assert.equal(await password.getAttribute('aria-describedby'),null);
    await page.waitForFunction(()=>!!window.challengeOptions);
    assert.equal(await page.locator('#invite-label').isVisible(),inviteRequired);
    if(inviteRequired){
      assert.ok(await page.getByRole('button',{name:'Create account'}).isDisabled());
      await page.getByLabel('Invitation code').fill(inviteCode.toLowerCase());
    }
    await page.evaluate(()=>window.challengeOptions['expired-callback']());
    assert.ok(await page.getByRole('button',{name:'Create account'}).isDisabled());
    await page.evaluate(()=>window.challengeOptions.callback('test-token'));
    assert.ok(await page.getByRole('button',{name:'Create account'}).isEnabled());
    if(width===1440||width===375)await page.screenshot({path:'artifacts/signup-'+width+'.png'});
    await page.getByRole('button',{name:'Create account'}).click();
    await page.getByRole('heading',{name:'Check your inbox'}).waitFor();
    assert.ok(registered);
    assert.equal(await page.locator('#verification-address').innerText(),'Check reader@example.test for your verification link. It expires in one hour.');
    if(signupEmailFails){
      await page.getByText('Email delivery is temporarily unavailable. Use Resend to request a new link.',{exact:true}).waitFor();
      assert.equal(await page.locator('#account-message').getAttribute('data-tone'),'error');
    }
    assert.equal(await page.locator('#verification-address strong').innerText(),'reader@example.test');
    assert.ok(!await page.locator('#account-intro').isVisible());
    assert.ok(await page.getByText("Can't find it? Check your spam folder.",{exact:true}).isVisible());
    assert.ok(!await page.getByLabel('Email',{exact:true}).isVisible());
    const resend=page.getByRole('button',{name:'Resend verification email'});
    const style=await resend.evaluate(el=>({primary:el.classList.contains('primary'),bg:getComputedStyle(el).backgroundColor,width:el.getBoundingClientRect().width,parent:el.parentElement.getBoundingClientRect().width}));
    assert.ok(style.primary);
    assert.ok(Math.abs(style.width-style.parent)<2);
    assert.equal(style.bg, await page.locator('#account-form .primary').evaluate(el=>getComputedStyle(el).backgroundColor));
    await resend.click();
    await page.getByText('Email delivery is temporarily unavailable. Please try again later.',{exact:true}).waitFor();
    assert.equal(await page.locator('#account-message').getAttribute('data-tone'),'error');
    assert.equal(resendCount,1);
    await resend.click();
    await page.getByText('Verification link requested.',{exact:false}).waitFor();
    assert.equal(await page.locator('#account-message').getAttribute('data-tone'),'success');
    assert.equal(resendCount,2);
    if(width===1440||width===375)await page.screenshot({path:'artifacts/verification-'+width+'.png'});
    await page.getByRole('button',{name:'Sign in',exact:true}).click();
    assert.ok(await page.getByRole('heading',{name:'Sign in',exact:true}).isVisible());
    assert.ok(await page.locator('#account-intro').isVisible());
    assert.ok(!await page.getByRole('button',{name:'Resend verification email'}).isVisible());
    assert.ok(!await page.locator('#password-hint').isVisible());
    assert.equal(await page.getByLabel('Email',{exact:true}).inputValue(),'reader@example.test');
    await page.unroute('**/api/account/config');
    await page.route('**/api/account/config',route=>route.fulfill({json:{accountAvailable:false,registrationAvailable:false,turnstileSiteKey:null}}));
    await page.goto(url+'/account/?mode=signup');
    await page.getByText('The account service is currently unavailable.',{exact:false}).waitFor();
    assert.ok(await page.getByRole('button',{name:'Create account'}).isDisabled());
    assert.ok(await page.getByRole('button',{name:'Sign in',exact:true}).isVisible());
    assert.ok(!await page.getByRole('button',{name:'Resend verification email'}).isVisible());
    if(width===1440||width===375||width===320){
      let signedIn=false, syncMode='off', updates=0, localPDF=false, onlinePDF=false, preference='source', failNext=false, holdNext=null;
      await page.unroute('**/api/account/config');
      await page.route('**/api/account/config',route=>route.fulfill({json:{accountAvailable:true,registrationAvailable:true,turnstileSiteKey:'test-site'}}));
      await page.unroute('**/api/auth/get-session');
      await page.route('**/api/auth/get-session',route=>route.fulfill({json:signedIn?{user:{id:'reader',name:'Reader',email:'reader@example.test',emailVerified:true}}:null}));
      let freePlan=false;
      const providers=[{mode:'off',available:true},{mode:'orna_cloud',available:true},{mode:'google_drive',available:false},{mode:'evernote',available:false}];
      await page.route('**/api/products/orna/settings',async route=>{
        if(!signedIn){await route.fulfill({status:401,json:{error:'sign_in_required'}});return;}
        if(route.request().method()==='POST'){
          const hold=holdNext;holdNext=null;if(hold)await hold;
          if(failNext){failNext=false;await route.fulfill({status:503,json:{error:'unavailable'}});return;}
          const data=route.request().postDataJSON();if(data.sync_mode==='off'){assert.equal(data.confirm_disable,true);assert.equal(data.expected_updated_at,100);}syncMode=data.sync_mode;localPDF=data.sync_local_pdfs;onlinePDF=data.store_online_pdfs;preference=data.online_pdf_preference;updates++;
        }
        await route.fulfill({json:{user_id:'reader',sync_mode:syncMode,sync_local_pdfs:localPDF,store_online_pdfs:onlinePDF,online_pdf_preference:preference,updated_at:100,providers:providers.map(p=>({...p,available:p.available&&(!freePlan||p.mode==='off')}))}});
      });
      await page.goto(url+'/console/orna/');
      await page.waitForURL('**/account/?product=orna');
      await page.getByRole('button',{name:'Sign in',exact:true}).waitFor();
      signedIn=true;
      for(const path of ['/','/products/orna/','/products/orna/download/']){
        await page.goto(url+path);
        const profile=page.getByRole('link',{name:'Account: Reader',exact:true});
        await profile.waitFor();
        assert.equal(await profile.getAttribute('href'),'/account/?view=profile');
        assert.equal(await page.getByRole('link',{name:'Console',exact:true}).getAttribute('href'),'/console/');
        assert.equal(await page.getByRole('link',{name:'Sign in',exact:true}).count(),0);
        assert.equal(await page.getByRole('link',{name:'Sign up',exact:true}).count(),0);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      }
      await page.getByRole('link',{name:'Console',exact:true}).click();
      await page.waitForURL('**/console/');
      await page.goto(url+'/');
      await page.getByRole('link',{name:'Account: Reader',exact:true}).click();
      await page.waitForURL('**/account/?view=profile');
      await page.getByRole('heading',{name:'Profile',exact:true}).waitFor();
      assert.equal(await page.locator('#profile-name').innerText(),'Reader');
      assert.equal(await page.locator('#profile-email').innerText(),'reader@example.test');
      assert.equal(await page.locator('#profile-name-input').isVisible(),false);
      assert.equal(await page.getByRole('button',{name:'Save changes'}).count(),0);
      let patches=[],passwordChanges=[],failName=false;
      await page.route('**/api/auth/update-user',async route=>{
        const patch=route.request().postDataJSON();patches.push(patch);
        await route.fulfill(failName?{status:503,json:{error:'unavailable'}}:{json:{status:true}});
      });
      await page.route('**/api/auth/change-password',async route=>{passwordChanges.push(route.request().postDataJSON());await route.fulfill({json:{status:true}});});
      await page.getByRole('button',{name:'Edit username'}).click();
      await page.getByRole('textbox',{name:'Username',exact:true}).fill('New Reader');
      await page.getByRole('textbox',{name:'Username',exact:true}).press('Enter');
      await page.waitForFunction(()=>document.querySelector('#profile-name').textContent==='New Reader');
      assert.deepEqual(patches.at(-1),{name:'New Reader'});
      await page.getByRole('button',{name:'Edit username'}).click();
      await page.getByRole('textbox',{name:'Username',exact:true}).fill('Discarded');
      await page.getByRole('textbox',{name:'Username',exact:true}).press('Escape');
      assert.equal(await page.locator('#profile-name').innerText(),'New Reader');
      failName=true;
      await page.getByRole('button',{name:'Edit username'}).click();
      await page.getByRole('textbox',{name:'Username',exact:true}).fill('Failed name');
      await page.getByRole('button',{name:'Confirm username'}).click();
      await page.getByText('Unable to update your username. Try again.').waitFor();
      await page.getByRole('button',{name:'Cancel editing'}).click();
      assert.equal(await page.locator('#profile-name').innerText(),'New Reader');
      failName=false;
      const png=await page.evaluate(()=>{const c=document.createElement('canvas');c.width=32;c.height=32;const x=c.getContext('2d');x.fillStyle='#7541bb';x.fillRect(0,0,32,32);return c.toDataURL().split(',')[1];});
      await page.locator('#profile-file').setInputFiles({name:'avatar.png',mimeType:'image/png',buffer:Buffer.from(png,'base64')});
      await page.locator('#profile-image').waitFor({state:'visible'});
      assert.match(patches.at(-1).image,/^data:image\/jpeg;base64,/);
      await page.getByRole('button',{name:'Remove',exact:true}).click();
      await page.locator('#profile-image').waitFor({state:'hidden'});
      assert.deepEqual(patches.at(-1),{image:null});
      await page.getByRole('button',{name:'Change password',exact:true}).click();
      await page.getByLabel('Current password',{exact:true}).fill('old-password-123');
      await page.getByLabel('New password',{exact:true}).fill('new-password-123');
      await page.getByLabel('Confirm new password',{exact:true}).fill('new-password-123');
      await page.getByRole('button',{name:'Update password',exact:true}).click();
      await page.getByText('Password updated.',{exact:true}).waitFor();
      assert.deepEqual(passwordChanges.at(-1),{currentPassword:'old-password-123',newPassword:'new-password-123'});
      await page.locator('#account-message').waitFor({state:'hidden',timeout:6000});
      assert.equal(await page.locator('#account-message').textContent(),'');
      for(const theme of ['light','dark']){
        await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        await page.locator('.account-card').screenshot({path:'artifacts/profile-'+theme+'-'+width+'.png'});
      }
      await page.unroute('**/api/auth/update-user');
      await page.unroute('**/api/auth/change-password');
      await page.goto(url+'/');
      await page.getByRole('link',{name:'Account: Reader',exact:true}).waitFor();
      signedIn=false;
      await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
      await page.getByRole('link',{name:'Sign in',exact:true}).waitFor();
      assert.equal(await page.getByRole('link',{name:'Account: Reader',exact:true}).count(),0);
      signedIn=true;
      await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
      await page.getByRole('link',{name:'Account: Reader',exact:true}).waitFor();
      const extensionId='a'.repeat(32);
      const authQuery=new URLSearchParams({client_id:extensionId,redirect_uri:'https://'+extensionId+'.chromiumapp.org/swordlab',state:'s'.repeat(43),code_challenge:'c'.repeat(43),code_challenge_method:'S256'});
      let authorizationCode='account_unavailable';
      await page.route('**/api/account/authorize',route=>route.fulfill({status:authorizationCode==='account_unavailable'?503:400,json:{error:authorizationCode}}));
      await page.goto(url+'/account/?'+authQuery);
      await page.getByRole('heading',{name:'Your account'}).waitFor();
      assert.equal(await page.locator('#account-intro').innerText(),'Continue with SwordLab in Orna.');
      assert.ok(await page.getByRole('heading',{name:'Connect to Orna'}).isVisible());
      assert.equal(await page.locator('#account-profile').innerText(),'Reader · reader@example.test');
      assert.ok(await page.getByText('Use your SwordLab account with Orna. Your reading stays private and under your control.',{exact:true}).isVisible());
      assert.equal(await page.getByText('During development',{exact:false}).count(),0);
      const buttons=await page.locator('#signed-in').evaluate(el=>{
        const a=el.querySelector('#authorize').getBoundingClientRect(),b=el.querySelector('#signout').getBoundingClientRect(),p=el.querySelector('.account-identity').getBoundingClientRect();
        return {aligned:Math.abs(a.left-b.left)<1&&Math.abs(a.width-b.width)<1&&Math.abs(a.width-p.width)<1,stacked:a.bottom<b.top};
      });
      assert.ok(buttons.aligned&&buttons.stacked);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await page.evaluate(()=>document.documentElement.dataset.theme='light');
      await page.locator('.account-card').screenshot({path:'artifacts/orna-consent-light-'+width+'.png'});
      await page.evaluate(()=>document.documentElement.dataset.theme='dark');
      await page.locator('.account-card').screenshot({path:'artifacts/orna-consent-dark-'+width+'.png'});
      await page.getByRole('button',{name:'Continue to Orna'}).click();
      const errorMessage=page.locator('#account-message');
      await errorMessage.waitFor();
      assert.match(await errorMessage.innerText(),/The account service is temporarily unavailable/);
      assert.equal(await errorMessage.getAttribute('data-tone'),'error');
      const errorColor=()=>errorMessage.evaluate(el=>getComputedStyle(el).color);
      for(const [theme,color] of [['dark','rgb(255, 169, 169)'],['light','rgb(166, 28, 47)']]){
        await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
        assert.equal(await errorColor(),color);
      }
      authorizationCode='invalid_request';
      await page.getByRole('button',{name:'Continue to Orna'}).click();
      await page.getByText('Invalid Orna sign-in request.',{exact:false}).waitFor();
      assert.equal(await errorMessage.getAttribute('data-tone'),'error');
      await page.unroute('**/api/account/authorize');
      await page.goto(url+'/account/');
      await page.waitForURL('**/console/');
      await page.getByRole('heading',{name:'Product List'}).waitFor();
      await page.getByRole('link',{name:'Account: Reader',exact:true}).click();
      await page.getByRole('heading',{name:'Profile',exact:true}).waitFor();
      assert.equal(await page.getByRole('heading',{name:'Cloud Sync'}).count(),0);
      await page.getByRole('link',{name:'Console',exact:true}).click();
      await page.getByRole('heading',{name:'Product List'}).waitFor();
      await page.screenshot({path:'artifacts/product-console-'+width+'.png',fullPage:true});
      await page.getByRole('link',{name:'Manage Orna'}).click();
      await page.waitForURL('**/console/orna/');
      await page.getByRole('heading',{name:'Cloud Sync'}).waitFor();
      assert.ok(await page.locator('input[value=off]').isChecked());
      assert.ok(await page.locator('input[value=google_drive]').isDisabled());
      assert.ok(await page.locator('input[value=evernote]').isDisabled());
      freePlan=true;
      await page.reload();
      await page.locator('input[value=off]').waitFor({state:'visible'});
      assert.ok(await page.locator('input[value=off]').isChecked());
      assert.ok(await page.locator('input[value=orna_cloud]').isDisabled());
      assert.ok(await page.locator('input[value=google_drive]').isDisabled());
      assert.ok(await page.locator('input[value=evernote]').isDisabled());
      await page.locator('input[value=orna_cloud]').evaluate(input=>{
        input.checked=true;input.dispatchEvent(new Event('change',{bubbles:true}));
      });
      assert.ok(await page.locator('input[value=off]').isChecked());
      assert.equal(await page.getByRole('dialog',{name:'Enable Orna Cloud?'}).count(),0);
      assert.equal(updates,0);
      freePlan=false;
      await page.reload();
      await page.locator('input[value=off]').waitFor({state:'visible'});
      assert.ok(await page.locator('input[value=orna_cloud]').isEnabled());

      assert.equal(await page.getByRole('button',{name:'Save changes'}).count(),0);
      assert.equal(await page.getByText('PDF file uploads require a compatible Orna extension.',{exact:false}).count(),0);
      assert.equal(await page.locator('.settings-nav-label').count(),0);
      const local=page.getByRole('switch',{name:'Sync local PDFs'}),online=page.getByRole('switch',{name:'Store online PDFs'});
      assert.ok(await local.isDisabled()&&await online.isDisabled());
      assert.ok(await page.getByRole('navigation',{name:'Orna settings'}).getByText('Cloud Sync').isVisible());
      const rows=await page.locator('.sync-option').evaluateAll(els=>els.map(el=>el.getBoundingClientRect().top));
      assert.ok(rows.every((y,i)=>i===0||y>rows[i-1]));
      let release;holdNext=new Promise(resolve=>{release=resolve;});
      const firstPost=page.waitForRequest(req=>req.url().endsWith('/api/products/orna/settings')&&req.method()==='POST');
      await page.locator('input[value=orna_cloud]').click();
      await page.getByRole('dialog',{name:'Enable Orna Cloud?'}).waitFor();
      assert.equal(updates,0);
      await page.getByRole('button',{name:'Cancel',exact:true}).click();
      assert.ok(await page.locator('input[value=off]').isChecked());
      await page.locator('input[value=orna_cloud]').click();
      await page.getByRole('button',{name:'Enable Orna Cloud',exact:true}).click();
      await firstPost;
      assert.ok(await local.isEnabled()&&await online.isEnabled());
      await local.check();await online.check();
      release();
      await page.getByText('Changes saved.',{exact:true}).waitFor();
      assert.equal(updates,2);
      assert.ok(localPDF&&onlinePDF);
      failNext=true;
      await online.uncheck();
      await page.getByText('Unable to save settings.',{exact:false}).waitFor();
      assert.ok(!await online.isChecked());
      assert.ok(onlinePDF);
      await page.getByRole('button',{name:'Retry'}).click();
      await page.getByText('Changes saved.',{exact:true}).waitFor();
      assert.equal(onlinePDF,false);
      await online.check();
      await page.getByText('Changes saved.',{exact:true}).waitFor();
      assert.equal(onlinePDF,true);
      const preferred=page.getByRole('combobox',{name:'Preferred PDF URL'});
      assert.equal(await preferred.inputValue(),'source');
      await preferred.selectOption('cloud');
      await page.getByText('Changes saved.',{exact:true}).waitFor();
      assert.equal(preference,'cloud');
      await page.reload();
      await page.getByRole('heading',{name:'Cloud Sync'}).waitFor();
      assert.ok(await page.locator('input[value=orna_cloud]').isChecked());
      assert.ok(await local.isChecked()&&await online.isChecked());
      assert.equal(await preferred.inputValue(),'cloud');
      await page.screenshot({path:'artifacts/orna-settings-'+width+'.png',fullPage:true});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      await page.locator('input[value=off]').click();
      const disableDialog=page.getByRole('dialog',{name:'Disable Cloud Sync?'});
      await disableDialog.waitFor();
      assert.match(await disableDialog.innerText(),/cloud and local data will be retained/i);
      await disableDialog.getByRole('button',{name:'Cancel'}).click();
      assert.ok(await page.locator('input[value=orna_cloud]').isChecked());
      await page.locator('input[value=off]').click();
      await disableDialog.getByRole('button',{name:'Disable Cloud Sync',exact:true}).click();
      await page.getByText('Changes saved.',{exact:true}).waitFor();
      assert.equal(syncMode,'off');
      await page.locator('#sync-message').waitFor({state:'hidden',timeout:5000});
      await page.getByRole('link',{name:'All products'}).click();
      await page.getByRole('heading',{name:'Product List'}).waitFor();
      // Wait for the signed-in session to finish loading before expiring it.
      await page.locator('#console-products').waitFor({state:'visible'});
      signedIn=false;
      // The reloaded console can immediately redirect; observe the final URL
      // instead of waiting for a load event on the intermediate document.
      await Promise.all([
        page.waitForURL('**/account/'),
        page.evaluate(()=>{setTimeout(()=>location.reload(),0);}),
      ]);
    }
    assert.equal(errors.length,0);
    await page.close();
    console.log('Browser passed:',width);
  }
  await testSiteLocales(browser,url);
  await testInvitations(browser,url);
  await testWaitlistAdmin(browser,url);
  await testOrnaAdmission(browser,url);
  await testPublicBilling(browser,url);
  await testLiveBilling(browser,url);
  await testBillingStateMatrix(browser,url);
  await testConsoleLayout(browser,url);
  await testCloudExport(browser,url);
  await testCrxWizard(browser,url);
  await testCrxAdmission(browser,url);
  await testPaddleCheckout(browser);
  await testPaddleManagement(browser);
} finally {
  if(browser) await browser.close();
  server.kill();
}
