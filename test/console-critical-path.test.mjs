import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {setCopy} from '../public/assets/site-copy.mjs';
const source=(await readFile(new URL('../public/assets/console.js',import.meta.url),'utf8')).replace(/^import .*;\n/gm,'');
async function run(status,session={user:{emailVerified:true}}){
 const nodes=Object.fromEntries(['console-message','console-retry','console-products','orna-product-action','orna-product-status','orna-product-action-label'].map(id=>[id,{dataset:{},querySelector:()=>({}),setAttribute(){},removeAttribute(){}}]));
 const calls=[],redirects=[];let retain=0;
 const fetch=async path=>{
  calls.push(path);
  if(path.endsWith('/status'))return Response.json(status.body??{}, {status:status.code});
  if(path.endsWith('/config'))return Response.json({mode:'waitlist'});
  if(path.endsWith('/get-session'))return Response.json(session);
  throw Error('Unexpected request');
 };
 const exec=new Function('document','fetch','location','window','setCopy','initializeAuthenticatedRetain','return (async()=>{'+source+'})()');
 await exec({getElementById:id=>nodes[id]},fetch,{replace:p=>redirects.push(p)},{addEventListener(){}},setCopy,()=>{retain++;});
 return {nodes,calls,redirects,retain};
}
const base='/api/products/orna/admission/v1/status';
test('configured console loads all admission states with one critical API request',async()=>{
 for(const state of ['not_applied','pending','approved','activated','expired','revoked','open']){
  const result=await run({code:200,body:{mode:state==='open'?'open':'waitlist',status:state==='open'?'approved':state}});
  assert.deepEqual(result.calls,[base]);
  assert.equal(result.nodes['console-products'].hidden,false);
  assert.equal(result.nodes['orna-product-action'].dataset.admissionState,state);
  assert.equal(result.retain,state==='activated'?1:0);
 }
});
test('401 redirects and 503 fails closed without displaying product',async()=>{
 for(const code of [401,503]){
  const r=await run({code});
  assert.deepEqual(r.calls,[base]);assert.equal(r.nodes['console-products'].hidden,true);
  assert.deepEqual(r.redirects,code===401?['/account/']:[]);assert.equal(r.retain,0);
 }
});
test('legacy 404 requires verified session before displaying product',async()=>{
 for(const session of [{user:{emailVerified:true}},null,{user:{emailVerified:false}}]){
  const r=await run({code:404},session);
  assert.deepEqual(r.calls,[base,'/api/auth/get-session']);
  assert.equal(r.nodes['console-products'].hidden,!session?.user?.emailVerified);
  assert.equal(r.retain,session?.user?.emailVerified?1:0);
 }
});
