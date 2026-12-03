import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import worker from '../src/index.mjs';
import {digest} from '../src/shared/auth/extension.mjs';

test('Orna progress: auth, isolation, CAS, retry, backward reading, validation and cascading deletion',async()=>{
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'test'},compatibilityDate:'2026-10-26'}));
  try {
    const db=await mf.getD1Database('AUTH_DB');
    for(const file of ['0001_auth.sql','0002_extension.sql','0003_orna_progress.sql','0004_orna_settings.sql','0012_orna_device_sessions.sql']){
      const sql=(await readFile(new URL('../migrations/auth/'+file,import.meta.url),'utf8')).replace(/^--.*$/gm,'');
      for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
    }
    const env={AUTH_DB:db,ORNA_CRX_EXTENSION_ID:'a'.repeat(32),BETTER_AUTH_SECRET:crypto.randomUUID()+crypto.randomUUID()};
    const now=Date.now(), expires=new Date(now+3600000).toISOString();
    for(const user of ['a','b']){
      await db.prepare('INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)').bind(user,user,user+'@example.test',expires,expires).run();
      await db.prepare('INSERT INTO session (id,expiresAt,token,createdAt,updatedAt,userId) VALUES (?,?,?,?,?,?)').bind(user,expires,user,expires,expires,user).run();
      await db.prepare('INSERT INTO extension_session VALUES (?,?,?,?)').bind(await digest(user.repeat(43)),'a'.repeat(32),user,now+3600000).run();
    }
    const key='k'.repeat(43), device_id=crypto.randomUUID();
    const req=(op,body,user='a')=>worker.fetch(new Request('https://swordlab.dev/api/orna/v1/progress/'+op,{method:'POST',headers:{'content-type':'application/json',...(user?{authorization:'Bearer '+user.repeat(43)}:{})},body:JSON.stringify(body)}),env,{});
    const push=async(change,user='a')=>{const r=await req('push',{changes:[change]},user);assert.equal(r.status,200,await r.clone().text());return (await r.json()).results[0];};
    const change={key,page:100,base_revision:0,device_id,mutation_id:crypto.randomUUID()};
    assert.equal((await req('pull',{keys:[key]},null)).status,401);
    assert.equal((await req('pull',{keys:[key]})).status,409);
    assert.equal((await req('push',{changes:[change]})).status,409);
    await db.prepare("INSERT INTO orna_settings VALUES ('a','orna_cloud',?)").bind(now).run();
    assert.deepEqual((await (await req('pull',{keys:[key]})).json()).records,[]);
    const first=await push(change);assert.equal(first.status,'applied');assert.equal(first.record.revision,1);
    assert.deepEqual((await push(change)).record,first.record);
    const other={...change,page:25,mutation_id:crypto.randomUUID()};
    assert.equal((await push(other)).status,'conflict');
    const second=await push({...other,base_revision:1});assert.equal(second.record.page,25);assert.equal(second.record.revision,2);
    assert.equal((await push(change)).status,'conflict');
    assert.equal((await req('pull',{keys:[key]},'b')).status,409);
    await db.prepare("INSERT INTO orna_settings VALUES ('b','orna_cloud',?)").bind(now).run();
    assert.deepEqual((await (await req('pull',{keys:[key]},'b')).json()).records,[]);
    assert.equal((await push(change,'b')).record.revision,1);
    assert.equal((await req('push',{changes:[{...change,page:0}]})).status,400);
    assert.equal((await req('push',{changes:[{...change,url:'https://private.example'}]})).status,400);
    assert.equal((await req('pull',{keys:[key,key]})).status,400);
    await db.prepare("UPDATE orna_settings SET sync_mode='off' WHERE user_id='a'").run();
    assert.equal((await req('push',{changes:[{...other,base_revision:2,mutation_id:crypto.randomUUID()}]})).status,409);
    assert.equal((await req('pull',{keys:[key]})).status,409);
    assert.equal((await db.prepare("SELECT page FROM orna_progress WHERE user_id='a'").first()).page,25);
    await db.prepare('DELETE FROM user WHERE id=?').bind('a').run();
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM orna_settings WHERE user_id=?').bind('a').first()).n,0);
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM orna_progress WHERE user_id=?').bind('a').first()).n,0);
  }finally{await mf.dispose();}
});
