import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {accountCallbackDestination} from '../public/assets/orna-account-callback.mjs';
const auth={client_id:'a'.repeat(32),state:'s'.repeat(43)};
const target='https://'+auth.client_id+'.chromiumapp.org/swordlab?code='+'c'.repeat(43)+'&state='+auth.state;
test('normal browser tab keeps the callback on SwordLab in a fragment, legacy uses identity redirect',()=>{
 assert.equal(accountCallbackDestination(target,auth,null),target);
 const fragment=accountCallbackDestination(target,auth,'tab');
 assert.equal(fragment,'#orna-callback='+encodeURIComponent(target));
 assert.equal(decodeURIComponent(fragment.slice('#orna-callback='.length)),target);
});
test('both modes reject invalid authorization callbacks',()=>{
 for(const mode of [null,'tab'])for(const bad of [target.replace('chromiumapp.org','evil.test'),target+'&state='+auth.state,target+'&error=failed',target.replace('code='+ 'c'.repeat(43),'code=bad'),target+'#hash',target.replace('/swordlab','/wrong'),target.replace(auth.state,'x'.repeat(43))]){
  assert.throws(()=>accountCallbackDestination(bad,auth,mode));
 }
});
test('account page uses same-origin fragment navigation only for the new tab mode',async()=>{
 const source=await readFile(new URL('../public/assets/account.js',import.meta.url),'utf8');
 assert.match(source,/accountCallbackDestination\(redirect,authorize,params.get\('transport'\)\)/);
 assert.match(source,/location.replace\(destination\)/);
 assert.match(source,/location.assign\(destination\)/);
});
