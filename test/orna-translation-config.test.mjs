import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {translationConfigRequest} from '../src/products/orna/translation-config.mjs';
const key='sk-test-secret-abcdef123456789';
const ring={ORNA_TRANSLATION_KEYRING:JSON.stringify({v1:Buffer.alloc(32,7).toString('base64url')}),ORNA_TRANSLATION_KEY_VERSION:'v1'};
function fixture(){
 const db=new DatabaseSync(':memory:');db.exec('PRAGMA foreign_keys=ON; CREATE TABLE user(id TEXT PRIMARY KEY); INSERT INTO user VALUES(\'a\'),(\'b\');');
 db.exec(readFileSync(new URL('../migrations/auth/0051_orna_translation_config.sql',import.meta.url),'utf8'));
 const adapter={prepare(sql){return {bind(...args){return {async first(){return db.prepare(sql).get(...args)||null},async run(){return {meta:{changes:Number(db.prepare(sql).run(...args).changes)}}}}}}}};
 const call=(method='GET',body,extra={})=>translationConfigRequest({db:adapter,env:ring,userId:'a',plan:'plus',method,body,...extra});
 return {db,call};
}
test('BYOK ciphertext is owner-bound; web metadata never exposes the credential; eligible extension retrieves it',async()=>{
 const {db,call}=fixture();try{
 assert.equal((await call('POST',{model:'deepseek-v4-pro',api_key:key})).status,200);
 const row=db.prepare('SELECT encrypted_config FROM orna_translation_config').get();assert.equal(row.encrypted_config.includes(key),false);
 assert.deepEqual(await (await call()).json(),{configured:true,model:'deepseek-v4-pro'});
 const ext=await call('GET',undefined,{extension:true});assert.equal(ext.headers.get('Cache-Control'),'no-store');assert.deepEqual(await ext.json(),{configured:true,model:'deepseek-v4-pro',api_key:key});
 assert.deepEqual(await (await call('GET',undefined,{userId:'b',extension:true})).json(),{configured:false});
 db.prepare('INSERT INTO orna_translation_config VALUES (?,?)').run('b',row.encrypted_config);
 assert.equal((await call('GET',undefined,{userId:'b',extension:true})).status,503);
 assert.equal((await call('POST',{model:'deepseek-flash'})).status,200);
 assert.equal((await (await call('GET',undefined,{extension:true})).json()).api_key,key);
 assert.equal((await call('DELETE')).status,200);assert.deepEqual(await (await call('GET',undefined,{extension:true})).json(),{configured:false});
 }finally{db.close();}
});
test('all signed-in plans can configure and retrieve; invalid shapes and missing secrets fail closed',async()=>{
 const {db,call}=fixture();try{
 for(const body of [{api_key:key,model:'deepseek-flash',base_url:'https://evil.test'},{api_key:key,model:'https://evil.test'},{api_key:'short',model:'deepseek-flash'},{model:'deepseek-flash'}])assert.equal((await call('POST',body)).status,400);
 assert.equal((await call('POST',{model:'deepseek-flash',api_key:key},{plan:'free'})).status,200);
 assert.equal((await call('POST',{model:'deepseek-flash',api_key:key},{env:{}})).status,503);
 assert.equal((await call('POST',{model:'deepseek-flash',api_key:key},{extension:true})).status,405);
 assert.equal((await call('POST',{model:'deepseek-flash',api_key:key},{plan:'pro'})).status,200);
 assert.equal((await call('GET',undefined,{extension:true,plan:'free'})).status,200);
 assert.deepEqual(await(await call('GET',undefined,{plan:'free'})).json(),{configured:true,model:'deepseek-flash'});
 assert.equal((await call('DELETE',undefined,{plan:'free'})).status,200);
 assert.equal(db.prepare('SELECT COUNT(*) n FROM orna_translation_config').get().n,0);
 }finally{db.close();}
});

test('reveal reads only the owner and fails closed on missing, copied or deleted credentials',async()=>{
 const {db,call}=fixture();try{
  const reveal=(options={})=>call('POST',{},{reveal:true,...options});
  assert.equal((await call('POST',{model:'deepseek-flash',api_key:key})).status,200);
  assert.equal((await reveal({extension:true})).status,405);
  assert.equal((await reveal({userId:'b'})).status,404);
  assert.deepEqual(await (await reveal()).json(),{api_key:key});
  db.exec("INSERT INTO orna_translation_config SELECT 'b',encrypted_config FROM orna_translation_config WHERE user_id='a'");
  const denied=await reveal({userId:'b'});
  assert.equal(denied.status,503);
  assert.deepEqual(await denied.json(),{error:'translation_config_unavailable'});
  assert.equal((await reveal({env:{}})).status,503);
  assert.equal((await call('DELETE')).status,200);
  assert.equal((await reveal()).status,404);
 }finally{db.close();}
});
