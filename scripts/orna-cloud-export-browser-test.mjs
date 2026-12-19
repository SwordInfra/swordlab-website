import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';

export async function testCloudExport(browser,url){
 const expected={'en-US':'Data Management','zh-CN':'数据管理','zh-TW':'資料管理','ja-JP':'データ管理'};
 for(const [locale,title] of Object.entries(expected))for(const theme of ['light','dark']){
  const page=await browser.newPage({viewport:{width:locale==='en-US'?1440:375,height:900},locale,colorScheme:theme,acceptDownloads:true});
  let mode='success',calls=0,clearing=false;
  const start={format:'orna-cloud-metadata',schema_version:1,exported_at:'2026-12-12T00:00:00.000Z',next:'catalog'};
  const catalog=[{key:'r',payload:{kind:'record',title:'Example book',source:'online_pdf',url:'https://example.test/book.pdf'}}],progress=[{key:'p',page:17}];
  try{
   await page.route('**/api/auth/get-session',route=>route.fulfill({json:{user:{emailVerified:true}}}));
   await page.route('**/api/products/orna/data/v1/clear',route=>{
    assert.equal(route.request().method(),'GET');
    return route.fulfill({json:{reset_version:clearing?1:0,clearing,settings_updated_at:100,remaining:{catalog:101,progress:0,uploads:0,activity:0}}});
   });
   await page.route('**/api/products/orna/data/v1/export',route=>{
    assert.equal(route.request().method(),'POST');assert.deepEqual(route.request().postDataJSON(),{password:'export-password-fixture'});calls++;
    if(mode==='wrong')return route.fulfill({status:403,json:{error:'export_password_invalid'}});
    return route.fulfill({json:start});
   });
   await page.route('**/api/products/orna/data/v1/export/page',async route=>{
    const {cursor}=route.request().postDataJSON();
    if(mode==='cancel'){await new Promise(r=>setTimeout(r,800));return route.fulfill({json:{section:'catalog',items:catalog,next:'progress'}}).catch(()=>{});}
    if(mode==='changed')return route.fulfill({status:409,json:{error:'export_changed'}});
    return route.fulfill({json:cursor==='catalog'?{section:'catalog',items:catalog,next:'progress'}:cursor==='progress'?{section:'progress',items:progress,next:'reading_activity'}:{section:'reading_activity',items:[],next:null}});
   });
   await page.goto(url+'/console/orna/data/');assert.equal(await page.locator('h1').innerText(),title);
   assert.equal(await page.locator('.settings-nav-item[aria-current="page"]').innerText(),title);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   await page.locator('#clear-action').waitFor();
   const checkActionDimensions=async()=>{
    for(const width of [1440,1024,375,320]){
     await page.setViewportSize({width,height:900});
     const dimensions=await page.evaluate(()=>{
      const read=id=>{const el=document.getElementById(id),r=el.getBoundingClientRect();return {width:r.width,height:r.height,right:r.right,scrollWidth:el.scrollWidth,clientWidth:el.clientWidth,scrollHeight:el.scrollHeight,clientHeight:el.clientHeight};};
      return {clear:read('clear-action'),download:read('data-download'),overflow:document.documentElement.scrollWidth>innerWidth};
     });
     assert.equal(dimensions.clear.width,dimensions.download.width,locale+' '+width);
     assert.equal(dimensions.clear.height,50);
     assert.equal(dimensions.download.height,50);
     assert.equal(dimensions.clear.right,dimensions.download.right);
     assert.ok(!dimensions.overflow);
     for(const button of [dimensions.clear,dimensions.download]){assert.ok(button.scrollWidth<=button.clientWidth);assert.ok(button.scrollHeight<=button.clientHeight);}
     if(width>=1024)assert.equal(dimensions.clear.width,152);
    }
    await page.setViewportSize({width:locale==='en-US'?1440:375,height:900});
   };
   await checkActionDimensions();
   const style=await page.evaluate(()=>{
    const read=id=>{const el=document.getElementById(id),css=getComputedStyle(el);return {background:css.backgroundColor,color:css.color,border:css.borderColor};};
    return {clear:read('clear-action'),download:read('data-download')};
   });
   assert.deepEqual(style.clear,style.download);
   assert.equal(style.clear.background,'rgb(117, 65, 187)');
   assert.equal(style.clear.color,'rgb(255, 255, 255)');
   assert.equal(await page.locator('.data-management-icon').evaluateAll(icons=>icons.every(icon=>getComputedStyle(icon).color===getComputedStyle(icons[0]).color)),true);
   assert.doesNotMatch(await page.locator('main').innerText(),/\b(?:cover|covers|thumbnails?)\b|封面|表紙/i);
   await page.locator('#clear-action').click();
   await page.locator('#clear-verify').waitFor();
   await page.mouse.move(0,0);
   await page.waitForFunction(()=>getComputedStyle(document.getElementById('clear-submit')).backgroundColor==='rgb(169, 52, 77)');
   await page.locator('#clear-cancel').click();
   await page.locator('#clear-verify').waitFor({state:'hidden'});
   await page.locator('#data-download').click();await page.locator('#data-password').fill('export-password-fixture');
   const downloaded=page.waitForEvent('download');await page.locator('#data-submit').click();const file=await downloaded;
   assert.equal(file.suggestedFilename(),'Orna-cloud-data-2026-12-12.json');
   const result=JSON.parse(await readFile(await file.path(),'utf8'));
   assert.deepEqual(result,{format:start.format,schema_version:1,exported_at:start.exported_at,catalog,progress,reading_activity:[]});
   await page.locator('#data-message').waitFor();assert.equal(calls,1);
   if(locale==='en-US'){
    await page.screenshot({path:'artifacts/orna-cloud-export-'+theme+'.png',fullPage:true});
    mode='wrong';await page.locator('#data-download').click();await page.locator('#data-password').fill('export-password-fixture');await page.locator('#data-submit').click();await page.getByText('Incorrect password. Please try again.',{exact:true}).waitFor();assert.equal(await page.locator('#data-password').inputValue(),'');
    mode='changed';await page.locator('#data-password').fill('export-password-fixture');await page.locator('#data-submit').click();await page.getByText('Your library changed during export. Please try again.',{exact:true}).waitFor();
    let unexpected=0;page.on('download',()=>unexpected++);mode='cancel';await page.locator('#data-password').fill('export-password-fixture');await page.locator('#data-submit').click();await page.getByText('Preparing your download…',{exact:true}).waitFor();await page.locator('#data-cancel').click();await page.locator('#data-verify').waitFor({state:'hidden'});await page.waitForTimeout(1000);assert.equal(unexpected,0);
   }
   clearing=true;await page.reload();
   await page.locator('#clear-progress').waitFor();
   assert.ok(await page.locator('#data-download').isDisabled());
   assert.equal(await page.locator('#clear-percent').innerText(),'0%');
   await checkActionDimensions();
   assert.equal(await page.locator('#clear-action').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(117, 65, 187)');
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   if(locale==='en-US')await page.screenshot({path:'artifacts/orna-cloud-clear-paused-'+theme+'.png',fullPage:true});
  }finally{await page.close();}
 }
}
