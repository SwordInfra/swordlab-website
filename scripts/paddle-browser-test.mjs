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
