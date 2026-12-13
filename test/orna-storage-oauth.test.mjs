import test from 'node:test';
import assert from 'node:assert/strict';
import {createOAuthAttempt,authorizationUrl,encryptRefreshToken,decryptRefreshToken} from '../src/products/orna/storage-oauth.mjs';

const key=()=>Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64url');
const env={ORNA_GOOGLE_DRIVE_CLIENT_ID:'google-client',ORNA_GOOGLE_DRIVE_CLIENT_SECRET:'google-secret',ORNA_DROPBOX_CLIENT_ID:'dropbox-client',ORNA_DROPBOX_CLIENT_SECRET:'dropbox-secret'};
const binding={userId:'owner-a',provider:'google_drive',connectionId:'connection-a',externalAccountId:'provider-account-a'};
test('OAuth state and PKCE use independent 256-bit secrets and S256',async()=>{
  const a=await createOAuthAttempt(),b=await createOAuthAttempt();
  assert.match(a.state,/^[A-Za-z0-9_-]{43}$/);
  assert.match(a.verifier,/^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(a.state,a.verifier);
  assert.notEqual(a.state,b.state);
  const digest=async value=>Buffer.from(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))).toString('base64url');
  assert.equal(a.stateHash,await digest(a.state));
  assert.equal(a.challenge,await digest(a.verifier));
});
test('authorization URL uses fixed callback, minimal scopes, offline access and no client secret',async()=>{
  const a=await createOAuthAttempt();
  for(const provider of ['google_drive','dropbox']){
    const url=new URL(authorizationUrl(env,provider,a));
    const q=url.searchParams;
    assert.equal(url.origin,provider==='google_drive'?'https://accounts.google.com':'https://www.dropbox.com');
    assert.equal(q.get('redirect_uri'),'https://swordlab.dev/api/products/orna/storage-auth/v1/callback/'+provider);
    assert.equal(q.get('response_type'),'code');
    assert.equal(q.get('state'),a.state);
    assert.equal(q.get('code_challenge'),a.challenge);
    assert.equal(q.get('code_challenge_method'),'S256');
    assert.equal(q.has('client_secret'),false);
    assert.equal(url.href.includes(a.verifier),false);
    if(provider==='google_drive'){
      assert.equal(q.get('scope'),'https://www.googleapis.com/auth/drive.file');
      assert.equal(q.get('access_type'),'offline');
      assert.equal(q.get('prompt'),'consent');
    }else{
      assert.equal(q.get('scope'),'account_info.read files.content.read files.content.write files.metadata.read');
      assert.equal(q.get('token_access_type'),'offline');
    }
  }
  assert.throws(()=>authorizationUrl(env,'evernote',a),/storage_provider_invalid/);
  assert.throws(()=>authorizationUrl({},'dropbox',a),/storage_oauth_unconfigured/);
  assert.throws(()=>authorizationUrl(env,'dropbox',{...a,challenge:'invalid'}),/storage_oauth_attempt_invalid/);
});
test('encrypted refresh token binds owner, provider, connection and external account; rotation reads old versions',async()=>{
  const keys={v1:key(),v2:key()};
  const token='private-refresh-token';
  const one=await encryptRefreshToken(keys,'v1',binding,token);
  const two=await encryptRefreshToken(keys,'v1',binding,token);
  assert.notEqual(one,two);
  assert.ok(!one.includes(token));
  assert.equal(await decryptRefreshToken(keys,binding,one),token);
  const rotated=await encryptRefreshToken(keys,'v2',binding,token);
  assert.equal(await decryptRefreshToken(keys,binding,rotated),token);
  for(const field of Object.keys(binding)){
    const other={...binding,[field]:field==='provider'?'dropbox':'other'};
    await assert.rejects(decryptRefreshToken(keys,other,one),/storage_credential_invalid/);
  }
  await assert.rejects(decryptRefreshToken({v2:keys.v2},binding,one),/storage_credential_invalid/);
  const parts=one.split('.');
  parts[2]=(parts[2][0]==='A'?'B':'A')+parts[2].slice(1);
  await assert.rejects(decryptRefreshToken(keys,binding,parts.join('.')),/storage_credential_invalid/);
  await assert.rejects(encryptRefreshToken({v1:'short'},'v1',binding,token),/storage_credential_invalid/);
  await assert.rejects(encryptRefreshToken(keys,'v1',binding,''),/storage_credential_invalid/);
});
