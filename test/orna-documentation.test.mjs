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
  for(const id of ['getting-started','save-records','reading-activity','my-records','continue-reading','orna-reader','ai-tools','cloud-sync','pdf-storage','data-management','settings','faq']){
    assert.match(doc,new RegExp('href="#'+id+'"'));
    assert.match(doc,new RegExp('id="'+id+'"'));
  }
  assert.match(doc,/no account/i);
  assert.doesNotMatch(doc,/Evernote|sync-mode\.svg/i);
  assert.match(doc,/Off and Orna Cloud/);
  assert.match(doc,/Google Drive and Dropbox are planned options for PDF files/);
  assert.match(doc,/Online PDFs.*Plus and Pro/);
  assert.match(doc,/Local PDFs.*Pro/);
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
    const image=await readFile(new URL('../public'+path,import.meta.url));
    if(path.endsWith('.png')){
      assert.equal(image.toString('hex',0,8),'89504e470d0a1a0a',path);
      assert.deepEqual([image.readUInt32BE(16),image.readUInt32BE(20)],[Number(w),Number(h)],path);
    }else{
      assert.ok(image.toString().includes('viewBox="0 0 '+w+' '+h+'"'),path);
    }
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
  assert.match(doc,/151 or later/);
  assert.match(doc,/Reload policies.*Policies are ready/);
  assert.match(doc,/Grant access.*Allow access to file URLs.*Get started/);
  assert.match(doc,/Software Update.*Check for updates.*release notes/i);
  assert.match(doc,/Microsoft Edge or Google Chrome on macOS or Windows/);
});

test('local PDF guide documents automatic source restoration, cloud-first reading and both storage switches',async()=>{
  const doc=await read('products/orna/documentation/index.html');
  const catalog=await read('assets/site-i18n-catalog.js');
  const {runInNewContext}=await import('node:vm');
  const context={};runInNewContext(catalog,context);
  const section=doc.match(/<section id="pdf-storage"[\s\S]*?<\/section>/)[0];
  assert.match(section,/Store online PDFs/);
  assert.match(section,/Sync local PDFs/);
  assert.match(section,/Original URL.*Cloud URL/);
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
  for(const file of ['index.html','products/orna/index.html','products/orna/pricing/index.html','products/orna/documentation/index.html','privacy/index.html','privacy/en/index.html']){
    assert.doesNotMatch(await read(file),/Export backup|Import backup|Backup and restore|manually export or import JSON backups/i,file);
  }
});

test('local PDFs use the browser popup and the library omits retired controls and document counters',async()=>{
  const guide=await read('products/orna/documentation/index.html');
  const save=guide.match(/<section id="save-records"[^]*?<\/section>/)[0];
  assert.match(save,/open the local PDF in your browser/i);
  assert.match(save,/Allow access to file URLs/);
  assert.match(save,/Add current record/);
  assert.doesNotMatch(guide.match(/<section id="my-records"[^]*?<\/section>/)[0],/Add record|Opens:|Read for ~/i);
  assert.doesNotMatch(guide,/Browse files|Add record → Add link|add-link\.svg|history shows opens|recorded reading duration/i);
  for(const path of ['index.html','products/orna/index.html']){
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

test('the guide separates reading activity, saved records, Reader and opt-in model requests',async()=>{
  const guide=await read('products/orna/documentation/index.html');
  const section=id=>guide.split('<section id="'+id+'"')[1].split('</section>')[0];
  const activity=section('reading-activity'),reader=section('orna-reader'),ai=section('ai-tools');
  assert.match(activity,/Recently read.*four/i);
  assert.match(activity,/Bookshelves/);
  assert.match(activity,/30 days/);
  assert.match(guide,/Opening a PDF alone does not add it to your library or upload it/);
  assert.match(section('cloud-sync'),/including Free.*daily reading time.*Plus or Pro/);
  assert.match(section('my-records'),/30 seconds.*page one/);
  assert.match(reader,/Ctrl.*F.*Command.*F/);
  assert.match(reader,/Highlight/);
  assert.match(reader,/saved PDF/i);
  assert.match(ai,/href="\/console\/orna\/reading\/#ai-model"/);
  assert.match(ai,/DeepSeek/);
  assert.match(ai,/before you ask.*question/i);
  assert.match(ai,/excerpts.*link/i);
  assert.match(section('data-management'),/daily reading time/);
  assert.match(section('data-management'),/PDF files or highlights/);
});
