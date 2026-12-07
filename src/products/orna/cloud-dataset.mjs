import {retentionStatement} from './cloud-retention.mjs';
import {effectivePlanSql} from './billing.mjs';

// Archive only committed, live dataset rows. Pending or superseded objects
// remain under the pre-existing upload/garbage collection lifecycle.
// Keep the original row values, including CAS/tombstones and R2 pointers,
// in a typed-by-kind JSON snapshot separate from every active query.
const tables=[
  ['orna_settings','user_id',['sync_mode','updated_at','sync_local_pdfs','store_online_pdfs','online_pdf_preference']],
  ['orna_library_state','user_id',['consent_version','consented_at','sequence']],
  ['orna_library','record_key',['record_key','payload','revision','sequence','mutation_id','updated_at','pdf_generation','field_times']],
  ['orna_progress','record_key',['record_key','page','revision','device_id','mutation_id','updated_at','operation_at']],
  ['orna_pdf_storage','record_key',['record_key','object_key','filename','size_bytes']],
  ['orna_pdf_metadata','record_key',['record_key','page_count','cover_key','cover_size']],
  ['orna_pdf_objects','object_key',['object_key','record_key','created_at','committed','size_bytes','upload_closed'],
    ' AND EXISTS (SELECT 1 FROM orna_pdf_storage p WHERE p.object_key=orna_pdf_objects.object_key)'],
  ['orna_cover_objects','object_key',['object_key','created_at','committed'],
    ' AND EXISTS (SELECT 1 FROM orna_pdf_metadata m WHERE m.cover_key=orna_cover_objects.object_key)']
];

// Explicit, versioned enable is the only operation that opens a fresh
// library after expiry. The entire transition is one D1 batch. Every
// destructive-to-active-namespace statement is fenced by the newly
// inserted random epoch; if eligibility or CAS changed, it is a no-op.
export async function startFreshCloudDataset(db,user,input,now){
  if(input.confirm_fresh_library!==true||!Object.hasOwn(input,'expected_updated_at')||
    typeof input.sync_local_pdfs!=='boolean'||typeof input.store_online_pdfs!=='boolean')return false;
  const epoch=crypto.randomUUID(),version=input.expected_updated_at;
  const exists='EXISTS (SELECT 1 FROM orna_expired_cloud_datasets WHERE user_id=? AND replacement_epoch=?)';
  const fence=[user,epoch], args=[user,...fence];
  const archive=db.prepare(`INSERT INTO orna_expired_cloud_datasets(user_id,replacement_epoch,previous_epoch,expired_at,archived_at,storage_bytes)
    SELECT r.user_id,?,r.dataset_epoch,r.expired_at,?,
      COALESCE((SELECT SUM(size_bytes) FROM orna_pdf_storage WHERE user_id=r.user_id),0)
      +COALESCE((SELECT SUM(cover_size) FROM orna_pdf_metadata WHERE user_id=r.user_id),0)
    FROM orna_cloud_retention r WHERE r.user_id=? AND r.expired_at IS NOT NULL AND r.eligible_until>?
      AND r.checked_at<=?
      AND ((? IS NULL AND NOT EXISTS (SELECT 1 FROM orna_settings WHERE user_id=r.user_id))
        OR EXISTS (SELECT 1 FROM orna_settings WHERE user_id=r.user_id AND updated_at=?))
      AND (${effectivePlanSql}) IN ('pro',CASE WHEN ?=1 THEN 'pro' ELSE 'plus' END)`)
    .bind(epoch,now,user,now,now,version,version,user,now,Number(input.sync_local_pdfs));
  const snapshots=tables.map(([name,key,columns,condition=''])=>{
    const json=columns.map(column=>`'${column}',${column}`).join(',');
    return db.prepare(`INSERT INTO orna_expired_cloud_rows(user_id,replacement_epoch,kind,row_key,data)
      SELECT user_id,?,'${name}',${key},json_object(${json}) FROM ${name}
      WHERE user_id=? AND ${exists}${condition}`).bind(epoch,...args);
  });
  const archivedObject=kind=>`SELECT row_key FROM orna_expired_cloud_rows
    WHERE user_id=? AND replacement_epoch=? AND kind='${kind}'`;
  const result=await db.batch([
    retentionStatement(db,user,now),archive,...snapshots,
    // Cascade removes active pointers only after their full snapshots exist.
    db.prepare('DELETE FROM orna_library_state WHERE user_id=? AND '+exists).bind(...args),
    db.prepare('DELETE FROM orna_progress WHERE user_id=? AND '+exists).bind(...args),
    // Retired committed R2 objects leave the active GC journal; their keys
    // remain in the archive. This never calls R2 delete.
    db.prepare('DELETE FROM orna_pdf_objects WHERE user_id=? AND object_key IN ('+archivedObject('orna_pdf_objects')+')').bind(...args),
    db.prepare('DELETE FROM orna_cover_objects WHERE user_id=? AND object_key IN ('+archivedObject('orna_cover_objects')+')').bind(...args),
    db.prepare('UPDATE orna_pdf_objects SET upload_closed=1 WHERE user_id=? AND committed=0 AND '+exists).bind(...args),
    // The Admin counter is physical retained usage; customer usage is the
    // active PDF pointers only. Restore the bytes subtracted by FK triggers.
    db.prepare(`UPDATE user SET orna_storage_bytes=orna_storage_bytes+
      COALESCE((SELECT storage_bytes FROM orna_expired_cloud_datasets WHERE user_id=? AND replacement_epoch=?),0)
      WHERE id=? AND ${exists}`).bind(...fence,...args),
    db.prepare(`UPDATE orna_cloud_retention SET expired_at=NULL,dataset_epoch=?
      WHERE user_id=? AND ${exists}`).bind(epoch,...args),
    db.prepare(`INSERT INTO orna_settings(user_id,sync_mode,updated_at,sync_local_pdfs,store_online_pdfs,online_pdf_preference)
      SELECT ?,'orna_cloud',?,?,?,? WHERE ${exists}
      ON CONFLICT(user_id) DO UPDATE SET sync_mode='orna_cloud',
        updated_at=MAX(orna_settings.updated_at+1,excluded.updated_at),
        sync_local_pdfs=excluded.sync_local_pdfs,store_online_pdfs=excluded.store_online_pdfs,
        online_pdf_preference=excluded.online_pdf_preference`)
      .bind(user,now,Number(input.sync_local_pdfs),Number(input.store_online_pdfs),input.online_pdf_preference??'source',...fence)
  ]);
  return result[1].meta.changes===1;
}
