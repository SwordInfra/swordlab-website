import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';

const sql=async name=>readFile(new URL('../migrations/auth/'+name+'.sql',import.meta.url),'utf8');
const obsolete=['orna_cloud_retention','orna_expired_cloud_datasets','orna_expired_cloud_rows'];
async function fixture(){
  const db=new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  for(const name of ['0001_auth','0013_orna_billing','0021_orna_cloud_retention','0034_orna_cloud_datasets','0035_orna_retention_deadline'])db.exec(await sql(name));
  db.exec("INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES ('a','A','a@example.test',1,1,1); INSERT INTO orna_cloud_retention(user_id,eligible_until,checked_at) VALUES ('a',100,1); INSERT INTO orna_trials(user_id,started_at,ends_at) VALUES ('a',1,604800001)");
  return db;
}
const tables=db=>db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map(r=>r.name);
async function migrate(db){
  const migration=await sql('0040_orna_retire_retention_tables');
  db.exec('BEGIN');
  try{db.exec(migration);db.exec('COMMIT');}catch(error){db.exec('ROLLBACK');throw error;}
}
test('retire empty archives and inert journals without affecting account or entitlement data',async()=>{
  const db=await fixture();
  try{
    const before=tables(db).filter(n=>!obsolete.includes(n));
    const trial=db.prepare('SELECT * FROM orna_trials').all();
    await migrate(db);
    assert.deepEqual(tables(db),before);
    assert.deepEqual(db.prepare('SELECT * FROM orna_trials').all(),trial);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM user').get().n,1);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
  }finally{db.close();}
});
for(const [name,seed] of [
  ['epoch',"UPDATE orna_cloud_retention SET dataset_epoch='old'"],
  ['loss timestamp',"UPDATE orna_cloud_retention SET eligible_until=NULL,lost_at=1"],
  ['deletion deadline',"UPDATE orna_cloud_retention SET records_delete_at=100"],
  ['expired timestamp',"UPDATE orna_cloud_retention SET expired_at=100"],
  ['archive',"INSERT INTO orna_expired_cloud_datasets VALUES ('a','old',NULL,1,1,0); INSERT INTO orna_expired_cloud_rows VALUES ('a','old','orna_library','key','{}')"]
]){
  test('refuse schema retirement with '+name,async()=>{
    const db=await fixture();
    try{
      db.exec(seed);
      const before=tables(db);
      await assert.rejects(migrate(db),/CHECK constraint failed/);
      assert.deepEqual(tables(db),before);
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orna_cloud_retention').get().n,1);
      if(name==='archive')assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orna_expired_cloud_rows').get().n,1);
    }finally{db.close();}
  });
}
