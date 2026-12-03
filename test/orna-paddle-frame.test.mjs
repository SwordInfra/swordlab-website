import assert from 'node:assert/strict';
import test from 'node:test';
import {sandboxPageRequest,paddleSandboxBase} from '../src/products/orna/paddle-sandbox.mjs';

test('Paddle inline target uses a dedicated Orna class, not an SDK-owned frame class',async()=>{
  const base='https://swordlab.dev'+paddleSandboxBase;
  const html=await (await sandboxPageRequest(new Request(base),{},null)).text();
  const js=await (await sandboxPageRequest(new Request(base+'sandbox.js'),{},null)).text();
  const css=await (await sandboxPageRequest(new Request(base+'sandbox.css'),{},null)).text();
  const target=js.match(/frameTarget:'([^']+)'/)?.[1];
  assert.ok(target,'inline target is required');
  assert.notEqual(target,'paddle-frame','Paddle removes this reserved class when opening checkout');
  assert.match(target,/^orna-/);
  assert.ok(html.includes('class="'+target+'"'));
  assert.ok(css.includes('.'+target+'{'));
  assert.doesNotMatch(html,/class="[^"]*\bpaddle-frame\b[^"]*"/);
});
