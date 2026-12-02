import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseAuthorization, digest, randomToken, exchangeCode, issueCode } from '../src/shared/auth/extension.mjs';
import { accountEmail, sendAccountEmail } from '../src/shared/auth/email.mjs';

const id = 'a'.repeat(32);
const redirect = 'https://' + id + '.chromiumapp.org/swordlab';
const challenge = await digest('v'.repeat(43));
const input = { client_id: id, redirect_uri: redirect, state: 's'.repeat(43), code_challenge: challenge, code_challenge_method: 'S256' };
test('development IDs are accepted without registration, but callbacks and PKCE remain strict', () => {
  assert.ok(parseAuthorization(input));
  const another='b'.repeat(32);
  assert.ok(parseAuthorization({...input,client_id:another,redirect_uri:'https://'+another+'.chromiumapp.org/swordlab'}));
  for (const patch of [{redirect_uri: redirect+'?x=1'}, {redirect_uri: 'https://evil.test/'}, {client_id: another}, {client_id:'z'.repeat(32)}, {state:'x'}, {code_challenge_method:'plain'}]) {
    assert.equal(parseAuthorization({...input,...patch}), null);
  }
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

test('account emails use a public PNG logo outside the protected account website beside the wordmark', async () => {
  const sent=[];
  const env={EMAIL:{send:async message=>sent.push(message)}};
  for(const kind of ['welcome','verify','reset']){
    await sendAccountEmail(env,'reader@example.test',kind,'https://swordlab.dev/account/');
    const email=sent.at(-1);
    assert.match(email.html,/src="https:\/\/assets\.swordlab\.dev\/swordlab-email\.png"/);
    assert.match(email.html,/alt="SwordLab"/);
    assert.match(email.html,/id="email-brand"[\s\S]*?<tr>\s*<td[^>]*>[\s\S]*?<img[\s\S]*?<\/td>\s*<td[^>]*>[\s\S]*?Sword<\/span>Lab[\s\S]*?<\/td>\s*<\/tr>/);
    assert.doesNotMatch(email.html,/cid:/);
    assert.equal(email.attachments,undefined);
    assert.match(email.text,/SwordLab/);
    assert.match(email.text,/https:\/\/swordlab.dev\/account\//);
    assert.deepEqual(email.from,{email:'accounts@swordlab.dev',name:'SwordLab'});
    assert.equal(email.replyTo,'contact@swordlab.dev');
  }
  assert.match(sent[0].html,/Your email is verified/);
  assert.match(sent[0].html,/Orna<\/a> is our first product/);
  assert.ok(sent[0].html.indexOf('Orna</a>') < sent[0].html.indexOf('Visit your account'));
  assert.doesNotMatch(sent[1].html,/Orna<\/a> is our first product/);
  assert.match(sent[0].html,/href="https:\/\/swordlab.dev\/products\/orna\/"/);
  assert.match(sent[0].text,/Orna/);
  assert.match(sent[1].html,/one hour/);
  assert.match(sent[2].html,/one hour/);
});

test('production email binding allows the shared account sender', async () => {
  const config=JSON.parse(await readFile(new URL('../wrangler.jsonc',import.meta.url),'utf8'));
  const binding=config.send_email.find(b=>b.name==='EMAIL');
  assert.deepEqual(binding.allowed_sender_addresses,['accounts@swordlab.dev']);
});

test('email logo is a real transparent PNG asset',async()=>{
  const png=await readFile(new URL('../public/assets/swordlab-email.png',import.meta.url));
  assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  assert.equal(png.readUInt32BE(16),144);
  assert.equal(png.readUInt32BE(20),144);
  assert.equal(png[25],6);
});

test('Safari public client is bound to one HTTPS callback and S256',()=>{
  const safari={...input,client_id:'orna-safari',redirect_uri:'https://swordlab.dev/account/orna-safari-callback/'};
  assert.ok(parseAuthorization(safari));
  for(const patch of [{client_id:id},{redirect_uri:redirect},{redirect_uri:safari.redirect_uri+'?x=1'},{redirect_uri:safari.redirect_uri+'#x'},{redirect_uri:'https://evil.test/account/orna-safari-callback/'},{code_challenge_method:'plain'}])assert.equal(parseAuthorization({...safari,...patch}),null);
  assert.equal(parseAuthorization({...input,client_id:'orna-safari'}),null);
});

test('Safari callback is inert, uncached and disallows referrers',async()=>{
  const {default:worker}=await import('../src/index.mjs');
  const response=await worker.fetch(new Request('https://swordlab.dev/account/orna-safari-callback/'),{},{});
  assert.equal(response.status,200);
  assert.equal(response.headers.get('cache-control'),'no-store');
  assert.equal(response.headers.get('referrer-policy'),'no-referrer');
  assert.match(response.headers.get('content-security-policy'),/default-src 'none'/);
  const body=await response.text();
  assert.match(body,/Orna/);assert.doesNotMatch(body,/<script|<img|<link/i);
});
