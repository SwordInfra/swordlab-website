import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {runClear,remainingCount} from '../public/assets/orna-data-clear.mjs';
const state=(n,clearing=true)=>({reset_version:1,clearing,remaining:{catalog:n,progress:0,uploads:0,activity:0}});
test('browser clear loop sends bounded requests sequentially; stops on error and abort; retry uses the same capability',async()=>{
 const start={...state(201),token:'fixture-token'},seen=[],calls=[];
 let fail=true;
 const batch=async token=>{
  calls.push(token);
  if(calls.length===1)return state(101);
  if(fail)throw Error('network');
  if(calls.length===3)return state(1);
  return state(0,false);
 };
 await assert.rejects(runClear(start,batch,(s,total)=>seen.push([remainingCount(s),total])),/network/);
 assert.deepEqual(seen,[[201,201],[101,201]]);
 assert.equal(calls.length,2);
 fail=false;
 const result=await runClear({...state(101),token:start.token},batch,()=>{});
 assert.equal(result.clearing,false);assert.equal(calls.length,4);assert.ok(calls.every(t=>t==='fixture-token'));
 const ac=new AbortController();let count=0;
 await assert.rejects(runClear(start,async()=>{count++;ac.abort();return state(101);},()=>{},ac.signal),{name:'AbortError'});
 assert.equal(count,1);
 await assert.rejects(runClear(start,async()=>state(201),()=>{}),/clear_unavailable/);
});
test('clear card, confirmation and progress reuse existing Console styles with complete translations',async()=>{
 const read=path=>readFile(new URL('../'+path,import.meta.url),'utf8');
 const html=await read('public/console/orna/data/index.html');
 assert.match(html,/id="clear-card"[^>]+hidden/);assert.match(html,/id="clear-password" type="password"/);
 assert.match(html,/id="clear-bar"/);assert.match(html,/local data may be uploaded again/);assert.match(html,/Reading Activity sync resumes automatically after clearing/);
 assert.match(html,/Closing this page stops clearing/);
 assert.match(html,/id="clear-submit"/);
 const context={};runInNewContext(await read('public/assets/site-i18n-catalog.js'),context);
 for(const locale of ['zh-CN','zh-TW','ja'])for(const text of ['Clear cloud data','Confirm clear','Continue clearing','Clearing interrupted','{0} items remaining','Local data is kept. If you turn Cloud Sync on again, local data may be uploaded again. Reading Activity sync resumes automatically after clearing.','Cloud data cleared. Cloud Sync is off. Remaining storage copies will be cleaned up.'])assert.ok(context.SwordLabTranslations[locale][text],locale+': '+text);
});

test('data management uses filled brand entry actions and red only for destructive confirmation',async()=>{
 const read=path=>readFile(new URL('../'+path,import.meta.url),'utf8');
 const html=await read('public/console/orna/data/index.html');
 assert.match(html,/id="clear-action" class="primary"/);
 assert.match(html,/id="clear-submit" type="submit" class="secondary clear-danger"/);
 assert.equal((html.match(/class="secondary clear-danger"/g)||[]).length,1);
 assert.doesNotMatch(html,/class="data-management-icon clear-icon"/);
 const css=await read('public/assets/account.css');
 assert.match(css,/\.clear-danger\.secondary\{[^}]*color:#fff[^}]*background:/);
});

test('data management action dimensions are fixed across locales and narrow layouts',async()=>{
 const css=await readFile(new URL('../public/assets/account.css',import.meta.url),'utf8');
 assert.match(css,/\.data-management-row\{[^}]*display:grid[^}]*grid-template-columns:42px minmax\(0,1fr\) 152px/);
 assert.match(css,/\.data-management-row button\{[^}]*width:152px[^}]*height:50px/);
 assert.match(css,/\.data-management-row button\{[^}]*justify-self:end/);
});
