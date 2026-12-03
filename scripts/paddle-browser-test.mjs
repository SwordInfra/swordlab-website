import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {paddleSandboxBase as root,sandboxPageRequest} from '../src/products/orna/paddle-sandbox.mjs';

// The SDK removes all elements with its own reserved class before opening.
// Stub the SDK boundary in CI; optionally use a downloaded real SDK locally,
// with all provider requests intercepted. No credentials or transactions.
export async function testPaddleCheckout(browser,{sdkPath}={}){
  const page=await browser.newPage();
  const origin='https://swordlab.dev';
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const sdk=sdkPath?await readFile(sdkPath,'utf8'):`
    window.Paddle={
      Environment:{set(value){if(value!=='sandbox')throw Error('not sandbox');}},
      Initialize(options){this.options=options;},
      Checkout:{open(options){
        for(const old of document.querySelectorAll('.paddle-frame'))old.remove();
        const settings=options.settings||window.Paddle.options.checkout?.settings;
        const target=document.getElementsByClassName(settings.frameTarget)[0];
        const frame=document.createElement('iframe');
        frame.className='paddle-frame';
        frame.name='paddle_frame';
        target.appendChild(frame);
        window.testTransaction=options.transactionId;
      }}
    };`;
  let checkoutRequests=0;
  try{
    await page.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.href==='https://cdn.paddle.com/paddle/v2/paddle.js')return route.fulfill({contentType:'application/javascript',body:sdk});
      if(url.origin===origin&&url.pathname.startsWith(root)){
        const tail=url.pathname.slice(root.length);
        if(tail==='catalog')return route.fulfill({json:{plus:{ok:true},pro:{ok:true}}});
        if(tail==='status')return route.fulfill({json:{ready:true,checkout:{requested_plan:'plus',status:'awaiting_payment',transaction_id:'txn_01j00000000000000000000000',effective_plan:'free'}}});
        if(tail==='checkout'){
          checkoutRequests++;
          assert.deepEqual(req.postDataJSON(),{plan:'plus'});
          return route.fulfill({json:{transaction_id:'txn_01j00000000000000000000000',client_token:'test_0000000000000000000000000000000'}});
        }
        const response=await sandboxPageRequest(new Request(url),{},null);
        return route.fulfill({status:response.status,contentType:response.headers.get('Content-Type'),body:await response.text()});
      }
      // Never contact the external provider or send test fixture credentials.
      return route.fulfill({status:200,contentType:'text/html',body:''});
    });
    await page.goto(origin+root);
    const plus=page.getByRole('button',{name:'Test Plus checkout'});
    await plus.click({timeout:10000});
    await page.waitForFunction(()=>document.querySelector('iframe[name="paddle_frame"]'),{},{timeout:5000});
    const parent=await page.locator('iframe[name="paddle_frame"]').evaluate(el=>el.parentElement.className);
    assert.equal(parent,'orna-sandbox-checkout-frame');
    assert.equal(checkoutRequests,1);
    assert.equal(await page.locator('#message').innerText(),'Use Paddle sandbox test payment details only.');
    assert.deepEqual(errors,[]);
    // Opening again must reuse the pending transaction and preserve the host.
    await page.locator('iframe[name="paddle_frame"]').evaluate(el=>el.dataset.previous='true');
    await plus.click({timeout:10000});
    await page.waitForFunction(()=>document.querySelector('iframe[name="paddle_frame"]:not([data-previous])'),{},{timeout:5000});
    assert.equal(await page.locator('.orna-sandbox-checkout-frame').count(),1);
    assert.equal(await page.locator('.orna-sandbox-checkout-frame iframe[name="paddle_frame"]').count(),1);
    assert.equal(checkoutRequests,2);
    assert.deepEqual(errors,[]);
    console.log('Paddle inline checkout container regression passed'+(sdkPath?' (actual SDK, isolated network)':''));
  }finally{await page.close();}
}

// Verify the management UI against controlled API responses. No external
// payment provider is contacted in CI and no purchase is made.
export async function testPaddleManagement(browser){
  const page=await browser.newPage();
  const origin='https://swordlab.dev';
  const portal='https://sandbox-customer-portal.paddle.com/cpl_fixture?token=fixture';
  let plan='plus',version=100,previews=0,changes=0,syncs=0,portals=0,cancel=false;
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const quoteFor=to=>({from:plan,to,version,action:to==='pro'?'charge':'credit',amount_cents:to==='pro'?250:125,currency:'USD'});
  try{
    await page.route('**/*',async route=>{
      const req=route.request(),url=new URL(req.url());
      if(url.href===portal)return route.fulfill({contentType:'text/html',body:'<h1>Sandbox customer portal fixture</h1>'});
      if(url.href==='https://cdn.paddle.com/paddle/v2/paddle.js')return route.fulfill({contentType:'application/javascript',body:'// No checkout needed for management'});
      if(url.origin===origin&&url.pathname.startsWith(root)){
        const tail=url.pathname.slice(root.length);
        if(tail==='catalog')return route.fulfill({json:{plus:{ok:true},pro:{ok:true}}});
        if(tail==='status')return route.fulfill({json:{ready:true,checkout:{requested_plan:'plus',plan,status:'active',effective_plan:plan,transaction_id:'txn_fixture',period_end_at:Date.now()+86400000,cancel_at_period_end:cancel}}});
        if(tail==='change-preview'){
          previews++;
          assert.equal(req.method(),'POST');
          const to=plan==='plus'?'pro':'plus';
          assert.deepEqual(req.postDataJSON(),{plan:to});
          return route.fulfill({json:quoteFor(to)});
        }
        if(tail==='change-plan'){
          changes++;
          const to=plan==='plus'?'pro':'plus';
          assert.deepEqual(req.postDataJSON(),{quote:quoteFor(to),confirm:true});
          plan=to;version++;
          return route.fulfill({json:{plan}});
        }
        if(tail==='sync'){syncs++;cancel=true;return route.fulfill({json:{plan,cancel_at_period_end:true}});}
        if(tail==='portal'){portals++;return route.fulfill({json:{url:portal}});}
        const response=await sandboxPageRequest(new Request(url),{},null);
        return route.fulfill({status:response.status,contentType:response.headers.get('Content-Type'),body:await response.text()});
      }
      return route.fulfill({status:200,contentType:'text/html',body:''});
    });
    await page.goto(origin+root);
    await page.getByRole('button',{name:'Upgrade to Pro'}).click();
    await page.getByText('PLUS → PRO · Estimated prorated charge: $2.50.',{exact:false}).waitFor();
    assert.equal(changes,0);
    await page.getByRole('button',{name:'Cancel',exact:true}).click();
    await page.locator('#quote').waitFor({state:'hidden'});
    assert.equal(changes,0);
    await page.getByRole('button',{name:'Upgrade to Pro'}).click();
    await page.getByRole('button',{name:'Confirm plan change'}).click();
    await page.getByRole('button',{name:'Downgrade to Plus'}).waitFor();
    assert.equal(changes,1);
    await page.getByRole('button',{name:'Downgrade to Plus'}).click();
    await page.getByText('PRO → PLUS · Estimated prorated credit: $1.25.',{exact:false}).waitFor();
    await page.getByRole('button',{name:'Confirm plan change'}).click();
    await page.getByRole('button',{name:'Upgrade to Pro'}).waitFor();
    assert.equal(changes,2);assert.equal(previews,3);
    await page.getByRole('button',{name:'Sync from Paddle'}).click();
    await page.getByRole('button',{name:'Upgrade to Pro'}).waitFor({state:'hidden'});
    await page.getByText('Cancels on ',{exact:false}).waitFor();
    assert.equal(syncs,1);
    await Promise.all([page.waitForURL(portal),page.getByRole('button',{name:'Manage billing'}).click()]);
    assert.equal(portals,1);
    assert.deepEqual(errors,[]);
    console.log('Paddle subscription management UI passed');
  }finally{await page.close();}
}
