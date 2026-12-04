import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {adminRequest} from '../src/shared/admin/admin.mjs';
import {backfillStorageUsage} from '../scripts/backfill-orna-storage-usage.mjs';

// Migration statements start at column zero; trigger bodies are indented.
const statements=sql=>sql.replace(/^--.*$/gm,'').split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean);
test('per-user storage counter migrates existing pointers and tracks insert, replacement, retry, tombstone and cascade atomically',async()=>{
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'usage-test'},r2Buckets:['ORNA_STORAGE'],compatibilityDate:'2026-10-26'}));
  try{
    const db=await mf.getD1Database('AUTH_DB'),bucket=await mf.getR2Bucket('ORNA_STORAGE');
    const apply=async name=>{for(const sql of statements(await readFile('migrations/auth/'+name,'utf8')))await db.prepare(sql).run();};
    for(const name of (await readdir('migrations/auth')).sort().filter(n=>n<'0010'))await apply(name);
    for(const user of ['a','b','c']){
      await db.prepare('INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,1,1)').bind(user,user,user+'@example.test').run();
      await db.prepare('INSERT INTO orna_library_state(user_id,consent_version,consented_at,sequence) VALUES (?,1,1,2)').bind(user).run();
      for(const n of [1,2])await db.prepare('INSERT INTO orna_library(user_id,record_key,payload,revision,sequence,mutation_id,updated_at) VALUES (?,?,?,1,?,?,1)').bind(user,String(n).padStart(43,'0'),JSON.stringify({kind:'record',source:'online_pdf'}),n,crypto.randomUUID()).run();
    }
    const key=n=>String(n).padStart(43,'0');
    const object=async(user,n,id,committed=1)=>db.prepare('INSERT INTO orna_pdf_objects(object_key,user_id,record_key,created_at,committed) VALUES (?,?,?,1,?)').bind(id,user,key(n),committed).run();
    await object('a',1,'old-a');await bucket.put('old-a','%PDF-legacy');
    await db.prepare('INSERT INTO orna_pdf_storage(user_id,record_key,object_key,filename) VALUES (?,?,?,?)').bind('a',key(1),'old-a','a.pdf').run();
    await object('b',1,'missing-b');await db.prepare('INSERT INTO orna_pdf_storage(user_id,record_key,object_key,filename) VALUES (?,?,?,?)').bind('b',key(1),'missing-b','b.pdf').run();
    await apply('0010_orna_pdf_storage_usage.sql');
    await apply('0011_orna_pdf_metadata.sql');await apply('0013_orna_billing.sql');await apply('0025_orna_admin_grants.sql');
    const usage=async user=>{const response=await adminRequest(new Request('https://swordlab.dev/admin/api/orna/users/'+user),db);const {user:u}=await response.json();return u.cloud_storage_bytes;};
    const options={query:async(sql,params)=>(await db.prepare(sql).bind(...params).all()).results,head:async k=>(await bucket.head(k))?.size};
    assert.equal(await usage('a'),0);assert.equal(await usage('b'),0);assert.equal(await usage('c'),0);
    assert.deepEqual(await backfillStorageUsage(options),{checked:2,missing:1,unknown:2,mismatched:0});
    assert.equal(await usage('a'),0,'dry run does not write');
    assert.deepEqual(await backfillStorageUsage({...options,apply:true}),{checked:2,missing:1,unknown:1,mismatched:0});
    assert.equal(await usage('a'),11);assert.equal(await usage('b'),0);
    await bucket.put('missing-b','%PDF-b');
    assert.deepEqual(await backfillStorageUsage({...options,apply:true}),{checked:1,missing:0,unknown:0,mismatched:0});
    assert.equal(await usage('b'),6);
    assert.deepEqual(await backfillStorageUsage({...options,apply:true}),{checked:0,missing:0,unknown:0,mismatched:0});
    const publish=async(user,n,id,size)=>{
      await object(user,n,id,0);
      const [write]=await db.batch([
        db.prepare(`INSERT INTO orna_pdf_storage(user_id,record_key,object_key,filename) VALUES (?,?,?,?)
          ON CONFLICT(user_id,record_key) DO UPDATE SET object_key=excluded.object_key,filename=excluded.filename`).bind(user,key(n),id,'a.pdf'),
        size===null?db.prepare('UPDATE orna_pdf_objects SET committed=1 WHERE object_key=?').bind(id):
          db.prepare('UPDATE orna_pdf_objects SET committed=1,size_bytes=? WHERE object_key=?').bind(size,id)
      ]);
      assert.equal(write.meta.changes,1,'legacy pointer CAS remains compatible');
    };
    await publish('a',2,'legacy-new',null);
    await bucket.put('legacy-new','%PDF-old');
    assert.equal(await usage('a'),11);
    await backfillStorageUsage({...options,apply:true});
    assert.equal(await usage('a'),19);
    await publish('a',2,'new-a',1024);
    assert.equal(await usage('a'),1035);
    await publish('a',2,'rename-a',1024);
    assert.equal(await usage('a'),1035);
    await db.prepare('UPDATE orna_pdf_storage SET size_bytes=2048 WHERE user_id=? AND record_key=?').bind('a',key(2)).run();
    assert.equal(await usage('a'),2059);
    await db.prepare('UPDATE orna_library SET payload=NULL WHERE user_id=? AND record_key=?').bind('a',key(2)).run();
    assert.equal(await usage('a'),11);
    await db.prepare('DELETE FROM orna_library_state WHERE user_id=?').bind('a').run();assert.equal(await usage('a'),0);
    assert.equal(await usage('b'),6);
    const list=await (await adminRequest(new Request('https://swordlab.dev/admin/api/orna/users'),db)).json();assert.equal(list.users.find(u=>u.id==='b').cloud_storage_bytes,6);
    await db.prepare('DELETE FROM user WHERE id=?').bind('b').run();assert.equal(await db.prepare('SELECT orna_storage_bytes FROM user WHERE id=?').bind('b').first(),null);
  }finally{await mf.dispose();}
});
