import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAuthorization, digest, randomToken, exchangeCode, issueCode } from '../src/shared/auth/extension.mjs';
import { accountEmail } from '../src/shared/auth/email.mjs';

const id = 'a'.repeat(32);
const redirect = 'https://' + id + '.chromiumapp.org/swordlab';
const env = { ORNA_EXTENSION_IDS: id };
const challenge = await digest('v'.repeat(43));
const input = { client_id: id, redirect_uri: redirect, state: 's'.repeat(43), code_challenge: challenge, code_challenge_method: 'S256' };
test('only configured extension ids and exact callback are accepted', () => {
  assert.ok(parseAuthorization(input, env));
  for (const patch of [{redirect_uri: redirect+'?x=1'}, {redirect_uri: 'https://evil.test/'}, {client_id: 'b'.repeat(32)}, {state:'x'}, {code_challenge_method:'plain'}]) {
    assert.equal(parseAuthorization({...input,...patch},env), null);
  }
  assert.equal(parseAuthorization(input, {}), null);
});
test('PKCE uses SHA-256 base64url and unpredictable tokens', async () => {
  assert.equal(await digest('abc'), 'ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0');
  assert.match(randomToken(), /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(randomToken(),randomToken());
});
test('account email escapes links, identifies SwordLab and gives expiry', () => {
  const email = accountEmail('verify','https://swordlab.dev/?x="&y=1');
  assert.match(email.html, /SwordLab/);
  assert.match(email.html, /one hour/);
  assert.match(email.html, /&quot;&amp;/);
  assert.match(accountEmail('welcome').subject, /Welcome/);
  assert.match(accountEmail('welcome').html, /Orna/);
});

test('account configuration distinguishes sign-in availability from registration readiness', async () => {
  const {default: worker}=await import('../src/index.mjs');
  const request=env=>worker.fetch(new Request('https://swordlab.dev/api/account/config'),env,{}).then(r=>r.json());
  assert.deepEqual(await request({}),{accountAvailable:false,registrationAvailable:false,turnstileSiteKey:null});
  const base={AUTH_DB:{},BETTER_AUTH_SECRET:'s'.repeat(32)};
  assert.deepEqual(await request(base),{accountAvailable:true,registrationAvailable:false,turnstileSiteKey:null});
  assert.deepEqual(await request({...base,EMAIL:{send(){}},TURNSTILE_SECRET_KEY:'secret',TURNSTILE_SITE_KEY:'public'}),{accountAvailable:true,registrationAvailable:true,turnstileSiteKey:'public'});
});
