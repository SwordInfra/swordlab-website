import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.mjs';

const origin='https://swordlab.dev';
const config={ADMIN_ACCESS_TEAM_DOMAIN:'https://test-team.cloudflareaccess.com',ADMIN_ACCESS_AUD:'a'.repeat(64),BETTER_AUTH_SECRET:'s'.repeat(48),ORNA_CRX_EXTENSION_ID:'a'.repeat(32)};
const req=(path,method='GET',headers={},host=origin)=>new Request(host+path,{method,headers});
const guarded=()=>({...config,AUTH_DB:{prepare(){assert.fail('unexpected database access');}},ASSETS:{fetch(){assert.fail('unexpected static asset access');}},ORNA_STORAGE:{get(){assert.fail('unexpected bucket access');}}});

test('noncanonical protected paths never fall through to static assets',async()=>{
  let assetCalls=0;
  const env={...guarded(),ASSETS:{fetch(){assetCalls++;return new Response('static asset');}}};
  for(const path of ['/%61dmin/orna/','/admin%2Forna/','/%61pi/orna/v1/settings','/admin%2fapi/orna/users','//admin/orna/','/x%2f..%2fadmin/orna/','/%2561dmin/orna/']){
    const response=await worker.fetch(req(path),env,{});
    assert.equal(response.status,404,path);
  }
  assert.equal(assetCalls,0);
  assert.equal((await worker.fetch(req('/products/orna/'),env,{})).status,200);
  assert.equal(assetCalls,1);
});

test('protected routes reject anonymous, wrong-origin and wrong-host requests before storage access',async()=>{
  const env=guarded(),key='A'.repeat(43);
  for(const [path,method] of [
    ['/api/orna/v1/account/me','GET'],['/api/orna/v1/settings','GET'],['/api/orna/v1/settings','POST'],
    ['/api/orna/v1/library/list','POST'],['/api/orna/v1/library/push','POST'],['/api/orna/v1/progress/pull','POST'],['/api/orna/v1/progress/push','POST'],
    ...['','/content','/open','/open-direct','/upload-start','/upload-part','/upload-complete','/upload-abort'].map(op=>['/api/orna/v1/pdf/'+key+op,['','/content'].includes(op)?'GET':'POST']),
    ['/api/orna/v1/pdf-metadata/'+key,'POST'],['/api/orna/v1/pdf-metadata/'+key+'/cover','GET']
  ]){
    assert.equal((await worker.fetch(req(path,method),env,{})).status,401,path);
    assert.equal((await worker.fetch(req(path,method,{},'https://preview.example.test'),env,{})).status,403,path);
  }
  for(const path of ['/api/auth/sign-out','/api/auth/change-password','/api/account/authorize','/api/products/orna/settings']){
    assert.equal((await worker.fetch(req(path,'POST',{origin:'https://evil.test'}),env,{})).status,403,path);
  }
  assert.equal((await worker.fetch(req('/admin/api/orna/users','GET',{'cf-access-authenticated-user-email':'admin@example.test'}),env,{})).status,403);
});
