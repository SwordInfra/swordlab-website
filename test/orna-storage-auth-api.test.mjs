import test from 'node:test';
import assert from 'node:assert/strict';
import {storageAuthorizationRequest,storageAuthPath} from '../src/products/orna/storage-auth-api.mjs';
const origin='https://swordlab.dev',base='/api/products/orna/storage-auth/v1';
const session={user:{id:'a',emailVerified:true},session:{id:'session-a'}};
const env={ORNA_GOOGLE_DRIVE_CLIENT_ID:'g',ORNA_GOOGLE_DRIVE_CLIENT_SECRET:'gs',ORNA_STORAGE_KEY_VERSION:'v1',ORNA_STORAGE_KEYRING:JSON.stringify({v1:Buffer.alloc(32,7).toString('base64url')})};
const state='a'.repeat(43);
function fixture(overrides={}){
  const calls=[];
  const deps={
    getSession:async()=>session,productAccess:async()=>true,entitled:async()=>true,
    list:async(db,id)=>{calls.push(['list',id]);return [{connection_id:'opaque',provider:'google_drive',display_identity:'reader@example.test',status:'connected',updated_at:1,version:1}];},
    begin:async(db,e,s,p)=>{calls.push(['begin',s.user.id,p]);return 'https://accounts.google.com/o/oauth2/v2/auth?state='+state;},
    complete:async(db,e,keys,v,s,p,st,code)=>{calls.push(['complete',s.user.id,p,st,code]);return true;},
    consume:async(db,s,p,st)=>{calls.push(['consume',s.user.id,p,st]);return {};},
    ...overrides
  };
  return {calls,req:(path,method='GET',body,headers={},config=env)=>storageAuthorizationRequest(new Request(origin+base+path,{method,headers:{...(method==='POST'?{origin,'content-type':'application/json'}:{}),...headers},body:body===undefined?undefined:JSON.stringify(body)}),config,deps)};
}
test('route matching is exact and connection list is authenticated, private and configuration-aware',async()=>{
  assert.equal(storageAuthPath(base+'/connections'),true);
  assert.equal(storageAuthPath(base+'/callback/google_drive'),true);
  assert.equal(storageAuthPath(base+'/callback/evernote'),false);
  assert.equal(storageAuthPath(base+'/connections/extra'),false);
  assert.equal(storageAuthPath(base+'/revoke'),true);
  const f=fixture();
  const response=await f.req('/connections');
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'no-store');
  const body=await response.json();
  assert.equal(body.can_authorize,true);
  assert.deepEqual(body.providers,[{provider:'google_drive',configured:true},{provider:'dropbox',configured:false}]);
  assert.equal(body.connections[0].connection_id,'opaque');
  assert.deepEqual(f.calls,[['list','a']]);
  assert.equal((await f.req('/connections?user_id=b')).status,400);
  assert.equal((await fixture({getSession:async()=>null}).req('/connections')).status,401);
  assert.equal((await fixture({productAccess:async()=>false}).req('/connections')).status,403);
  assert.equal((await f.req('/connections','POST',{})).status,405);
  const bad=await (await f.req('/connections','GET',undefined,{}, {...env,ORNA_STORAGE_KEYRING:'{}'})).json();
  assert.equal(bad.providers[0].configured,false);
});
test('authorize is same-origin, Pro-entitled, strictly validated and fail closed',async()=>{
  const f=fixture();
  const start=await f.req('/authorize','POST',{provider:'google_drive'});
  assert.equal(start.status,200);
  assert.equal((await start.json()).authorization_url,'https://accounts.google.com/o/oauth2/v2/auth?state='+state);
  assert.deepEqual(f.calls,[['begin','a','google_drive']]);
  for(const input of [{provider:'evernote'},{provider:'google_drive',user_id:'b'},{provider:'google_drive',redirect_uri:'https://evil.test'}])assert.equal((await f.req('/authorize','POST',input)).status,400);
  assert.equal((await f.req('/authorize','POST',{provider:'google_drive'},{origin:'https://evil.test'})).status,403);
  assert.equal((await fixture({entitled:async()=>false}).req('/authorize','POST',{provider:'google_drive'})).status,403);
  assert.equal((await f.req('/authorize','POST',{provider:'dropbox'})).status,503);
  assert.equal((await f.req('/authorize','POST',{provider:'google_drive'},{},{})).status,503);
  assert.equal(f.calls.length,1);
});
test('callback has fixed clean redirect, state validation, denial and sanitized failure',async()=>{
  const f=fixture();
  const result=await f.req('/callback/google_drive?code=private-code&state='+state+'&scope=ignored');
  assert.equal(result.status,303);
  assert.equal(result.headers.get('location'),'/console/orna/authorizations/?storage_auth=connected&provider=google_drive');
  assert.equal(result.headers.get('referrer-policy'),'no-referrer');
  assert.deepEqual(f.calls,[['complete','a','google_drive',state,'private-code']]);
  const denied=await f.req('/callback/google_drive?error=access_denied&state='+state+'&error_description=private');
  assert.equal(denied.headers.get('location'),'/console/orna/authorizations/?storage_auth=cancelled&provider=google_drive');
  assert.equal(f.calls[1][0],'consume');
  for(const query of ['code=x&state=bad','code=x&code=y&state='+state,'code=x&error=access_denied&state='+state]){
    const r=await f.req('/callback/google_drive?'+query);
    assert.equal(r.headers.get('location'),'/console/orna/authorizations/?storage_auth=failed&provider=google_drive');
  }
  assert.equal(f.calls.length,2);
  const broken=await fixture({complete:async()=>{throw Error('private-secret')}}).req('/callback/google_drive?code=x&state='+state);
  assert.equal(broken.headers.get('location'),'/console/orna/authorizations/?storage_auth=failed&provider=google_drive');
  const noSession=await fixture({getSession:async()=>null}).req('/callback/google_drive?code=x&state='+state);
  assert.equal(noSession.headers.get('location'),'/console/orna/authorizations/?storage_auth=sign_in_required&provider=google_drive');
  assert.equal((await f.req('/callback/google_drive','POST',{})).status,405);
});

test('Worker routes authenticate browser sessions and persist only the verified owner connection',async()=>{
  const {readFile}=await import('node:fs/promises');
  const {Miniflare,convertV4MiniflareOptions}=await import('miniflare');
  const {default:worker}=await import('../src/index.mjs');
  const {createAuth}=await import('../src/shared/auth/auth.mjs');
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'storage-http'},compatibilityDate:'2026-11-28'}));
  const originalFetch=globalThis.fetch;
  try{
    const db=await mf.getD1Database('AUTH_DB');
    for(const file of ['0001_auth','0002_extension','0004_orna_settings','0013_orna_billing','0014_orna_payment_reconciliation','0023_orna_paddle_live_management','0025_orna_admin_grants','0046_orna_storage_connections','0047_orna_storage_operation_lease']){
      const sql=(await readFile(new URL('../migrations/auth/'+file+'.sql',import.meta.url),'utf8')).replace(/^--.*$/gm,'');
      for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
    }
    const config={...env,AUTH_DB:db,BETTER_AUTH_SECRET:crypto.randomUUID()+crypto.randomUUID(),EMAIL:{send:async()=>{}}};
    const ctx={waitUntil:()=>{}},password='test-storage-password-123';
    const req=(path,body,cookie,extra={})=>worker.fetch(new Request(origin+path,{method:body===undefined?'GET':'POST',headers:{origin,'content-type':'application/json','cf-connecting-ip':'198.51.100.10',...(cookie?{cookie}:{}),...extra},body:body===undefined?undefined:JSON.stringify(body)}),config,ctx);
    async function login(name){
      const email=name+'@example.test';
      const signup=await createAuth(config,origin,ctx).handler(new Request(origin+'/api/auth/sign-up/email',{method:'POST',headers:{origin,'content-type':'application/json','cf-connecting-ip':'198.51.100.10'},body:JSON.stringify({name,email,password})}));
      assert.equal(signup.status,200,await signup.clone().text());
      await db.prepare('UPDATE user SET emailVerified=1 WHERE email=?').bind(email).run();
      const login=await req('/api/auth/sign-in/email',{email,password});
      assert.equal(login.status,200,await login.clone().text());
      const cookie=login.headers.getSetCookie().map(c=>c.split(';')[0]).join('; ');
      const {user}=await (await req('/api/auth/get-session',undefined,cookie)).json();
      return {cookie,id:user.id};
    }
    const a=await login('reader-a'),b=await login('reader-b');
    const check=async(r,status)=>{assert.equal(r.status,status,await r.clone().text());return r.json();};
    await check(await req(base+'/connections'),401);
    await check(await req(base+'/authorize',{provider:'google_drive'},a.cookie),403);
    const now=Date.now();
    await db.prepare("INSERT INTO orna_subscriptions(user_id,plan,status,period_start_at,period_end_at,cancel_at_period_end,updated_at) VALUES (?,'pro','active',?,?,0,?)").bind(a.id,now-1000,now+3600000,now).run();
    await check(await req(base+'/authorize',{provider:'google_drive'},a.cookie,{origin:'https://evil.test'}),403);
    await check(await req(base+'/authorize',{provider:'dropbox'},a.cookie),503);
    const started=await check(await req(base+'/authorize',{provider:'google_drive'},a.cookie),200);
    const st=new URL(started.authorization_url).searchParams.get('state');
    const callback=base+'/callback/google_drive?state='+st+'&code=mock-code';
    let exchanged=0;
    globalThis.fetch=async(input,init)=>{
      const url=String(input?.url??input);
      if(url==='https://oauth2.googleapis.com/token'){
        exchanged++;assert.equal(init.body.get('code'),'mock-code');
        return Response.json({access_token:'private-access',refresh_token:'private-refresh',token_type:'Bearer',scope:'https://www.googleapis.com/auth/drive.file'});
      }
      if(url.startsWith('https://www.googleapis.com/drive/v3/about?')){
        assert.equal(new Headers(init.headers).get('Authorization'),'Bearer private-access');
        return Response.json({user:{permissionId:'external-a',emailAddress:'reader@example.test'}});
      }
      return originalFetch(input,init);
    };
    assert.equal((await req(callback,undefined,b.cookie)).headers.get('location'),'/console/orna/authorizations/?storage_auth=failed&provider=google_drive');
    assert.equal(exchanged,0);
    assert.equal((await req(callback,undefined,a.cookie)).headers.get('location'),'/console/orna/authorizations/?storage_auth=connected&provider=google_drive');
    assert.equal(exchanged,1);
    assert.equal((await req(callback,undefined,a.cookie)).headers.get('location'),'/console/orna/authorizations/?storage_auth=failed&provider=google_drive');
    assert.equal(exchanged,1);
    const listed=await check(await req(base+'/connections',undefined,a.cookie),200);
    assert.equal(listed.connections.length,1);
    assert.equal(listed.connections[0].display_identity,'reader@example.test');
    assert.doesNotMatch(JSON.stringify(listed),/private-access|private-refresh|external-a/);
    assert.deepEqual((await check(await req(base+'/connections',undefined,b.cookie),200)).connections,[]);
    const stored=await db.prepare('SELECT user_id,encrypted_refresh_token FROM orna_storage_connections').first();
    assert.equal(stored.user_id,a.id);
    assert.doesNotMatch(stored.encrypted_refresh_token,/private-refresh/);
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM orna_settings').first()).n,0,'authorization does not select a provider');
    const connection=listed.connections[0];
    const remove={provider:'google_drive',connection_id:connection.connection_id,expected_version:connection.version,confirm:true};
    await check(await req(base+'/revoke',remove,b.cookie),409);
    const priorFetch=globalThis.fetch;
    let revoked=0;
    globalThis.fetch=async(input,init)=>{
      if(String(input?.url??input)==='https://oauth2.googleapis.com/revoke'){
        revoked++;assert.equal(init.body.get('token'),'private-refresh');
        return new Response(null,{status:200});
      }
      return priorFetch(input,init);
    };
    await db.prepare("DELETE FROM orna_subscriptions WHERE user_id=?").bind(a.id).run();
    await check(await req(base+'/revoke',remove,a.cookie),200);
    assert.equal(revoked,1);
    const disconnected=await check(await req(base+'/connections',undefined,a.cookie),200);
    assert.equal(disconnected.connections[0].status,'disconnected');
    assert.equal((await db.prepare('SELECT encrypted_refresh_token FROM orna_storage_connections').first()).encrypted_refresh_token,null);
    await check(await req(base+'/revoke',remove,a.cookie),409);
    assert.equal(revoked,1);

  }finally{globalThis.fetch=originalFetch;await mf.dispose();}
});

test('revoke is explicitly confirmed, owner scoped, versioned, same origin and allowed after downgrade',async()=>{
  const id='a'.repeat(43),calls=[];
  const input={provider:'google_drive',connection_id:id,expected_version:2,confirm:true};
  const f=fixture({entitled:async()=>false,revoke:async(db,e,ring,s,p,connection,version)=>{calls.push([s.user.id,p,connection,version]);return true;}});
  assert.equal((await f.req('/revoke','POST',input)).status,200);
  assert.deepEqual(calls,[['a','google_drive',id,2]]);
  for(const bad of [{...input,confirm:false},{...input,expected_version:0},{...input,connection_id:'bad'},{...input,user_id:'b'}])assert.equal((await f.req('/revoke','POST',bad)).status,400);
  assert.equal((await f.req('/revoke','POST',input,{origin:'https://evil.test'})).status,403);
  assert.equal((await f.req('/revoke')).status,405);
  assert.equal(calls.length,1);
  const busy=fixture({revoke:async()=>{throw Error('storage_connection_busy');}});
  assert.equal((await busy.req('/revoke','POST',input)).status,409);
  const unavailable=fixture({revoke:async()=>{throw Error('private-provider-error');}});
  const failure=await unavailable.req('/revoke','POST',input);
  assert.equal(failure.status,503);
  assert.deepEqual(await failure.json(),{error:'storage_auth_unavailable'});
});
