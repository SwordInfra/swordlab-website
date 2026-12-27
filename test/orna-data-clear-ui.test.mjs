import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {runClear,remainingCount} from '../public/assets/orna-data-clear.mjs';
const state=(n,clearing=true)=>({scope:'all_reading_data',user_id:'clear-owner-A',reset_version:1,clearing,remaining:{catalog:n,progress:0,uploads:0,activity:0}});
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
test('a clear must keep its confirmed scope for every batch, including legacy resumes',async()=>{
 const start={...state(3),token:'fixture-token'};
 const finish=scope=>({...state(0,false),scope});
 for(const scope of [undefined,'unsupported']){
  assert.throws(()=>remainingCount({...start,scope}),/clear_unavailable/);
 }
 for(const user_id of [undefined,'','  '])assert.throws(()=>remainingCount({...start,user_id}),/clear_unavailable/);
 await assert.rejects(runClear(start,async()=>({...state(0,false),user_id:'clear-owner-B'}),()=>{}),/clear_unavailable/);
 await assert.rejects(runClear(start,async()=>finish('cloud_only'),()=>{}),/clear_unavailable/);
 const resumed={...start,scope:'cloud_only'};
 await assert.rejects(runClear(resumed,async()=>finish('all_reading_data'),()=>{}),/clear_unavailable/);
 assert.deepEqual(await runClear(resumed,async()=>finish('cloud_only'),()=>{}),finish('cloud_only'));
});
test('clear card, confirmation and progress reuse existing Console styles with complete translations',async()=>{
 const read=path=>readFile(new URL('../'+path,import.meta.url),'utf8');
 const html=await read('public/console/orna/data/index.html');
 assert.match(html,/id="clear-card"[^>]+hidden/);assert.match(html,/id="clear-password" type="password"/);
 assert.match(html,/id="clear-bar"/);assert.match(html,/Clear all reading data/);
 assert.match(html,/library, categories, reading progress and Reading Activity/);
 assert.match(html,/PDFs stored in Orna Cloud/);
 assert.match(html,/This cannot be undone/);
 assert.match(html,/Offline devices apply the change when they reconnect/);
 assert.match(html,/original PDF files on your computer/);
 assert.match(html,/data added after clearing/);
 assert.match(html,/Cloud Sync settings stay the same/);
 assert.match(html,/Closing this page stops clearing/);
 assert.match(html,/id="clear-submit"/);
 const context={};runInNewContext(await read('public/assets/site-i18n-catalog.js'),context);
 const texts=['Your signed-in account changed. Reload the page to continue.','Clear all reading data','Clear all reading data?','Confirm clear','Continue clearing','Clearing interrupted','{0} items remaining','Cloud data cleared. Devices will apply the change when they next connect. Cloud Sync settings stay the same.'];
 for(const path of ['public/privacy/index.html','public/privacy/en/index.html','public/products/orna/documentation/index.html']){
  const page=await read(path);
  const paragraph=page.match(/<p>([^<>]*Clear all reading data[^<>]*)<\/p>/)?.[1];
  assert.ok(paragraph,path);
  texts.push(paragraph);
 }
 for(const text of html.matchAll(/<p[^>]*>([^<>]*(?:Reading Activity|cannot be undone|PDF files on your computer)[^<>]*)<\/p>/g))texts.push(text[1]);
 for(const locale of ['zh-CN','zh-TW','ja'])for(const text of texts)assert.ok(context.SwordLabTranslations[locale][text],locale+': '+text);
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
