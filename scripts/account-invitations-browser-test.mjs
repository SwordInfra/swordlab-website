import assert from 'node:assert/strict';
export async function testInvitations(browser,url){
 const page=await browser.newPage({locale:'zh-CN',colorScheme:'light'});
 try{
  const errors=[],code='ABCDEFGHJKLMNPQRSTUVWXYZ';
  page.on('pageerror',e=>errors.push(e.message));
  let issued=false,revoked=false,registered=false,testIssued=false;
  await page.route('**/api/account/config',route=>route.fulfill({json:{accountAvailable:true,registrationAvailable:true,inviteRequired:true,turnstileSiteKey:'test-site'}}));
  await page.route('**/api/auth/get-session',route=>route.fulfill({json:null}));
  await page.route('https://challenges.cloudflare.com/**',route=>route.fulfill({contentType:'application/javascript',body:'window.turnstile={render:(_,o)=>{o.callback("token");return 1;},remove(){},reset(){}};'}));
  await page.route('**/api/auth/sign-up/email',route=>{
   assert.equal(route.request().postDataJSON().inviteCode,code);
   registered=true;return route.fulfill({json:{status:'check_email'}});
  });
  await page.route('**/admin/api/account/invitations**',route=>{
   if(route.request().method()==='POST'){
    const b=route.request().postDataJSON();
    if(b.test===true){assert.deepEqual(b,{test:true});testIssued=true;return route.fulfill({status:201,json:{id:'test-invite',code,expires_at:null,test:true}});}
    if(b.days===7){issued=true;return route.fulfill({status:201,json:{id:'invite',code,expires_at:Date.now()+604800000}});}
    assert.equal(b.revoke,'invite');revoked=true;return route.fulfill({json:{ok:true}});
   }
   return route.fulfill({json:{invitations:[...(issued?[{id:'invite',test:false,status:revoked?'revoked':'available',created_at:Date.now(),expires_at:Date.now()+604800000}]:[]),...(testIssued?[{id:'test-invite',test:true,status:'available',created_at:Date.now(),expires_at:null}]:[])],total:Number(issued)+Number(testIssued),limit:50,page:1}});
  });
  await page.goto(url+'/account/?mode=signup');
  await page.locator('#invite-label').waitFor({state:'visible'});
  assert.equal(await page.locator('#invite-label input').getAttribute('required'),'');
  assert.match(await page.locator('#invite-label').textContent(),/邀请码/);
  await page.locator('[name=name]').fill('Reader');
  await page.locator('[name=email]').fill('reader@example.test');
  await page.locator('[name=password]').fill('invite-fixture-password');
  assert.equal(await page.locator('#account-form button[type=submit]').isDisabled(),true);
  await page.locator('[name=inviteCode]').fill(code.toLowerCase());
  await page.locator('#account-form button[type=submit]').click();
  await page.locator('#verification-panel').waitFor({state:'visible'});
  assert.equal(registered,true);
  await page.locator('#verification-signin').click();
  assert.equal(await page.locator('#invite-label').isVisible(),false);
  await page.goto(url+'/admin/account/invitations/');
  await page.getByRole('button',{name:'生成邀请码',exact:true}).click();
  await page.locator('#invite-result').waitFor({state:'visible'});
  assert.equal(await page.locator('#invite-code').textContent(),code);
  await page.getByRole('button',{name:'撤销',exact:true}).waitFor();
  page.once('dialog',d=>d.accept());
  await page.getByRole('button',{name:'撤销',exact:true}).click();
  await page.locator('[data-state=revoked]').waitFor();
  assert.equal(revoked,true);
  await page.locator('#invite-create select[name=type]').selectOption('test');
  assert.equal(await page.locator('#invite-days').isVisible(),false);
  assert.equal(await page.locator('#invite-test-hint').isVisible(),true);
  await page.getByRole('button',{name:'生成邀请码',exact:true}).click();
  await page.getByRole('cell',{name:'永久有效',exact:true}).waitFor();
  assert.equal(testIssued,true);
  assert.equal(await page.getByRole('cell',{name:'测试',exact:true}).count(),1);
  await page.locator('#invite-create select[name=type]').selectOption('normal');
  assert.equal(await page.locator('#invite-days').isVisible(),true);
  assert.deepEqual(errors,[]);
 }finally{await page.close();}
}
