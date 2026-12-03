import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {getSettings,setSettings} from '../src/products/orna/settings.mjs';

test('sync generation changes only on confirmed destructive disable, not preference changes or re-enable',async()=>{
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'test'},compatibilityDate:'2026-10-26'}));
  try{
    const db=await mf.getD1Database('AUTH_DB');
    async function migrate(file){
      const sql=(await readFile(new URL('../migrations/auth/'+file,import.meta.url),'utf8')).replace(/^--.*$/gm,'');
      for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
    }
    for(const file of ['0001_auth.sql','0003_orna_progress.sql','0004_orna_settings.sql','0005_orna_library.sql','0006_orna_pdf_storage.sql','0007_orna_online_pdf_preference.sql'])await migrate(file);
    for(const user of ['a','b'])await db.prepare('INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)').bind(user,user,user+'@example.test',1,1).run();
    await db.prepare("INSERT INTO orna_settings(user_id,sync_mode,updated_at) VALUES ('a','orna_cloud',1)").run();
    await migrate('0016_orna_sync_generation.sql');
    // Existing rows and missing settings start at the same stable baseline.
    assert.equal((await getSettings(db,'a')).sync_generation,0);
    assert.equal((await getSettings(db,'b')).sync_generation,0);
    const first=await setSettings(db,'a',{sync_mode:'orna_cloud',sync_local_pdfs:true,store_online_pdfs:false,online_pdf_preference:'cloud',expected_updated_at:1},2);
    assert.equal(first.sync_generation,0);
    assert.ok(first.updated_at>1);
    assert.equal(await setSettings(db,'a',{sync_mode:'off',confirm_disable:true,expected_updated_at:1},3),null);
    assert.equal((await getSettings(db,'a')).sync_generation,0);
    const off=await setSettings(db,'a',{sync_mode:'off',confirm_disable:true,expected_updated_at:first.updated_at},4);
    assert.equal(off.sync_generation,1);
    const on=await setSettings(db,'a',{sync_mode:'orna_cloud',sync_local_pdfs:true,store_online_pdfs:true,expected_updated_at:off.updated_at},5);
    assert.equal(on.sync_generation,1);
    assert.equal((await setSettings(db,'a',{sync_mode:'orna_cloud',sync_local_pdfs:false,store_online_pdfs:false},6)).sync_generation,1);
    const current=await getSettings(db,'a');
    assert.equal((await setSettings(db,'a',{sync_mode:'off',confirm_disable:true,expected_updated_at:current.updated_at},7)).sync_generation,2);
    assert.equal((await getSettings(db,'b')).sync_generation,0);
  }finally{await mf.dispose();}
});
