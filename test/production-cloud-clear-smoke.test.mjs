import assert from 'node:assert/strict';
import test from 'node:test';
import {checkCloudClearDeployment} from '../scripts/production-cloud-clear-smoke.mjs';

const response=(status,error)=>Response.json({error},{status,headers:{'Cache-Control':'no-store'}});
function fixture({unavailable=false,originDenied=true}={}){
  return async(url,options)=>{
    assert.ok(url.startsWith('https://swordlab.dev/'));
    assert.equal(options.redirect,'manual');
    assert.equal(options.headers?.authorization,undefined);
    assert.equal(options.headers?.cookie,undefined);
    if(url.endsWith('/console/orna/data/'))return new Response('<section id="clear-card"></section><script src="/assets/orna-data-clear.mjs"></script>');
    if(!options.method)return response(unavailable?404:401,unavailable?'not_found':'sign_in_required');
    assert.equal(options.method,'POST');
    assert.equal(options.headers.origin,'https://example.invalid');
    assert.equal(options.body,'{}');
    return response(originDenied?403:200,originDenied?'invalid_origin':'unexpected');
  };
}
test('production smoke only probes read-only and rejected unauthenticated requests',async()=>{
  assert.deepEqual(await checkCloudClearDeployment(fixture()),{console_ui:true,unauthenticated_denied:true,origin_guard:true,destructive_requests:0});
  await assert.rejects(checkCloudClearDeployment(fixture({unavailable:true})),/unavailable/);
  await assert.rejects(checkCloudClearDeployment(fixture({originDenied:false})),/origin guard/);
});
