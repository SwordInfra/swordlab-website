import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.mjs';
import {downloadEnv,downloadObject} from './fixtures/download-signing.mjs';
const id='a'.repeat(32),version='1.0.89',key='orna/crx/releases/'+'b'.repeat(64)+'/Orna-'+version+'.crx';
const xml='<?xml version="1.0" encoding="UTF-8"?>\n<gupdate xmlns="http://www.google.com/update2/response" protocol="2.0"><app appid="'+id+'"><updatecheck codebase="https://assets.swordlab.dev/'+key+'" version="'+version+'"/></app></gupdate>';
test('public update discovery exposes version, identity and notes, independent of auth and installation availability',async()=>{
 const paths=[];
 let feed=xml,missing=false;
 const env={...downloadEnv,AUTH_DB:undefined,ORNA_CRX_EXTENSION_ID:id,DOWNLOADS:{get:async k=>{paths.push(k);return {size:feed.length,text:async()=>feed};},head:async k=>{paths.push(k);return missing?null:downloadObject(k);}}};
 const request=(method='GET',host='https://swordlab.dev')=>worker.fetch(new Request(host+'/api/products/orna/update/version?from='+version,{method}),env,{});
 const response=await request();
 assert.equal(response.status,200);
 assert.deepEqual(await response.json(),{id,version,notes:[]});
 assert.equal(response.headers.get('cache-control'),'no-store');
 assert.deepEqual(paths,['orna/crx/update.xml',key]);
 assert.equal((await request('POST')).status,405);
 assert.equal((await request('GET','https://assets.swordlab.dev')).status,404);
 missing=true;assert.equal((await request()).status,503);
 missing=false;feed=xml.replace(id,'c'.repeat(32));assert.equal((await request()).status,503);
});

const note=(v,previous)=>({version:v,previousVersion:previous,publishedAt:'2026-12-19',locales:Object.fromEntries(['en','zh-CN','zh-TW','ja'].map(l=>[l,{features:['Reader update'],improvements:[],fixes:[]}]))});
test('release notes are anchored to published pointer and bounded by installed version',async()=>{
 const old='1.0.88',notes=new Map([[version,note(version,old)],[old,note(old,'1.0.87')],['1.0.90',note('1.0.90',version)]]);
 const paths=[];
 const env={...downloadEnv,AUTH_DB:undefined,ORNA_CRX_EXTENSION_ID:id,DOWNLOADS:{
  head:async k=>downloadObject(k),
  get:async k=>{paths.push(k);const v=k.match(/^orna\/crx\/notes\/(.+)\.json$/)?.[1];
   const body=k==='orna/crx/update.xml'?xml:notes.has(v)?JSON.stringify(notes.get(v)):null;
   return body===null?null:{size:Buffer.byteLength(body),text:async()=>body};}
 }};
 const req=from=>worker.fetch(new Request('https://swordlab.dev/api/products/orna/update/version?from='+from),env,{});
 assert.deepEqual(await (await req('1.0.87')).json(),{id,version,notes:[notes.get(version),notes.get(old)]});
 assert.ok(!paths.includes('orna/crx/notes/1.0.90.json'));
 assert.deepEqual(await (await req(version)).json(),{id,version,notes:[]});
 notes.set(version,note('1.0.90',old));
 assert.deepEqual(await (await req(old)).json(),{id,version,notes:[]});
 assert.equal((await req('../escape')).status,400);
});

test('history stops after ten entries, never guesses missing predecessors, and fails softly on R2 errors',async()=>{
 const {publishedNotes}=await import('../src/products/orna/release-notes.mjs');
 let count=0;
 const store={get:async key=>{
  count++;
  const v=key.match(/^orna\/crx\/notes\/(.+)\.json$/)?.[1];
  const n=Number(v.split('.')[2]);
  const body=JSON.stringify(note(v,'1.0.'+(n-1)));
  return {size:Buffer.byteLength(body),text:async()=>body};
 }};
 const notes=await publishedNotes(store,'1.0.20','1.0.1');
 assert.equal(notes.length,10);assert.equal(count,10);
 assert.equal(notes.at(-1).version,'1.0.11');
 assert.deepEqual(await publishedNotes({get:async()=>{throw Error('offline');}},'1.0.20','1.0.1'),[]);
 assert.deepEqual(await publishedNotes({get:async()=>({size:32769,text:async()=>assert.fail('oversize')})},'1.0.20','1.0.1'),[]);
});
