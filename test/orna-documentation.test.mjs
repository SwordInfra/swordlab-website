import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
const read=p=>readFile(new URL('../public/'+p,import.meta.url),'utf8');
test('Orna documentation is public, linked from product pages only and has navigable user topics',async()=>{
  const [home,product,download,doc]=await Promise.all(['index.html','products/orna/index.html','products/orna/download/index.html','products/orna/documentation/index.html'].map(read));
  assert.doesNotMatch(home.split('</header>')[0],/nav-docs/);
  for(const html of [product,download,doc])assert.match(html.split('</header>')[0],/class="nav-docs" href="\/products\/orna\/documentation\/"/);
  assert.match(doc,/class="nav-docs"[^>]+aria-current="page"/);
  assert.match(doc,/<h1[^>]*>Documentation<\/h1>/);
  for(const id of ['getting-started','save-records','my-records','continue-reading','cloud-sync','pdf-storage','backup','settings','faq']){
    assert.match(doc,new RegExp('href="#'+id+'"'));
    assert.match(doc,new RegExp('id="'+id+'"'));
  }
  assert.match(doc,/no account/i);
  assert.match(doc,/Google Drive and Evernote.*planned/i);
  assert.match(doc,/permanently deletes/i);
  assert.match(doc,/Orna can remember the current page/i);
  assert.doesNotMatch(doc,/\bChrome\b/i);
  assert.doesNotMatch(doc,/\b(?:R2|D1|SQLite|ETag|API endpoint|IndexedDB|CAS)\b/);
});

test('guide illustrations exist, are accessible and reflect released controls',async()=>{
  const doc=await read('products/orna/documentation/index.html');
  const figures=[...doc.matchAll(/<figure[^>]*><img src="([^"]+)" width="(\d+)" height="(\d+)" alt="([^"]+)"/g)];
  assert.ok(figures.length>=9);
  for(const [,path,w,h,alt] of figures){
    const svg=await read(path.slice(1));
    assert.ok(svg.includes('viewBox="0 0 '+w+' '+h+'"'),path);
    assert.ok(alt.length>20);
  }
  assert.match(await read('assets/orna-guide/cloud-states.svg'),/M17\.5 19H9a7 7 0 1 1 6\.71-9/);
});

test('studio Explore Orna opens the product page with Documentation navigation',async()=>{
  const home=await read('index.html');
  const product=await read('products/orna/index.html');
  assert.match(home,/<a class="primary" href="\/products\/orna\/">Explore Orna/);
  assert.match(product,/<a class="primary" href="#features">Explore Orna/);
  assert.match(product,/<a class="nav-docs" href="\/products\/orna\/documentation\/">Documentation/);
});

test('documentation describes only current browser-managed installation and updates',async()=>{
  const doc=await read('products/orna/documentation/index.html');
  assert.doesNotMatch(doc,/unpacked extension|developer mode|native host|companion app|legacy installer|\.dmg/i);
  assert.match(doc,/browser checks for signed updates/);
  assert.match(doc,/Microsoft Edge on macOS or Windows/);
});
