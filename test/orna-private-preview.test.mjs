import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPair,exportJWK,SignJWT} from 'jose';
import worker from '../src/index.mjs';

const root='/admin/orna/preview/';
const origin='https://swordlab.dev';
test('retired previews fail closed; only the separate Access-protected Paddle sandbox survives',async()=>{
 const env={AUTH_DB:{prepare(){assert.fail('retired preview must not read the database');}},ASSETS:{fetch(){assert.fail('retired preview must not fetch assets');}},ADMIN_ACCESS_TEAM_DOMAIN:'https://retired-preview.cloudflareaccess.com',ADMIN_ACCESS_AUD:'a'.repeat(64)};
 const oldFetch=globalThis.fetch;
 const {publicKey,privateKey}=await generateKeyPair('RS256');
 const jwk={...await exportJWK(publicKey),kid:'retired',alg:'RS256',use:'sig'};
 globalThis.fetch=async(input,init)=>String(input)===env.ADMIN_ACCESS_TEAM_DOMAIN+'/cdn-cgi/access/certs'?Response.json({keys:[jwk]}):oldFetch(input,init);
 try{
  const token=await new SignJWT({}).setProtectedHeader({alg:'RS256',kid:'retired'}).setIssuer(env.ADMIN_ACCESS_TEAM_DOMAIN).setAudience(env.ADMIN_ACCESS_AUD).setSubject('operator').setIssuedAt().setExpirationTime('5m').sign(privateKey);
  const request=(path,method='GET',authorized=false,host=origin)=>worker.fetch(new Request(host+path,{method,headers:authorized?{'cf-access-jwt-assertion':token}:{}}),env,{});
  for(const path of [root.slice(0,-1),root,root+'pricing/',root+'install/',root+'subscription/?user_id=other',root+'billing.css',root+'unknown/']){
   assert.equal((await request(path)).status,403,path);
   for(const method of ['GET','HEAD','POST']){
    const response=await request(path,method,true);
    assert.equal(response.status,404,path+' '+method);
    assert.match(response.headers.get('cache-control'),/no-store/);
   }
  }
  assert.equal((await request(root,'GET',true,'https://preview.example.test')).status,403);
  assert.equal((await request(root+'paddle/')).status,403);
  const sandbox=await request(root+'paddle/','GET',true);
  assert.equal(sandbox.status,200);
  assert.match(sandbox.headers.get('cache-control'),/no-store/);
  assert.equal((await request(root+'paddle/status','GET',true)).status,401);
 }finally{globalThis.fetch=oldFetch;}
});
