import test from 'node:test';
import assert from 'node:assert/strict';
import {createR2PdfProvider} from '../src/products/orna/r2-pdf-provider.mjs';

test('R2 provider preserves bounded PDF I/O and multipart operations',async()=>{
  const calls=[];
  const bucket=Object.fromEntries(['head','get','put','delete','createMultipartUpload','resumeMultipartUpload'].map(method=>[method,(...args)=>{calls.push([method,...args]);return method;}]));
  const provider=createR2PdfProvider({ORNA_STORAGE:bucket});
  assert.equal(provider.id,'orna_cloud');
  assert.equal(provider.stat('a'), 'head');
  assert.equal(provider.read('a',{range:{offset:0,length:5}}),'get');
  assert.equal(provider.write('a','%PDF-'),'put');
  assert.equal(provider.remove(['a','b']),'delete');
  assert.equal(provider.startMultipart('a'),'createMultipartUpload');
  assert.equal(provider.resumeMultipart('a','upload'),'resumeMultipartUpload');
  const metadata={httpMetadata:{contentType:'application/pdf',cacheControl:'private, no-store'}};
  assert.deepEqual(calls,[['head','a'],['get','a',{range:{offset:0,length:5}}],['put','a','%PDF-',metadata],['delete',['a','b']],['createMultipartUpload','a',metadata],['resumeMultipartUpload','a','upload']]);
  assert.equal(provider.signingReady,false);
});

test('R2 provider signs private read and exact-size part URLs without changing the client contract',async()=>{
  const provider=createR2PdfProvider({ORNA_STORAGE:{},ORNA_R2_ACCOUNT_ID:'a'.repeat(32),ORNA_R2_ACCESS_KEY_ID:'b'.repeat(32),ORNA_R2_SECRET_ACCESS_KEY:'c'.repeat(64)});
  assert.equal(provider.signingReady,true);
  const key='owner/record/generation/书 #1.pdf';
  const read=new URL(await provider.signRead(key));
  assert.equal(read.hostname,'a'.repeat(32)+'.r2.cloudflarestorage.com');
  assert.equal(decodeURIComponent(read.pathname),'/orna-storage/'+key);
  assert.equal(read.searchParams.get('X-Amz-Expires'),'7200');
  assert.ok(read.searchParams.get('X-Amz-Signature'));
  const part=new URL(await provider.signPart(key,'upload+id',3,123));
  assert.equal(part.searchParams.get('uploadId'),'upload+id');
  assert.equal(part.searchParams.get('partNumber'),'3');
  assert.equal(part.searchParams.get('X-Amz-Expires'),'600');
  assert.match(part.searchParams.get('X-Amz-SignedHeaders'),/content-length/);
  assert.ok(part.searchParams.get('X-Amz-Signature'));
});
