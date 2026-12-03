import test from 'node:test';
import assert from 'node:assert/strict';
import {browserWindowReady,policyObserverReady} from '../scripts/windows-observer-state.mjs';

const browser={handle:196710,tabs:['native-tab'],profile:['Profile 1 Profile, Please sign in'],addresses:['about:blank'],documents:[],names:['Address and search bar','Tab bar']};
test('native browser startup does not require a renderer accessibility document',()=>{
 assert.equal(browserWindowReady(browser),true);
 for(const bad of [{handle:0},{tabs:[]},{addresses:[]},{profile:[]}])
  assert.equal(browserWindowReady({...browser,...bad}),false);
});
test('policy observer requires the actual privileged address and reload control, not merely a tab or document title',()=>{
 const policy={...browser,addresses:['edge://policy/'],documents:['Policies'],names:[...browser.names,'Reload Policies']};
 assert.equal(policyObserverReady(policy),true);
 assert.equal(policyObserverReady({...policy,documents:[]}),true);
 assert.equal(policyObserverReady({...policy,addresses:['about:blank']}),false);
 assert.equal(policyObserverReady({...policy,names:browser.names}),false);
 assert.equal(policyObserverReady({...policy,addresses:['https://example.com/edge://policy/']}),false);
});
