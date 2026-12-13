import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {authorizationRows,authorizationResult} from '../public/assets/orna-authorization-state.mjs';
const read=p=>readFile(new URL('../'+p,import.meta.url),'utf8');
const id='a'.repeat(43),connected={provider:'google_drive',connection_id:id,status:'connected',display_identity:'reader@test',version:2};
const providerList=[{provider:'google_drive',configured:true},{provider:'dropbox',configured:true}];
test('one row per provider, same solid action class across all states',async()=>{
 const html=await read('public/console/orna/authorizations/index.html');
 assert.match(html,/<h1>Authorization Management<\/h1>/);
 for(const p of ['google_drive','dropbox'])assert.match(html,new RegExp('data-storage-provider="'+p+'"'));
 assert.equal((html.match(/class="primary authorization-action"/g)||[]).length,2);
 assert.match(html,/<dialog id="authorization-dialog"/);
 assert.match(html,/class="secondary device-confirm-remove"/);
 const css=await read('public/assets/account.css');
 assert.match(css,/\.authorization-action\{[^}]*width:[^;]+;[^}]*min-height:36px/);
});
test('state matrix retains identity for reconnect but never treats unconfigured or ineligible providers as available',()=>{
 const data={providers:providerList,can_authorize:true,connections:[connected,{...connected,provider:'dropbox',status:'disconnected'}]};
 let rows=authorizationRows(data);
 assert.deepEqual(rows.map(r=>[r.provider,r.action,r.disabled,r.status]),[['google_drive','Revoke access',false,'Authorized'],['dropbox','Reconnect',false,'Disconnected']]);
 rows=authorizationRows({...data,can_authorize:false});
 assert.deepEqual(rows.map(r=>[r.action,r.disabled]),[['Revoke access',false],['Reconnect',true]]);
 rows=authorizationRows({providers:[{provider:'google_drive',configured:false},{provider:'dropbox',configured:true}],can_authorize:true,connections:[]});
 assert.deepEqual(rows.map(r=>[r.action,r.disabled,r.status]),[['Connect account',true,'Not yet available'],['Connect account',false,'Not authorized']]);
 assert.throws(()=>authorizationRows({providers:[],connections:[],can_authorize:true}));
 assert.throws(()=>authorizationRows({...data,connections:[connected,connected]}));
});
test('callback banner uses only fixed messages and translated text',async()=>{
 assert.equal(authorizationResult('connected'),'Authorization successful.');
 assert.equal(authorizationResult('cancelled'),'Authorization cancelled.');
 assert.equal(authorizationResult('sign_in_required'),'Sign in again to authorize.');
 assert.equal(authorizationResult('private-code'),null);
 const ctx={};runInNewContext(await read('public/assets/site-i18n-catalog.js'),ctx);
 for(const l of ['zh-CN','zh-TW','ja'])for(const k of ['Authorization Management','Connect account','Revoke access','Reconnect','Not authorized','Authorized','Disconnected','Not yet available','Authorization successful.','Authorization cancelled.','Sign in again to authorize.','Revoke access?','Orna will no longer be able to read PDFs stored in this account. Your files will not be deleted.'])assert.ok(ctx.SwordLabTranslations[l][k],l+' '+k);
});
