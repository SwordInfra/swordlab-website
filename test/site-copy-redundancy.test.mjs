import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const read=path=>readFile(new URL('../'+path,import.meta.url),'utf8');
test('installation verification uses a single progress indicator and explanatory message',async()=>{
  const html=await read('public/products/orna/download/index.html');
  const verify=html.slice(html.indexOf('data-crx-step="verify"'),html.indexOf('data-crx-step="done"'));
  assert.equal((verify.match(/class="crx-spinner"/g)||[]).length,1);
  assert.doesNotMatch(verify,/crx-spinner-small|Checking Orna|>Verifying…<|crx-verification/);
  assert.match(verify,/Confirm the browser’s installation prompt/);
});
test('account authorization and recovery avoid redundant introductory text',async()=>{
  const js=await read('public/assets/account.js');
  assert.doesNotMatch(js,/Choose a secure new password\.|Continue with SwordLab in Orna\./);
  const html=await read('public/account/index.html');
  assert.doesNotMatch(html,/Manage your account password\.|Use your SwordLab account with Orna\. Your reading stays private and under your control\./);
});
test('admission status descriptions provide next steps rather than repeat the heading',async()=>{
  const js=await read('public/assets/orna-admission.js');
  assert.doesNotMatch(js,/Your application is awaiting approval\.|Your invitation has expired\.|This account does not match the invitation\./);
});

test('product instructions omit internal cover details from customer-facing data and guide UI',async()=>{
 const internal=/\b(?:cover|covers|thumbnails?)\b|封面|縮圖|缩略图|表紙|サムネイル/i;
 const data=await read('public/console/orna/data/index.html');
 assert.doesNotMatch(data,internal);
 const guide=await read('public/products/orna/documentation/index.html');
 assert.doesNotMatch(guide,internal);
 assert.match(guide,/src="\/assets\/orna-guide\/data-management\.png"/);
 assert.doesNotMatch(guide,/data-management\.svg/);
});
