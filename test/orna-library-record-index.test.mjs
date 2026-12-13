import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFile} from 'node:fs/promises';

const migration=new URL('../migrations/auth/0044_orna_library_record_index.sql',import.meta.url);
const count="SELECT COUNT(*) AS n FROM orna_library WHERE user_id=? AND json_extract(payload,'$.kind')='record'";
const sourceCount=count+" AND json_extract(payload,'$.source')=?";
function fixture(){
 const db=new DatabaseSync(':memory:');
 db.exec(`CREATE TABLE orna_library (
 user_id TEXT NOT NULL,record_key TEXT NOT NULL,payload TEXT CHECK(payload IS NULL OR json_valid(payload)),
 PRIMARY KEY(user_id,record_key)) WITHOUT ROWID;
 INSERT INTO orna_library VALUES ('a','web','{"kind":"record","source":"web"}'),('a','pdf','{"kind":"record","source":"online_pdf"}'),('a','category','{"kind":"category"}'),('a','deleted',NULL),('b','web','{"kind":"record","source":"web"}');`);
 return db;
}
test('partial record index supports usage, quota and source count queries without scanning tombstones',async()=>{
 const db=fixture();
 try{
  const before=db.prepare('EXPLAIN QUERY PLAN '+count).all('a').map(r=>r.detail).join(' ');
  assert.doesNotMatch(before,/orna_library_live_records/);
  db.exec(await readFile(migration,'utf8'));
  for(const [query,params] of [[count,['a']],[sourceCount,['a','web']]]){
   const plan=db.prepare('EXPLAIN QUERY PLAN '+query).all(...params).map(r=>r.detail).join(' ');
   assert.match(plan,/orna_library_live_records/);
  }
  const n=id=>db.prepare(count).get(id).n;
  assert.equal(n('a'),2);assert.equal(n('b'),1);
  db.exec("UPDATE orna_library SET payload=NULL WHERE user_id='a' AND record_key='web'");
  assert.equal(n('a'),1);
  db.exec("UPDATE orna_library SET payload='{\"kind\":\"record\",\"source\":\"local_pdf\"}' WHERE user_id='a' AND record_key='web'");
  assert.equal(n('a'),2);
  assert.equal(db.prepare(sourceCount).get('a','local_pdf').n,1);
  db.exec("DELETE FROM orna_library WHERE user_id='a'");
  assert.equal(n('a'),0);assert.equal(n('b'),1);
 }finally{db.close();}
});
