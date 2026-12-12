import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {inspectLegacyRetention} from '../scripts/orna-legacy-preflight.mjs';

function fixture(){
  const db=new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE orna_cloud_retention(user_id TEXT PRIMARY KEY,dataset_epoch TEXT,records_delete_at INTEGER,lost_at INTEGER,expired_at INTEGER);
    CREATE TABLE orna_expired_cloud_datasets(user_id TEXT,replacement_epoch TEXT,storage_bytes INTEGER,PRIMARY KEY(user_id,replacement_epoch));
    CREATE TABLE orna_expired_cloud_rows(user_id TEXT,replacement_epoch TEXT,kind TEXT,row_key TEXT,data TEXT,PRIMARY KEY(user_id,replacement_epoch,kind,row_key));
    CREATE TABLE orna_library(user_id TEXT,record_key TEXT,payload TEXT,PRIMARY KEY(user_id,record_key));
    CREATE TABLE orna_progress(user_id TEXT,record_key TEXT,PRIMARY KEY(user_id,record_key));
    CREATE TABLE orna_pdf_storage(user_id TEXT,record_key TEXT,PRIMARY KEY(user_id,record_key));
    CREATE TABLE orna_pdf_metadata(user_id TEXT,record_key TEXT,PRIMARY KEY(user_id,record_key));
    CREATE TABLE orna_pdf_objects(object_key TEXT PRIMARY KEY,user_id TEXT);
    CREATE TABLE orna_cover_objects(object_key TEXT PRIMARY KEY,user_id TEXT);`);
  const query=async(sql,args)=>{
    assert.match(sql,/^WITH sample AS MATERIALIZED/);
    return db.prepare(sql).all(...args);
  };
  return {db,query};
}

test('empty legacy inventory is conclusive for the three D1 tables only',async()=>{
  const {db,query}=fixture();
  try{
    const report=await inspectLegacyRetention({query});
    assert.equal(report.complete,true);
    assert.equal(report.retention.rows,0);
    assert.equal(report.datasets.rows,0);
    assert.equal(report.archive.rows,0);
    assert.equal(report.archive.live_record_conflicts,0);
    assert.equal(report.archive.object_key_conflicts,0);
  }finally{db.close();}
});

test('legacy inventory reports counts and overlapping live keys including tombstones, without exposing identifiers or changing data',async()=>{
  const {db,query}=fixture();
  try{
    db.exec(`INSERT INTO orna_cloud_retention VALUES ('private-user','private-epoch',100,1,100);
      INSERT INTO orna_expired_cloud_datasets VALUES ('private-user','private-epoch',42);
      INSERT INTO orna_library VALUES ('private-user','private-record',NULL);
      INSERT INTO orna_pdf_objects VALUES ('private-object','another-user');`);
    const insert=db.prepare('INSERT INTO orna_expired_cloud_rows VALUES (?,?,?,?,?)');
    for(const [kind,key] of [['orna_library','private-record'],['orna_pdf_objects','private-object'],['orna_cover_objects','private-cover'],['orna_progress','private-progress'],['unexpected-kind','private-other']]){
      insert.run('private-user','private-epoch',kind,key,'{}');
    }
    const report=await inspectLegacyRetention({query});
    assert.equal(report.complete,true);
    assert.deepEqual(report.retention,{rows:1,epochs:1,scheduled_dates:1,loss_dates:1,expired_dates:1});
    assert.deepEqual(report.datasets,{rows:1,storage_bytes:42});
    assert.equal(report.archive.rows,5);
    assert.equal(report.archive.live_record_conflicts,1);
    assert.equal(report.archive.object_key_conflicts,1);
    assert.equal(report.archive.unknown_kind,1);
    assert.equal(report.archive.pdf_objects,1);
    assert.equal(report.archive.cover_objects,1);
    assert.doesNotMatch(JSON.stringify(report),/private-|another-user|unexpected-kind/);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM orna_expired_cloud_rows').get().n,5);
    assert.equal(db.prepare('SELECT payload FROM orna_library').get().payload,null);
  }finally{db.close();}
});

test('bounded scan reports an incomplete lower bound and fails closed on query errors',async()=>{
  const {db,query}=fixture();
  try{
    for(let i=0;i<6;i++)db.prepare('INSERT INTO orna_cloud_retention VALUES (?,NULL,NULL,NULL,NULL)').run(String(i));
    const report=await inspectLegacyRetention({query,limit:3});
    assert.equal(report.complete,false);
    assert.equal(report.retention.rows,3);
    await assert.rejects(inspectLegacyRetention({query,limit:1001}),/invalid inventory limit/);
    await assert.rejects(inspectLegacyRetention({query:async()=>[]}),/invalid inventory result/);
  }finally{db.close();}
});
