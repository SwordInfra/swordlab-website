import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {liveBillingPage} from '../src/products/orna/live-billing-ui.mjs';
const root='/api/products/orna/billing/v1/',pricing='/products/orna/pricing/',subscription='/console/orna/subscription/';
export async function testLiveBilling(browser,url){
  const page=await browser.newPage({locale:'en-US',viewport:{width:1440,height:900}});
  let signedIn=false,plan='free',status=null,pending=null,scheduledPlus=false,trial=false,complimentary=false,failPreview=false,syncCalls=0,checkoutCalls=0,providerLoads=0,previewCalls=0,changeCalls=0,cancelCalls=0,resumeCalls=0,recoverCalls=0,abandonCalls=0,linkCalls=0;
  const end=Date.now()+86400000,errors=[],writes=[];
  page.on('pageerror',e=>errors.push(e.message));
  const data=()=>({effective_plan:complimentary||trial&&plan==='free'?'pro':plan,source:complimentary?'admin_grant':plan!=='free'?'subscription':trial?'trial':'free',admin_grant:complimentary?{plan:'pro',active:true,ends_at:end+365*86400000}:null,eligible:plan==='free'&&!trial,trial:{status:trial?'active':'not_started',ends_at:end},subscription:status?{plan:plan==='free'?'plus':plan,status:status==='canceling'?'active':status,active:status==='active'||status==='canceling',cancel_at_period_end:status==='canceling',period_end_at:end,...(scheduledPlus?{pending_plan:'plus',pending_effective_at:end}:{})}:null,entitlements:{limits:{storage_bytes:plan==='free'&&!trial?0:20e9,synced_records:1000,devices:3}}});
  const init=()=>({token:'live_fixture',...(status?{pwCustomer:{id:'ctm_owner'}}:{})});
  try{
    await page.route('https://cdn.paddle.com/paddle/v2/paddle.js',route=>{
      providerLoads++;return route.fulfill({contentType:'application/javascript',body:`window.Paddle={Initialize(options){window.checkoutInit=options;},Update(options){Object.assign(window.checkoutInit,options);},Environment:{set(){throw Error('must not select sandbox');}},Checkout:{open(options){window.checkoutOptions=options;}}};`});
    });
    await page.route('**/api/**',route=>{
      const req=route.request(),path=new URL(req.url()).pathname;
      if(path==='/api/auth/get-session')return route.fulfill({json:signedIn?{user:{id:'owner',emailVerified:true}}:null});
      if(!path.startsWith(root))return route.fulfill({status:404,json:{}});
      const op=path.slice(root.length),body=req.method()==='POST'?req.postDataJSON():null;
      if(body&&op!=='checkout/link')writes.push(op);
      if(op==='trial'&&req.method()==='GET')return route.fulfill({json:data()});
      if(op==='trial'){assert.deepEqual(body,{confirm:true});trial=true;return route.fulfill({json:data()});}
      if(op==='usage')return route.fulfill({json:{storage_bytes:2e9,synced_records:20,devices:2}});
      if(op==='checkout'&&req.method()==='GET')return route.fulfill({json:{ready:true,checkout:pending?{status:pending,plan:'plus'}:status?{status:'linked',plan}:null,can_resubscribe:status==='canceled',initialize:init()}});
      if(op==='checkout'){checkoutCalls++;assert.deepEqual(body,{plan:'plus'});pending='awaiting_payment';return route.fulfill({json:{transaction_id:'txn_owner',initialize:init()}});}
      if(op==='checkout/recover'){recoverCalls++;assert.deepEqual(body,{});if(pending==='creating'){pending='awaiting_payment';return route.fulfill({json:{result:'recovered',transaction_id:'txn_owner',initialize:init()}});}return route.fulfill({json:{result:'processing'}});}
      if(op==='checkout/link'){
        linkCalls++;
        if(body.transaction_id==='txn_owner'&&pending==='awaiting_payment')return route.fulfill({json:{result:'recovered',transaction_id:'txn_owner',initialize:init()}});
        if(body.transaction_id==='txn_renewal'&&status==='active')return route.fulfill({json:{mode:'subscription',transaction_id:'txn_renewal',initialize:init()}});
        return route.fulfill({status:409,json:{error:'live_payment_link_unavailable'}});
      }
      if(op==='checkout/abandon'){abandonCalls++;assert.deepEqual(body,{confirm:true});pending=null;return route.fulfill({json:{result:'canceled'}});}
      if(op==='subscription/preview'){if(failPreview)return route.fulfill({status:409,json:{error:'live_mutation_pending'}});previewCalls++;assert.ok(['plus','pro'].includes(body.to));const to=body.to;return route.fulfill({json:{from:scheduledPlus?'plus':plan,to,version:7,action:to==='plus'||scheduledPlus?'none':'charge',amount_cents:to==='plus'||scheduledPlus?0:250,currency:'USD',effective_at:to==='plus'?end:null}});}
      if(op==='subscription/change'){changeCalls++;assert.equal(body.confirm,true);assert.deepEqual(body.quote,{from:scheduledPlus?'plus':plan,to:body.quote.to,version:7,action:body.quote.to==='plus'||scheduledPlus?'none':'charge',amount_cents:body.quote.to==='plus'||scheduledPlus?0:250,currency:'USD',effective_at:body.quote.to==='plus'?end:null});scheduledPlus=body.quote.to==='plus';plan='pro';return route.fulfill({json:data()});}
      if(op==='subscription/cancel'){cancelCalls++;assert.deepEqual(body,{confirm:true});status='canceling';return route.fulfill({json:data()});}
      if(op==='subscription/resume'){resumeCalls++;assert.deepEqual(body,{confirm:true});status='active';return route.fulfill({json:data()});}
      if(op==='subscription/sync'){syncCalls++;assert.deepEqual(body,{});return route.fulfill({json:data()});}
      if(op==='subscription/portal')return route.fulfill({json:{url:'https://customer-portal.paddle.com/cpl_owner?token=fixture'}});
      return route.fulfill({status:500,json:{error:'unexpected_route'}});
    });
    for(const path of [pricing,subscription])await page.route(url+path+'**',async route=>{
      const html=await readFile(new URL('../public'+path+'index.html',import.meta.url),'utf8');return route.fulfill({contentType:'text/html',body:liveBillingPage(path,html,{checkout:true})});
    });
    await page.goto(url+pricing);
    assert.equal(await page.getByRole('link',{name:'Get Plus',exact:true}).getAttribute('href'),subscription+'?plan=plus');
    assert.equal(await page.getByRole('link',{name:'Get Pro',exact:true}).getAttribute('href'),subscription+'?plan=pro');
    assert.equal(await page.getByText('Coming soon',{exact:true}).count(),0);
    assert.doesNotMatch(await page.locator('meta[name=description]').getAttribute('content'),/coming soon/i);
    await page.goto(url+subscription+'?plan=plus',{waitUntil:'commit'});
    // Removing the untrusted query via replaceState precedes the sign-in
    // navigation; observe the eventual URL rather than the aborted old load.
    const loginURL=()=>{const u=new URL(page.url());return u.pathname==='/account/'&&u.searchParams.get('product')==='orna'&&u.searchParams.get('billing')==='subscription'&&u.searchParams.get('plan')==='plus';};
    for(let attempt=0;attempt<100&&!loginURL();attempt++)await new Promise(resolve=>setTimeout(resolve,100));
    assert.ok(loginURL(),page.url());
    assert.deepEqual(writes,[]);
    signedIn=true;
    await page.goto(url+subscription+'?plan=plus&_ptxn=txn_foreign');
    await page.getByRole('heading',{name:'Orna Free',exact:true}).waitFor();
    await page.getByText('This payment link is unavailable for your account. Manage billing or contact support.').waitFor();
    assert.equal(linkCalls,1);assert.equal(providerLoads,0);assert.deepEqual(writes,[]);assert.equal(new URL(page.url()).search,'');
    assert.equal(await page.getByRole('button',{name:'Start 7-day Pro trial',exact:true}).count(),0);assert.equal(writes.length,0);
    const choose=async target=>{await page.locator('#billing-change').click();await page.locator('#billing-plan-dialog[open]').waitFor();const input=page.locator('input[name=target_plan][value='+target+']');assert.ok(await input.isEnabled());await input.check();await page.locator('#billing-plan-next').click();};
    await page.locator('#billing-change').click();
    await page.locator('#billing-plan-dialog[open]').waitFor();
    assert.ok(await page.locator('input[name=target_plan][value=free]').isDisabled());
    assert.ok(await page.locator('input[name=target_plan][value=pro]').isEnabled());
    await page.locator('input[name=target_plan][value=pro]').check();
    await page.locator('#billing-plan-back').click();
    assert.equal(checkoutCalls,0);
    await choose('plus');
    await page.waitForFunction(()=>window.checkoutOptions?.transactionId==='txn_owner');
    const options=await page.evaluate(()=>window.checkoutOptions);
    assert.equal(options.settings.allowLogout,false);assert.equal(options.settings.displayMode,'overlay');assert.equal(options.items,undefined);
    assert.equal(checkoutCalls,1);assert.equal(providerLoads,1);
    await page.evaluate(()=>window.checkoutInit.eventCallback({name:'checkout.closed'}));
    await page.getByRole('button',{name:'Cancel unpaid checkout'}).click();
    await page.getByRole('button',{name:'Confirm',exact:true}).click();
    await page.locator('#billing-change').waitFor();
    assert.equal(abandonCalls,1);
    pending='creating';await page.reload();await page.getByRole('button',{name:'Recover checkout'}).click();await page.getByRole('button',{name:'Resume checkout'}).waitFor();
    assert.equal(recoverCalls,1);assert.equal(checkoutCalls,1);
    await page.goto(url+subscription+'?_ptxn=txn_owner');await page.waitForFunction(()=>window.checkoutOptions?.transactionId==='txn_owner');
    assert.equal(linkCalls,2);assert.equal(checkoutCalls,1);assert.equal(new URL(page.url()).search,'');
    // The callback alone does not change access. Only the server-verified
    // subscription result can change plan and expose management controls.
    await page.evaluate(()=>window.checkoutInit.eventCallback({name:'checkout.completed'}));
    await page.getByText('Payment submitted. Verifying your subscription…').waitFor();
    assert.ok(await page.getByRole('heading',{name:'Orna Free',exact:true}).isVisible());
    plan='plus';status='active';pending=null;
    await page.getByRole('heading',{name:'Orna Plus',exact:true}).waitFor();
    await page.getByText('Subscription active.',{exact:true}).waitFor();
    await page.goto(url+subscription+'?_ptxn=txn_renewal');await page.waitForFunction(()=>window.checkoutOptions?.transactionId==='txn_renewal');
    assert.equal(linkCalls,3);assert.equal(await page.evaluate(()=>window.checkoutInit.pwCustomer.id),'ctm_owner');
    await page.evaluate(()=>window.checkoutInit.eventCallback({name:'checkout.completed'}));await page.getByText('Subscription status refreshed.',{exact:true}).waitFor();
    assert.equal(await page.locator('#billing-sync').isVisible(),false);
    failPreview=true;await choose('pro');
    await page.locator('#billing-sync').waitFor();assert.equal(changeCalls,0);
    failPreview=false;const previousSyncs=syncCalls;await page.locator('#billing-sync').click();await page.locator('#billing-sync').waitFor({state:'hidden'});assert.equal(syncCalls,previousSyncs+1);
    await choose('pro');
    await page.getByRole('heading',{name:'Confirm plan change'}).waitFor();assert.equal(previewCalls,1);assert.equal(changeCalls,0);
    assert.match(await page.locator('#billing-confirm-copy').textContent(),/2\.50/);
    await page.getByRole('button',{name:'Confirm',exact:true}).click();await page.getByRole('heading',{name:'Orna Pro',exact:true}).waitFor();assert.equal(changeCalls,1);
    await choose('plus');await page.getByRole('heading',{name:'Confirm plan change'}).waitFor();
    assert.match(await page.locator('#billing-confirm-copy').textContent(),/No charge today/);
    await page.getByRole('button',{name:'Confirm',exact:true}).click();await page.locator('#billing-keep').waitFor();assert.equal(changeCalls,2);
    await page.locator('#billing-keep').click();await page.getByRole('heading',{name:'Confirm plan change'}).waitFor();await page.getByRole('button',{name:'Confirm',exact:true}).click();await page.locator('#billing-keep').waitFor({state:'hidden'});assert.equal(changeCalls,3);
    await choose('free');assert.equal(cancelCalls,0);
    await page.getByRole('button',{name:'Confirm',exact:true}).click();await page.getByText('Cancellation scheduled.',{exact:true}).waitFor();assert.equal(cancelCalls,1);
    await page.waitForFunction(()=>document.querySelector('#billing-change').hidden);
    await page.locator('#billing-resume-subscription').click();assert.equal(resumeCalls,0);
    await page.getByRole('button',{name:'Confirm',exact:true}).click();await page.getByText('Automatic renewal restored.',{exact:true}).waitFor();assert.equal(resumeCalls,1);
    await page.locator('#billing-change').waitFor();
    assert.equal(await page.locator('#billing-sync').isVisible(),false);
    assert.ok(await page.evaluate(()=>{const a=getComputedStyle(document.querySelector('#billing-current-title')),b=getComputedStyle(document.querySelector('#billing-manage h2'));return ['fontSize','fontWeight','color','lineHeight'].every(p=>a[p]===b[p]);}));
    await page.locator('#billing-change').click();await page.locator('#billing-plan-dialog[open]').waitFor();
    assert.equal(await page.locator('input[value=pro][name=target_plan]').isDisabled(),true);
    for(const theme of ['dark','light']){await page.emulateMedia({colorScheme:theme});await page.screenshot({path:'artifacts/orna-subscription-plan-dialog-'+theme+'.png',fullPage:true});}
    await page.locator('#billing-plan-back').click();
    // A return from the owner-bound portal reconciles once, without a normal refresh button.
    await page.route('https://customer-portal.paddle.com/**',route=>route.fulfill({contentType:'text/html',body:'<title>Mock billing portal</title>'}));
    const beforePortal=syncCalls;
    await page.locator('#billing-portal').click();await page.waitForURL('https://customer-portal.paddle.com/**');
    await page.goto(url+subscription);await page.locator('#billing-details').waitFor();
    await page.waitForFunction(()=>!document.querySelector('#billing-change').disabled);
    assert.equal(syncCalls,beforePortal+1);assert.equal(await page.locator('#billing-sync').isVisible(),false);
    await page.reload();await page.locator('#billing-details').waitFor();assert.equal(syncCalls,beforePortal+1);
    for(const width of [1440,375,320]){await page.setViewportSize({width,height:900});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'live billing overflow '+width);}
    // Reproduce a complimentary Pro account with a historical canceled paid subscription.
    complimentary=true;status='canceled';plan='free';
    await page.setViewportSize({width:1440,height:900});
    await page.goto(url+subscription);await page.locator('#billing-details').waitFor();
    await page.evaluate(()=>SwordLabI18n.setPreference('zh-CN'));
    assert.equal(await page.locator('#billing-status').innerText(),'赠送权益');
    assert.equal(await page.locator('[aria-labelledby=billing-current-title]').getByText('赠送权益',{exact:true}).count(),1);
    assert.equal(await page.locator('[aria-labelledby=billing-current-title]').getByText('订阅已结束。',{exact:true}).count(),0);
    assert.equal(await page.locator('#billing-access-note').isVisible(),false);
    const linkStyles=await page.locator('.subscription-link').evaluateAll(links=>links.map(el=>{
      const label=getComputedStyle(el.querySelector('.subscription-link-label')),arrow=el.querySelector('.subscription-link-arrow'),style=getComputedStyle(el);
      return {font:label.fontSize,weight:label.fontWeight,color:label.color,radius:style.borderRadius,padding:style.paddingLeft,arrow:arrow.innerHTML};
    }));
    assert.deepEqual(linkStyles[0],linkStyles[1]);assert.equal(linkStyles[1].padding,'12px');
    for(const theme of ['light','dark']){
      await page.emulateMedia({colorScheme:theme});
      await page.locator('#billing-portal').hover();
      await page.screenshot({path:'artifacts/orna-complimentary-links-'+theme+'.png',fullPage:true});
    }
    const beforeChoice=writes.length;
    await page.locator('#billing-change').click();
    await page.locator('#billing-plan-dialog[open]').waitFor();
    assert.equal(await page.locator('input[name=target_plan][value=free]').isDisabled(),true);
    assert.equal(await page.locator('#billing-free-current').innerText(),'赠送权益由管理员管理。');
    assert.equal(await page.locator('#billing-plan-dialog').getByText('选择你希望使用的套餐。',{exact:true}).count(),1);
    assert.equal(await page.locator('#billing-choice-note').isVisible(),false);
    assert.equal(await page.locator('input[name=target_plan][value=plus]').isEnabled(),true);
    await page.locator('#billing-plan-back').click();assert.equal(writes.length,beforeChoice);
    assert.deepEqual(errors,[]);
  }finally{await page.close();}
}
