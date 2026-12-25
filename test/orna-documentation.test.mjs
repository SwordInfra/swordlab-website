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
  for(const id of ['getting-started','save-records','my-records','continue-reading','cloud-sync','pdf-storage','data-management','settings','faq']){
    assert.match(doc,new RegExp('href="#'+id+'"'));
    assert.match(doc,new RegExp('id="'+id+'"'));
  }
  assert.match(doc,/no account/i);
  assert.doesNotMatch(doc,/evernote/i);
  assert.match(doc,/Google Drive and Dropbox.*PDF storage.*planned/i);
  assert.match(doc,/Cloud and local data are retained/i);
  assert.match(doc,/Orna can remember the current page/i);
  assert.match(doc,/Orna Reader is available on all plans/);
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
  assert.match(doc,/Microsoft Edge or Google Chrome on macOS or Windows/);
});

test('local PDF guide documents automatic source restoration, cloud-first reading and both storage switches',async()=>{
  const doc=await read('products/orna/documentation/index.html');
  const catalog=await read('assets/site-i18n-catalog.js');
  const {runInNewContext}=await import('node:vm');
  const context={};runInNewContext(catalog,context);
  const section=doc.match(/<section id="pdf-storage"[\s\S]*?<\/section>/)[0];
  assert.match(section,/Sync local PDFs for local files or Store online PDFs for online files/);
  assert.match(section,/Orna opens the cloud copy first when available/);
  assert.match(section,/original local file if accessible/);
  assert.doesNotMatch(doc,/relink|Local PDF file upload is not available/i);
  assert.doesNotMatch(await readFile(new URL('../docs/orna-library.md',import.meta.url),'utf8'),/must relink/);
  const revised=[...section.matchAll(/<(?:p|li|figcaption)>([^<>]+)<\/(?:p|li|figcaption)>/g)].map(m=>m[1]);
  for(const [locale,strings] of Object.entries(context.SwordLabTranslations)){
    for(const key of revised)assert.ok(strings[key]&&strings[key]!==key,locale+': '+key);
    for(const key of Object.keys(strings))assert.doesNotMatch(key,/relink|Local PDF file upload is not available/i);
  }
});


test('cloud data export replaces local backup and import in all public product surfaces',async()=>{
  const guide=await read('products/orna/documentation/index.html');
  assert.match(guide,/href="\/console\/orna\/data\/"/);
  assert.match(guide,/does not restore records/);
  assert.match(guide,/unsynchronized local-only records/);
  for(const file of ['index.html','products/orna/index.html','products/orna/pricing/index.html','products/orna/documentation/index.html','privacy/index.html','privacy/en/index.html','assets/orna-guide/settings.svg']){
    assert.doesNotMatch(await read(file),/Export backup|Import backup|Backup and restore|manually export or import JSON backups/i,file);
  }
});

test('local PDFs use the browser popup and the library omits retired controls and document counters',async()=>{
  const guide=await read('products/orna/documentation/index.html');
  const save=guide.match(/<section id="save-records"[^]*?<\/section>/)[0];
  assert.match(save,/open the local PDF in your browser/i);
  assert.match(save,/Allow access to file URLs/);
  assert.match(save,/Add current record/);
  assert.doesNotMatch(guide,/Browse files|Add record → Add link|add-link\.svg|history shows opens|recorded reading duration/i);
  for(const path of ['index.html','products/orna/index.html','assets/orna-guide/library.svg','assets/orna-guide/resume.svg']){
    assert.doesNotMatch(await read(path),/Add record|Opens:|Read for ~/i,path);
  }
  const {runInNewContext}=await import('node:vm');
  const context={};runInNewContext(await read('assets/site-i18n-catalog.js'),context);
  const keys=[...guide.matchAll(/<p>([^<>]*(?:local PDF in your browser|Reading Activity)[^<>]*)<\/p>/g)].map(m=>m[1]);
  assert.ok(keys.length>=2);
  for(const [locale,catalog] of Object.entries(context.SwordLabTranslations)){
    for(const key of keys)assert.ok(catalog[key]&&catalog[key]!==key,locale+': '+key);
  }
});

test('the guide and privacy policy explain the scope of Reading Activity',async()=>{
  const guide=await read('products/orna/documentation/index.html');
  assert.match(guide,/Turning sync off:<\/strong>[^<]*Reading Activity continues to sync while signed in/);
  for(const page of ['privacy/index.html','privacy/en/index.html']){
    const html=await read(page);
    assert.doesNotMatch(html,/open counts, reading duration|pauses synchronization on all Orna devices/);
    assert.match(html,/locally.*reading status/);
    assert.doesNotMatch(html,/open counts, reading duration/);
    assert.match(html,/account-level period summaries/);
    assert.match(html,/regardless of subscription or Cloud Sync settings/);
  }
});

test('Orna Reader opens browser PDFs without automatically adding unsaved files',async()=>{
  const obsolete=/browser’s own PDF reader|native PDF reader|In Edge,|only applies to Edge|PDFs opened through Orna|pdfSQLite|About Orna Reader/i;
  for(const file of ['index.html','products/orna/index.html','products/orna/documentation/index.html','privacy/index.html','privacy/en/index.html','assets/site-i18n-catalog.js']){
    const html=await read(file);
    assert.doesNotMatch(html,obsolete,file);
    assert.match(html,/Orna Reader/,file);
  }
  const guide=await read('products/orna/documentation/index.html');
  assert.match(guide,/PDFs open automatically in Orna Reader/);
  assert.match(guide,/embedded.*downloads/i);
  const privacy=await read('privacy/en/index.html');
  assert.match(privacy,/unsaved PDF.*locally.*library.*upload/i);
});
