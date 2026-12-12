import assert from 'node:assert/strict';
export async function testWaitlistPublic(browser,url){
 const token='a'.repeat(43),email='reader@example.test';
 const locales=[
  ['en-US','Join the waitlist','You’re on the waitlist','Early Access'],
  ['zh-CN','加入候补名单','申请已提交','抢先体验'],
  ['zh-TW','加入候補名單','申請已送出','搶先體驗'],
  ['ja-JP','順番待ちに登録','登録を受け付けました','先行アクセス']
 ];
 for(const [locale,joinTitle,doneTitle,navTitle] of locales){
  const page=await browser.newPage({locale,viewport:{width:locale==='en-US'?1440:375,height:900},colorScheme:locale==='en-US'?'light':'dark'});
  try{
   const errors=[],calls=[];
   page.on('pageerror',e=>errors.push(e.message));
   await page.route('**/api/account/config',r=>r.fulfill({json:{accountAvailable:true,registrationAvailable:true,inviteRequired:false,registrationMode:'waitlist',turnstileSiteKey:'test'}}));
   await page.route('**/api/auth/get-session',r=>r.fulfill({json:null}));
   await page.route('https://challenges.cloudflare.com/**',r=>r.fulfill({contentType:'application/javascript',body:'window.turnstile={render:(_,o)=>{o.callback("challenge");return 1;},remove(){},reset(){}};'}));
   await page.route('**/api/account/waitlist/invitation',r=>{
    const input=r.request().postDataJSON();
    return r.fulfill(input.token===token?{json:{email}}:{status:403,json:{error:'waitlist_required'}});
   });
   await page.route('**/api/account/waitlist',r=>{
    calls.push(r.request().postDataJSON());
    return r.fulfill({json:{ok:true}});
   });
   await page.route('**/api/auth/sign-up/email',r=>{
    calls.push(r.request().postDataJSON());
    return r.fulfill({json:{status:'check_email'}});
   });
   await page.goto(url+'/products/orna/');
   const entry=page.getByRole('link',{name:navTitle,exact:true});
   await entry.waitFor();
   assert.equal(await entry.getAttribute('href'),'/account/?mode=waitlist');
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   await entry.click();
   await page.getByRole('heading',{name:joinTitle,exact:true}).waitFor();
   assert.equal(await page.locator('#password-label').isVisible(),false);
   assert.equal(await page.locator('#name-label').isVisible(),false);
   assert.equal(await page.locator('#invite-label').isVisible(),false);
   await page.locator('[name=email]').fill(email);
   await page.screenshot({path:'artifacts/waitlist-apply-'+locale+'.png',fullPage:true});
   await page.locator('#account-form button[type=submit]').click();
   await page.getByRole('heading',{name:doneTitle,exact:true}).waitFor();
   assert.deepEqual(calls,[{email,turnstileToken:'challenge'}]);
   await page.screenshot({path:'artifacts/waitlist-joined-'+locale+'.png',fullPage:true});
   await page.goto(url+'/account/#waitlist='+token);
   await page.locator('#name-label').waitFor({state:'visible'});
   assert.equal(new URL(page.url()).hash,'');
   assert.equal(await page.locator('[name=email]').inputValue(),email);
   assert.equal(await page.locator('[name=email]').getAttribute('readonly'),'');
   assert.equal(await page.locator('#invite-label').isVisible(),false);
   await page.locator('[name=name]').fill('Reader');
   await page.locator('[name=password]').fill('waitlist-password-123');
   await page.screenshot({path:'artifacts/waitlist-signup-'+locale+'.png',fullPage:true});
   await page.locator('#account-form button[type=submit]').click();
   await page.locator('#verification-panel').waitFor({state:'visible'});
   assert.deepEqual(calls.at(-1),{name:'Reader',email,password:'waitlist-password-123',turnstileToken:'challenge',waitlistToken:token});
   await page.goto(url+'/account/#waitlist=invalid');
   await page.getByRole('heading',{name:joinTitle,exact:true}).waitFor();
   assert.equal(new URL(page.url()).hash,'');
   assert.ok(await page.locator('#account-message').isVisible());
   assert.equal(await page.locator('#password-label').isVisible(),false);
   assert.deepEqual(errors,[]);
  }finally{await page.close();}
 }
}
