import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
const assets=new URL('../public/assets/',import.meta.url);
const read=name=>readFile(new URL(name,assets),'utf8');
test('four locale catalogs and browser fallback use stable preferences and interpolation',async()=>{
  const values=new Map();
  const context={navigator:{languages:['fr-FR','ja-JP']},localStorage:{getItem:key=>values.get(key),setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)}};
  runInNewContext(await read('site-i18n-catalog.js'),context);
  runInNewContext(await read('site-i18n.js'),context);
  const i=context.SwordLabI18n;
  assert.equal(i.locale,'ja');
  assert.equal(i.resolveLocale(['zh-Hant-HK']),'zh-TW');
  assert.equal(i.resolveLocale(['zh-SG']),'zh-CN');
  assert.equal(i.resolveLocale(['fr-FR']),'en');
  assert.equal(i.t('Sign in'),'サインイン');
  assert.equal(i.t('Account: {0}','<reader>'),'アカウント：<reader>');
  i.setPreference('zh-TW');
  assert.equal(i.locale,'zh-TW');
  assert.equal(i.t('Sign in'),'登入');
  assert.equal(i.t('Not a translation key'),'Not a translation key');
  i.setPreference('zh-CN');
  assert.equal(i.t('Sign in'),'登录');
  i.setPreference('en');
  assert.equal(i.t('Sign in'),'Sign in');
  i.setPreference('auto');
  assert.equal(i.locale,'ja');
});
test('all public product and account pages use the shared locale bootstrap',async()=>{
  for(const page of ['index.html','products/orna/index.html','products/orna/download/index.html','products/orna/documentation/index.html','account/index.html','console/index.html','console/orna/index.html','privacy/index.html']){
    const html=await readFile(new URL('../public/'+page,import.meta.url),'utf8');
    assert.match(html,/<script src="\/assets\/site-i18n-catalog.js"><\/script>/);
    assert.match(html,/<script src="\/assets\/site-i18n.js"><\/script>/);
    assert.match(html,/<script src="\/assets\/site-i18n-page.js"><\/script>/);
  }
});
test('all translated catalogs cover the same strings and preserve placeholders',async()=>{
  const context={};runInNewContext(await read('site-i18n-catalog.js'),context);
  const catalogs=context.SwordLabTranslations;
  const keys=Object.keys(catalogs['zh-CN']).sort();
  const placeholders=s=>[...s.matchAll(/\{\d+\}/g)].map(m=>m[0]).sort();
  for(const lang of ['zh-CN','zh-TW','ja']){
    assert.deepEqual(Object.keys(catalogs[lang]).sort(),keys);
    for(const key of keys){assert.ok(catalogs[lang][key],lang+': '+key);assert.deepEqual(placeholders(catalogs[lang][key]),placeholders(key),lang+': '+key);}
  }
});
test('changing language updates existing bound state without replacing user content',async()=>{
  const context={navigator:{language:'en'},document:{documentElement:{lang:'',dataset:{}}}};
  runInNewContext(await read('site-i18n-catalog.js'),context);
  runInNewContext(await read('site-i18n.js'),context);
  const i=context.SwordLabI18n, status={isConnected:true}, user={textContent:'user@example.com'}, rich={isConnected:true,replaceChildren(...children){this.children=children;}};
  i.bindText(status,'Saving…');i.bindRichText(rich,'Check {0} for your verification link. It expires in one hour.',user);
  i.setPreference('ja');assert.equal(status.textContent,'保存中…');assert.equal(context.document.documentElement.lang,'ja');assert.equal(rich.children[1],user);
  i.setPreference('zh-TW');assert.equal(status.textContent,'正在儲存…');assert.equal(rich.children[1],user);assert.equal(user.textContent,'user@example.com');
  i.setPreference('en');assert.equal(status.textContent,'Saving…');
});

test('Chinese brand phrases are continuous, natural, and use Chinese punctuation',async()=>{
  const context={};runInNewContext(await read('site-i18n-catalog.js'),context);
  const c=context.SwordLabTranslations;
  for(const lang of ['zh-CN','zh-TW']){
    assert.equal(c[lang]['Every page.']+c[lang]['Remembered.'],lang==='zh-CN'?'每一页，皆有迹可循':'每一頁，皆有跡可循');
    assert.equal(c[lang]['.'],'。');
    for(const key of ['Your browser.','Your reading.','All devices.'])assert.match(c[lang][key],/，$/);
    for(const value of Object.values(c[lang]))assert.doesNotMatch(value,/\uFFFD|。 +[\u3400-\u9fff]/);
  }
  for(const catalog of Object.values(c))assert.ok(!Object.hasOwn(catalog,'Store links will be added when available.'));
});

test('removed promotional copy is absent from every locale catalog',async()=>{
  const context={};runInNewContext(await read('site-i18n-catalog.js'),context);
  for(const catalog of Object.values(context.SwordLabTranslations)){
    for(const key of ['Save webpages and PDFs. Keep your progress. Read on your terms.','Orna Cloud available','Illustrative previews · Orna Cloud is available. Google Drive and Evernote are planned.'])assert.ok(!Object.hasOwn(catalog,key));
  }
});

test('every canonical privacy paragraph has complete translations',async()=>{
  const context={};runInNewContext(await read('site-i18n-catalog.js'),context);
  const html=await readFile(new URL('../public/privacy/index.html',import.meta.url),'utf8');
  const section=html.match(/<section id="privacy-policy">([\s\S]*?)<\/section>/)[1];
  const keys=[...section.matchAll(/<(?:h2|p)>([^<>]+)<\/(?:h2|p)>/g)].map(m=>m[1].trim());
  assert.equal(keys.length,11);
  for(const locale of ['zh-CN','zh-TW','ja']){
    const catalog=context.SwordLabTranslations[locale];
    for(const key of keys)assert.ok(catalog[key]&&catalog[key]!==key,locale+': '+key);
    assert.ok(catalog['Translations of this Privacy Policy are provided for reference only. In the event of any inconsistency or ambiguity between a translation and the English original, the English original shall prevail.']);
    assert.ok(catalog['View the English original']);
    assert.ok(!Object.hasOwn(catalog,'The English version is authoritative.'));
    assert.ok(catalog['For account deletion or privacy questions, contact SwordLab:']);
  }
});

test('Chinese studio slogan matches the approved brand copy',async()=>{
  const context={};runInNewContext(await read('site-i18n-catalog.js'),context);
  const c=context.SwordLabTranslations;
  assert.equal(c['zh-CN']['Software, designed with humanity.'],'以人为本，设计有温度的软件');
  assert.equal(c['zh-TW']['Software, designed with humanity.'],'以人為本，設計有溫度的軟體');
  assert.equal(c['zh-CN']['SwordLab - Software, designed with humanity'],'SwordLab — 以人为本，设计有温度的软件');
});

test('Japanese brand copy reads naturally and preserves the book title as the link',async()=>{
  const context={};runInNewContext(await read('site-i18n-catalog.js'),context);
  const ja=context.SwordLabTranslations.ja;
  assert.equal(ja['Software, designed with humanity.'],'人に寄り添う、温もりのあるソフトウェア');
  assert.equal(ja['Every page.']+ja['Remembered.'],'一ページずつ、記憶に刻む');
  assert.equal(ja['The Second Battle of Mag Tuired'],'『第二次マグ・トゥレドの戦い』');
  assert.equal(ja['All devices.']+ja['Same page.'],'デバイスを越えて、同じページから');
  assert.equal(ja['Orna.'],'Orna');
});
