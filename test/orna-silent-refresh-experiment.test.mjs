import test from 'node:test';
import assert from 'node:assert/strict';
import {qualifySilentRefresh} from '../scripts/silent-refresh-result.mjs';
const valid={policyReady:true,sameProcessAndTabs:true,newPages:[],newTargets:[],invocation:{status:24},alreadyReady:false};
test('a silent refresh qualifies only with live policy and no transient pages or process change',()=>{
 assert.equal(qualifySilentRefresh(valid).qualified,true);
 for(const bad of [{policyReady:false},{sameProcessAndTabs:false},{newPages:[{}]},{newTargets:[{}]},{invocation:{status:21}},{invocation:{status:0,error:'timeout'}}])
  assert.equal(qualifySilentRefresh({...valid,...bad}).qualified,false);
});
test('a candidate does not take credit for policy already loaded before its invocation',()=>{
 assert.equal(qualifySilentRefresh({...valid,alreadyReady:true}).attribution,'registry-write');
 assert.equal(qualifySilentRefresh(valid).attribution,'candidate-or-delayed-registry');
});
