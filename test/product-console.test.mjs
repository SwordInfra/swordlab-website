import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
const read=path=>readFile(new URL('../'+path,import.meta.url),'utf8');

test('product console has a prominent identity and a single compact management link',async()=>{
  const html=await read('public/console/index.html');
  assert.match(html,/<div class="console-identity">[\s\S]*?<span class="console-brand">SwordLab<\/span>[\s\S]*?<span class="console-label">Console<\/span>/);
  assert.match(html,/<h1>Your products<\/h1>/);
  assert.match(html,/<span id="orna-product-status" class="product-status" hidden><\/span>/);
  assert.doesNotMatch(html,/Manage your SwordLab products in one place\.|Manage your reading experience and cloud synchronization\.|product-card-footer/);
  assert.match(html,/<a class="product-card" href="\/console\/orna\/" aria-label="Manage Orna" id="orna-product-action">[\s\S]*?Browser-native reading companion[\s\S]*?<span id="orna-product-action-label">Manage<\/span>[\s\S]*?<\/a>/);
});
test('compact product console copy is translated in all supported locales',async()=>{
  const context={};
  runInNewContext(await read('public/assets/site-i18n-catalog.js'),context);
  const c=context.SwordLabTranslations;
  for(const [locale,consoleLabel,slogan,manage] of [
    ['zh-CN','控制台','浏览器原生阅读伴侣','管理'],
    ['zh-TW','控制台','瀏覽器原生閱讀伴侶','管理'],
    ['ja','コンソール','ブラウザーで使う読書ツール','管理'],
  ]){
    assert.equal(c[locale].SwordLab,"SwordLab");
    assert.equal(c[locale].Console,consoleLabel);
    assert.equal(c[locale]['Browser-native reading companion'],slogan);
    assert.equal(c[locale].Manage,manage);
    for(const key of ['SWORDLAB · CONSOLE','Manage your SwordLab products in one place.','Manage your reading experience and cloud synchronization.','Manage product'])assert.ok(!Object.hasOwn(c[locale],key));
  }
});
