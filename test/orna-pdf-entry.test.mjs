import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.mjs';

const origin='https://swordlab.dev';
const path=key=>'/orna/pdf/'+key+'.pdf';
const key='A'.repeat(43);
const entry=path(key);
const request=(url,init)=>worker.fetch(new Request(origin+url,init),{},{});

test('private navigation returns one fixed inline notice without any account, asset or storage bindings',async()=>{
  const response=await request(entry);
  assert.equal(response.status,200);
  const headers=response.headers;
  assert.equal(headers.get('content-type'),'application/pdf');
  assert.match(headers.get('content-disposition'),/^inline\b/);
  assert.match(headers.get('cache-control'),/no-store/);
  assert.match(headers.get('x-robots-tag'),/noindex/);
  assert.equal(headers.get('referrer-policy'),'no-referrer');
  assert.equal(headers.get('x-content-type-options'),'nosniff');
  for(const name of ['location','set-cookie','access-control-allow-origin'])assert.equal(headers.get(name),null);
  const pdf=Buffer.from(await response.arrayBuffer());
  assert.ok(pdf.length<4096);
  assert.equal(headers.get('content-length'),String(pdf.length));
  const text=pdf.toString('latin1');
  assert.match(text,/^%PDF-1\.\d/);
  assert.equal(text.match(/\/Type \/Page\b/g)?.length,1);
  assert.match(text,/Orna/);
  assert.match(text,/Sign in/);
  assert.match(text,/bookshelf/);
  assert.doesNotMatch(text,/https?:|\/(?:URI|JavaScript|OpenAction|EmbeddedFile)\b|ticket=|X-Amz-/i);
  assert.ok(!text.includes(key));
  const start=Number(text.match(/startxref\n(\d+)\n%%EOF\n?$/)[1]);
  assert.equal(text.slice(start,start+4),'xref');
  for(const [i,match] of [...text.matchAll(/^(\d{10}) 00000 n /gm)].entries()){
    assert.ok(text.slice(Number(match[1])).startsWith((i+1)+' 0 obj\n'));
  }

  const other=await request(path('_-'.repeat(21)+'8'),{headers:{cookie:'session=ignored',authorization:'Bearer '+'b'.repeat(43),range:'bytes=0-50'}});
  assert.equal(other.status,200);
  assert.deepEqual([...other.headers],[...headers]);
  assert.deepEqual(Buffer.from(await other.arrayBuffer()),pdf);
  const anchored=await request(entry+'#page=17');
  assert.deepEqual(Buffer.from(await anchored.arrayBuffer()),pdf);
  const head=await request(entry,{method:'HEAD'});
  assert.equal(head.status,200);
  assert.deepEqual([...head.headers],[...headers]);
  assert.equal(head.body,null);
});

test('only canonical private reader addresses on the site accept GET and HEAD',async()=>{
  for(const invalid of ['/orna/pdf','/orna/pdf/',path(key.slice(1)),path(key+'A'),path(key.slice(1)+'B'),path('%41'+key.slice(1)),
    entry.replace('/orna/','/Orna/'),entry.replace('pdf/','pdf%2F'),entry+'/',entry+'?ticket=wrong',entry+'?']){
    assert.equal((await request(invalid)).status,404,invalid);
  }
  for(const method of ['POST','PUT','DELETE','OPTIONS']){
    const denied=await request(entry,{method});
    assert.equal(denied.status,405);
    assert.equal(denied.headers.get('allow'),'GET, HEAD');
  }
  assert.equal((await worker.fetch(new Request('https://other.example'+entry),{},{})).status,403);
});
