import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { accountEmail, sendAccountEmail } from '../src/shared/auth/email.mjs';

const url='https://swordlab.dev/account/?waitlist=example';
test('Orna invitation uses the approved v4 HTML design without visual changes', async () => {
  const approved=await readFile(new URL('./fixtures/orna-invitation-v4.html',import.meta.url),'utf8');
  const email=accountEmail('invite',url);
  assert.equal(email.subject,'Your invitation to Orna');
  assert.equal(email.html.trim(),approved.trim());
  assert.match(email.text,/7 days of Orna Pro, free of charge/);
  assert.match(email.text,/Your invitation is valid for 7 days/);
  assert.ok(email.text.includes(url));
});
test('invitation escapes its registration URL and uses the normal account mail sender', async () => {
  const sent=[];
  await sendAccountEmail({EMAIL:{send:async m=>sent.push(m)}},'reader@example.test','invite',url+'&x="');
  assert.equal(sent.length,1);
  assert.equal(sent[0].to,'reader@example.test');
  assert.equal(sent[0].from.email,'accounts@swordlab.dev');
  assert.match(sent[0].html,/waitlist=example&amp;x=&quot;/);
});

test('product activation invitation preserves the exact approved v4 HTML layout', async()=>{
  const approved=await readFile(new URL('./fixtures/orna-invitation-v4.html',import.meta.url),'utf8');
  const productURL='https://swordlab.dev/products/orna/activate/#waitlist=example';
  const expected=approved.replace(url,productURL)
    .replace('Create your SwordLab account and enjoy','Activate Orna and enjoy')
    .replace('Create account &rarr;','Activate Orna &rarr;');
  const email=accountEmail('ornaInvite',productURL);
  assert.equal(email.html.trim(),expected.trim());
  assert.equal(email.subject,'Your invitation to Orna');
  assert.match(email.text,/Activate Orna: https:\/\/swordlab.dev\/products\/orna\/activate\/#waitlist=example/);
});
