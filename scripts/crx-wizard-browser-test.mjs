import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {windowsAuthorizationFile,ORNA_CRX_ID} from '../public/assets/orna-crx-install.js';

const id=ORNA_CRX_ID,version='0.0.64',hash='b'.repeat(64);
const release={id,version,url:'https://assets.swordlab.dev/orna/crx/releases/'+hash+'/Orna-'+version+'.crx'};
const endpoint='**/api/products/orna/install/crx';
const ua='Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36';
export async function testCrxWizard(browser,url){
 for(const [kind,platform,width] of ['edge','chrome'].flatMap(kind=>[['macos',1440],['macos',375],['windows',1440],['windows',375]].map(([platform,width])=>[kind,platform,width]))){
  const isWindows=platform==='windows',chrome=kind==='chrome';
  const browserName=chrome?'Google Chrome':'Microsoft Edge';
  const releaseEndpoint=endpoint+(chrome?'/chrome':'');
  const installUrl=chrome?'/products/orna/download/chrome/package.crx':release.url;
  const metadata=chrome?{...release,install_url:installUrl}:release;
  const page=await browser.newPage({viewport:{width,height:900},userAgent:(isWindows?ua.replace('Macintosh; Intel Mac OS X 10_15_7','Windows NT 10.0; Win64; x64'):ua)+(chrome?'':' Edg/158.0.0.0'),colorScheme:'dark',acceptDownloads:true});
  let profileFailed=true,available=true,profileCalls=0,packageCalls=0,legacyCalls=0;
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/products/orna/download/**',r=>{legacyCalls++;return r.fulfill({status:500});});
  await page.route(releaseEndpoint,r=>available?r.fulfill({json:metadata}):r.fulfill({status:503}));
  await page.route(releaseEndpoint+'/windows',r=>available?r.fulfill({json:{...metadata,account:'a'.repeat(32),...(chrome?{browser:kind}:{})}}):r.fulfill({status:503}));
  const authorization=windowsAuthorizationFile({id,account:'a'.repeat(32),browser:kind},'apply');
  await page.route(releaseEndpoint+'/windows/authorize.cmd',r=>{profileCalls++;return profileFailed?r.fulfill({status:503}):r.fulfill({status:200,headers:{'content-type':'application/octet-stream','content-disposition':'attachment; filename="Orna-authorize.cmd"'},body:authorization});});
  const directProfile='https://'+'a'.repeat(32)+'.r2.cloudflarestorage.com/swordlab-downloads/orna/crx/profiles/Orna-'+kind+'.mobileconfig?X-Amz-Expires=600&X-Amz-Signature='+'b'.repeat(64);
  await page.route(endpoint+'/profile/'+kind,r=>{profileCalls++;return profileFailed?r.fulfill({status:503}):r.fulfill({json:{url:directProfile}});});
  await page.route(directProfile,r=>r.fulfill({status:200,headers:{'content-type':'application/x-apple-aspen-config','content-disposition':'attachment; filename=Orna-'+kind+'.mobileconfig'},body:'test profile'}));
  await page.route(chrome?'**'+installUrl:release.url,r=>{
   packageCalls++;
   assert.equal(new URL(r.request().headers().referer).pathname,'/products/orna/download/');
   assert.equal(new URL(r.request().headers().referer).search,'');
   return r.fulfill({status:200,headers:{'content-type':'application/x-chrome-extension','content-disposition':'attachment; filename=Orna-0.0.64.crx'},body:'test CRX'});
  });
  await page.addInitScript(({kind,id,version,platform})=>{
   Object.defineProperty(navigator,'userAgentData',{value:{platform:platform==='windows'?'Windows':'macOS',mobile:false}});
   window.chrome??={};
   window.ornaReply=JSON.parse(sessionStorage.getItem("crx-test-reply")||"null");window.ornaCalls=[];window.ornaOpenReply={opened:true};
   window.chrome.runtime={sendMessage(target,msg,cb){window.ornaCalls.push({target,msg});cb(['orna-crx-open-library','orna-crx-open-update'].includes(msg.type)?window.ornaOpenReply:window.ornaReply);}};
   window.setOrnaReply=(overrides={})=>window.ornaReply={ready:true,id,channel:'crx',browser:kind,version,...overrides};
  },{kind,id,version,platform});
  const step=name=>page.locator('[data-crx-step="'+name+'"]');
  const confirmPolicy=async()=>{
   await step('policy').waitFor();
   assert.equal(await page.locator('#crx-install-link').getAttribute('href'),null);
   assert.equal(await step('policy').locator('[data-crx-go=install]').count(),1);
   if(isWindows){
    assert.ok(await step('policy').locator('p.crx-macos-only').isHidden());
    assert.ok(await step('policy').getByText(kind+'://policy',{exact:true}).isVisible());
    assert.ok(await step('policy').getByText('ExtensionInstallSources',{exact:true}).isVisible());
    assert.ok(await step('policy').getByText('ExtensionInstallAllowlist',{exact:true}).isVisible());
   }else{
    assert.ok(await step('policy').getByRole('heading',{name:'Restart browser'}).isVisible());
    assert.ok(await step('policy').getByText('Press Command + Q (⌘Q) to quit '+browserName+' completely, then reopen the browser to apply the authorization.',{exact:true}).isVisible());
    assert.equal(await step('policy').locator('a[href^="microsoft-edge:"]').count(),0);
    assert.equal(await step('policy').locator('button:visible').count(),2);
    const primary=step('policy').getByRole('button',{name:'Continue after restart'});
    assert.ok(await primary.isVisible());
    assert.equal(await primary.evaluate(el=>getComputedStyle(el).backgroundColor),await step('download').locator('#crx-download-profile').evaluate(el=>getComputedStyle(el).backgroundColor));
    assert.ok(await step('policy').getByText(kind+'://policy',{exact:true}).isHidden());
    assert.equal(await step('policy').getByRole('link',{name:'Download refresh command'}).count(),0);
    // Simulate loss of tab-session storage on complete browser exit.
    await page.evaluate(()=>sessionStorage.removeItem('orna-crx-install-v1'));
    await page.goto(url+'/products/orna/download/');
    await step('policy').waitFor();
    assert.ok(await step('policy').locator('p.crx-macos-only').isVisible());
    assert.equal(await page.locator('#crx-install-link').getAttribute('href'),null);
   }
   await step('policy').getByRole('button',{name:isWindows?'Policies are ready':'Continue after restart'}).click();
   await step('install').waitFor();
  };

  const proceedFromAuthorization=async()=>{
   if(isWindows){
    await step('install').waitFor();
    assert.ok(await step('policy').isHidden(),'Windows must skip manual refresh on its normal route');
   }else await confirmPolicy();
  };
  const backFromInstall=async()=>{
   await step('install').getByRole('button',{name:'Back'}).click();
   if(!isWindows)await step('policy').getByRole('button',{name:'Back'}).click();
  };
  const screenshot=async (name,label=name)=>{
   await step(name).waitFor();
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'overflow '+kind+' '+name);
   await page.screenshot({path:'artifacts/orna-crx-'+kind+'-'+platform+'-'+width+'-'+label+'.png',fullPage:true});
  };
  await page.goto(url+'/products/orna/download/?test=strip-me');
  await screenshot('download');
  assert.equal(await page.locator('#crx-browser-logo').getAttribute('src'),'/assets/browser-'+kind+'.svg');
  assert.equal(await page.locator('#crx-profile-name').innerText(),isWindows?'Orna-authorize.cmd':'Orna-'+kind+'.mobileconfig');
  assert.equal(await page.locator('#crx-install').getAttribute('data-platform'),platform);
  assert.equal(await page.locator('.crx-'+(isWindows?'macos':'windows')+'-only:visible').count(),0);
  // Skipping authorization must not expose the profile approval screen on Back.
  await step('download').getByRole('button',{name:'Skip this step'}).click();
  await step(isWindows?'install':'policy').waitFor();
  await page.reload();await step(isWindows?'install':'policy').waitFor();
  await proceedFromAuthorization();
  await backFromInstall();
  await step('download').waitFor();
  assert.equal(profileCalls,0);
  await page.locator('#crx-download-profile').click();
  await page.locator('#crx-download-error').waitFor();
  assert.ok(await step('download').isVisible());
  profileFailed=false;
  const profile=page.waitForEvent('download');await page.locator('#crx-download-profile').click();const file=await profile;
  assert.equal(file.suggestedFilename(),isWindows?'Orna-authorize.cmd':'Orna-'+kind+'.mobileconfig');
  assert.equal(await file.failure(),null);
  if(isWindows)assert.equal(await readFile(await file.path(),'utf8'),authorization);
  await screenshot('approve');
  await page.reload();await step('approve').waitFor();
  const next=step('approve').getByRole('button',{name:'Next'});
  if(!isWindows){
  const openSettings=step('approve').getByRole('link',{name:'Open System Settings'});
  assert.equal(await openSettings.getAttribute('href'),'x-apple.systempreferences:com.apple.Profiles-Settings.extension');
  assert.equal(await openSettings.getAttribute('class'),'primary');
  assert.equal(await next.getAttribute('class'),'secondary');
  assert.match(await step('approve').locator('.crx-settings-path').innerText(),/System Settings → General → Device Management/);
  const left=await openSettings.boundingBox(),right=await next.boundingBox();
  assert.ok(left&&right&&Math.abs(left.width-right.width)<1&&Math.abs(left.y-right.y)<1&&left.x<right.x,'equal-width, side-by-side actions');
  // Linux browser CI cannot launch macOS settings; exercise the page's native
  // link and ensure that clicking it does not advance or reset the wizard.
  await openSettings.evaluate(el=>el.addEventListener('click',event=>event.preventDefault(),{once:true}));
  await openSettings.click();assert.ok(await step('approve').isVisible());
  }else{
   assert.equal(await step('approve').getByRole('link',{name:'Open System Settings'}).count(),0);
   assert.ok(await step('approve').getByText('Open Orna-authorize.cmd',{exact:true}).isVisible());
  }
  assert.equal(await step('approve').getByRole('button',{name:'Download again'}).count(),0);
  await step('approve').getByRole('button',{name:'Back'}).click();
  await step('download').waitFor();
  const redownload=page.waitForEvent('download');
  await page.locator('#crx-download-profile').click();
  const secondFile=await redownload;
  assert.equal(secondFile.suggestedFilename(),isWindows?'Orna-authorize.cmd':'Orna-'+kind+'.mobileconfig');
  assert.equal(await secondFile.failure(),null);
  if(isWindows)assert.equal(await readFile(await secondFile.path(),'utf8'),authorization);
  await step('approve').waitFor();
  await next.click();await proceedFromAuthorization();
  await page.reload();await step('install').waitFor();
  await backFromInstall();
  await step('approve').waitFor();
  await next.click();
  if(!isWindows)await screenshot('policy');
  await proceedFromAuthorization();await screenshot('install');
  assert.equal(await page.locator('#crx-release-version').innerText(),'v'+version);
  assert.equal(await page.locator('#crx-install-link').getAttribute('href'),installUrl);
  // The actual browser/OS consent is covered separately on macOS. Stub only
  // the native download and extension handshake, never the page state machine.
  assert.equal(packageCalls,0,'no CRX request before policy confirmation');
  const download=page.waitForEvent('download');await page.locator('#crx-install-link').click();await download;
  await screenshot('verify');
  await page.evaluate(()=>window.setOrnaReply({id:'c'.repeat(32)}));
  await step('error').waitFor({timeout:35000});
  await screenshot('error');
  assert.ok(!await step('done').isVisible());
  assert.equal(await step('error').getByRole('button').count(),2);
  await step('error').getByRole('button',{name:'Try again'}).click();
  await screenshot('policy','retry-policy');
  await confirmPolicy();
  // A manual retry must preserve its own Back route, including on Windows.
  await page.reload();await step('install').waitFor();
  await step('install').getByRole('button',{name:'Back'}).click();
  await confirmPolicy();
  await step('install').waitFor();
  const second=page.waitForEvent('download');await page.locator('#crx-install-link').click();await second;
  await page.evaluate(()=>window.setOrnaReply());
  await screenshot('done');
  assert.equal(await page.locator('#crx-installed-version').innerText(),'Version '+version+' · Verified');
  const getStarted=step('done').getByRole('button',{name:'Get started'});
  await getStarted.click();
  await page.waitForFunction(()=>window.ornaCalls.some(c=>c.msg.type==='orna-crx-open-library'));
  assert.ok(await step('done').isVisible());
  assert.ok(await page.locator('#crx-open-error').isHidden());
  await page.evaluate(()=>window.ornaOpenReply={ready:false});
  await getStarted.click();
  await page.locator('#crx-open-error').waitFor({state:'visible'});
  await page.getByRole('button',{name:'Switch to light mode'}).click();
  await page.screenshot({path:'artifacts/orna-crx-'+kind+'-'+platform+'-'+width+'-done-light.png',fullPage:true});
  assert.equal(await page.evaluate(()=>document.documentElement.dataset.theme),'light');
  assert.ok(await page.evaluate(expected=>window.ornaCalls.every(c=>c.target===expected&&['orna-crx-install-status','orna-crx-open-library','orna-crx-open-update'].includes(c.msg.type)),id));
  assert.equal(profileCalls,3);assert.equal(packageCalls,2);assert.equal(legacyCalls,0);
  assert.deepEqual(errors,[]);
  // Existing and older installation states must be discovered, not assumed
  // from a session flag. Install startup uses the exact running identity.
  await page.evaluate(()=>{window.setOrnaReply();sessionStorage.setItem('crx-test-reply',JSON.stringify(window.ornaReply));});
  await page.reload();await step('done').waitFor();
  assert.equal(await page.locator('#crx-done-title').innerText(),'Orna is installed');
  assert.ok(await page.locator('#crx-progress').isHidden());
  assert.ok(await step('done').getByRole('button',{name:'Open Orna'}).isVisible());
  assert.ok(await page.locator('#crx-done-description').isHidden());
  assert.ok(await page.locator('#crx-done-note').isHidden());
  await screenshot('done','already-installed');
  await page.evaluate(()=>{window.setOrnaReply({version:'0.0.60'});sessionStorage.setItem('crx-test-reply',JSON.stringify(window.ornaReply));});
  await page.reload();await step('mismatch').waitFor();
  assert.match(await page.locator('#crx-mismatch-text').innerText(),/0\.0\.60/);
  await page.evaluate(()=>{window.setOrnaReply({version:'0.0.63'});sessionStorage.setItem('crx-test-reply',JSON.stringify(window.ornaReply));});
  await page.reload();await step('mismatch').waitFor();
  await page.locator('#crx-open-update').click();
  await page.waitForFunction(()=>window.ornaCalls.some(c=>c.msg.type==='orna-crx-open-update'));
  // An old installed version cannot receive the open-library message.
  await page.evaluate(()=>{window.setOrnaReply({version:'0.0.58'});sessionStorage.setItem('crx-test-reply',JSON.stringify(window.ornaReply));});
  await page.reload();await step('mismatch').waitFor();
  assert.ok(await page.locator('#crx-open-update').isHidden());
  assert.match(await page.locator('#crx-update-legacy').innerText(),chrome?/Chrome updates Orna automatically/:/edge:\/\/extensions/);
  assert.ok(await page.evaluate(()=>window.ornaCalls.every(c=>c.msg.type==='orna-crx-install-status')));
  await page.evaluate(()=>{window.setOrnaReply({version:'0.0.60'});sessionStorage.setItem('crx-test-reply',JSON.stringify(window.ornaReply));});
  available=false;await page.reload();await step('done').waitFor();
  await page.getByText('Unable to check for updates.',{exact:false}).waitFor();
  await page.locator('#crx-get-started').click();
  await page.waitForFunction(()=>window.ornaCalls.some(c=>c.msg.type==='orna-crx-open-library'));
  await page.evaluate(()=>sessionStorage.removeItem('crx-test-reply'));
  await page.reload();await step('unavailable').waitFor();
  assert.ok(!await page.locator('#crx-install-link').isVisible());
  await page.close();
  console.log('CRX install wizard passed:',platform,kind,width);
 }
 const unsupported=await browser.newPage({userAgent:ua.replace('Chrome/158.0.0.0','Version/18.0')});
 await unsupported.addInitScript(()=>Object.defineProperty(navigator,'userAgentData',{value:{platform:'macOS',mobile:false}}));
 let unsupportedCalls=0;
 await unsupported.route('**/api/products/orna/install/**',r=>{unsupportedCalls++;return r.abort();});
 await unsupported.goto(url+'/products/orna/download/');
 await unsupported.getByRole('heading',{name:'Open this page in Microsoft Edge or Google Chrome'}).waitFor();
 assert.equal(await unsupported.locator('[data-crx-step="unsupported"]').isVisible(),true);
 assert.equal(await unsupported.locator('#crx-install-link').isVisible(),false);
 assert.equal(unsupportedCalls,0);
 await unsupported.close();
 for(const [device,userAgent] of [['linux','Mozilla/5.0 (X11; Linux x86_64) Edg/158.0.0.0'],['mobile','Mozilla/5.0 (iPhone) Mobile EdgiOS/158.0.0.0'],['unknown','UnknownBrowser/1.0']]){
  const unsupported=await browser.newPage({userAgent,viewport:{width:375,height:900}});
  let calls=0;await unsupported.route('**/api/products/orna/install/**',r=>{calls++;return r.abort();});
  await unsupported.goto(url+'/products/orna/download/');
  await unsupported.getByRole('heading',{name:'This device isn’t supported yet'}).waitFor();
  assert.equal(await unsupported.locator('#crx-install-link').isVisible(),false);
  assert.equal(await unsupported.locator('#crx-progress').isVisible(),false);
  assert.equal(await unsupported.locator('.crx-windows-only:visible,.crx-macos-only:visible').count(),0);
  assert.equal(calls,0);
  await unsupported.screenshot({path:'artifacts/orna-crx-unsupported-'+device+'.png',fullPage:true});
  await unsupported.close();
 }
}


// Official installation admission changes navigation, not the existing wizard.
export async function testCrxAdmission(browser,url){
 const page=await browser.newPage({viewport:{width:1280,height:900},userAgent:ua+' Edg/158.0.0.0'});
 let status=401;
 try{
  await page.addInitScript(({id,version})=>{
   Object.defineProperty(navigator,'userAgentData',{value:{platform:'macOS',mobile:false}});
   window.chrome??={};window.chrome.runtime={sendMessage(_target,_message,cb){cb(sessionStorage.getItem('installed')==='1'?{ready:true,id,version,browser:'edge',channel:'crx'}:null);}};
  },{id,version});
  await page.route('**/api/account/config',r=>r.fulfill({json:{accountAvailable:true,registrationAvailable:true}}));
  await page.route('**/api/auth/get-session',r=>r.fulfill({json:null}));
  await page.route('**/api/products/orna/admission/v1/config',r=>r.fulfill({json:{mode:'waitlist'}}));
  await page.route(endpoint,r=>status===200?r.fulfill({json:{...release,install_url:'/products/orna/download/package.crx'}}):r.fulfill({status,json:status===401?{error:'sign_in_required'}:{error:'orna_activation_required',schema_version:1}}));
  await page.goto(url+'/products/orna/download/');
  await page.waitForURL('**/account/?product=orna&view=install');
  status=403;await page.goto(url+'/products/orna/download/');await page.waitForURL('**/products/orna/activate/');
  status=200;await page.goto(url+'/products/orna/download/');
  await page.locator('[data-crx-step=download]').waitFor();
  await page.locator('[data-crx-go=policy]').first().click();
  await page.locator('[data-crx-step=policy] [data-crx-go=install]').click();
  await page.locator('[data-crx-step=install]').waitFor();
  assert.equal(await page.locator('#crx-install-link').getAttribute('href'),'/products/orna/download/package.crx');
  status=401;await page.evaluate(()=>sessionStorage.setItem('installed','1'));
  await page.reload();await page.locator('[data-crx-step=done]').waitFor();
  assert.equal(new URL(page.url()).pathname,'/products/orna/download/');
 }finally{await page.close();}
 console.log('CRX initial installation admission browser checks passed');
}
