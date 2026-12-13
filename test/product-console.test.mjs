import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
const read=path=>readFile(new URL('../'+path,import.meta.url),'utf8');

test('product console has one page heading and a single compact management link',async()=>{
  const html=await read('public/console/index.html');
  assert.match(html,/<title>Product List — SwordLab<\/title>/);
  assert.match(html,/<h1 class="console-heading">Product List<\/h1>/);
  assert.equal([...html.matchAll(/<h1\b/g)].length,1);
  assert.doesNotMatch(html,/console-identity|console-brand|console-label|Your products/);
  const css=await read('public/assets/account.css');
  assert.doesNotMatch(css,/\.console-(?:identity|brand|label)\b/);
  assert.match(css,/\.console-heading\{[^}]*border-bottom:1px solid var\(--line\)/);
  assert.match(html,/<span id="orna-product-status" class="product-status" hidden><\/span>/);
  assert.doesNotMatch(html,/Manage your SwordLab products in one place\.|Manage your reading experience and cloud synchronization\.|product-card-footer/);
  assert.match(html,/<a class="product-card" href="\/console\/orna\/" aria-label="Manage Orna" id="orna-product-action">[\s\S]*?Browser-native reading companion[\s\S]*?<span id="orna-product-action-label">Manage<\/span>[\s\S]*?<\/a>/);
});
test('compact product console copy is translated in all supported locales',async()=>{
  const context={};
  runInNewContext(await read('public/assets/site-i18n-catalog.js'),context);
  const c=context.SwordLabTranslations;
  for(const [locale,title,slogan,manage] of [
    ['zh-CN','产品列表','浏览器原生阅读伴侣','管理'],
    ['zh-TW','產品列表','瀏覽器原生閱讀伴侶','管理'],
    ['ja','製品一覧','ブラウザーで使う読書ツール','管理'],
  ]){
    assert.equal(c[locale].SwordLab,"SwordLab");
    assert.equal(c[locale]['Product List'],title);
    assert.equal(c[locale]['Product List — SwordLab'],title+' — SwordLab');
    assert.equal(c[locale]['Browser-native reading companion'],slogan);
    assert.equal(c[locale].Manage,manage);
    for(const key of ['Product Console','Product Console — SwordLab','Your products','Products — SwordLab','SWORDLAB · CONSOLE','Manage your SwordLab products in one place.','Manage your reading experience and cloud synchronization.','Manage product'])assert.ok(!Object.hasOwn(c[locale],key));
  }
});

test('all product management pages retain the full Orna website navigation',async()=>{
  const header=html=>html.match(/<header class="site-header">[\s\S]*?<\/header>/)[0];
  const expected=header(await read('public/products/orna/index.html'))
    .replace(' aria-current="page"','')
    .replace('class="nav-console" href="/console/" hidden','class="nav-console" href="/console/" aria-current="page" hidden');
  for(const path of ['console','console/orna','console/orna/subscription','console/orna/devices','console/orna/authorizations','console/orna/data']){
    const html=await read('public/'+path+'/index.html');
    assert.equal(header(html),expected,path);
    assert.match(html,/<script src="\/assets\/site\.js" defer><\/script>/);
  }
});
