import {readingBatch} from './reading-reset.mjs';
import {effectivePlanSql,plans} from './billing.mjs';
import {cloudAccessCondition} from './cloud-retention.mjs';

// Customer usage counts published PDF originals only. The Admin counter
// continues to include covers. Metadata, pending objects and GC are excluded.
export const pdfUsageSql=user=>`(SELECT COALESCE(SUM(size_bytes),0) FROM orna_pdf_storage WHERE user_id=${user})`;
const limitSql=`CASE (${effectivePlanSql}) WHEN 'plus' THEN ${plans.plus.limits.storage_bytes} WHEN 'pro' THEN ${plans.pro.limits.storage_bytes} ELSE 0 END`;

// Exclude either the current reservation (on retry) or the complete candidate
// (on commit). The caller supplies the net increase at commit, so an exact
// rename can succeed even when a downgrade left the account over quota.
export function storageCapacity(user,now,increase,object,part=null){
  if(increase<=0)return {sql:'1',args:[]};
  const exclusion=part===null?'p.object_key<>?':'(p.object_key<>? OR p.part_number<>?)';
  return {sql:`NOT EXISTS (SELECT 1 FROM orna_pdf_storage WHERE user_id=? AND size_bytes IS NULL)
    AND ${pdfUsageSql('?')} + COALESCE((SELECT SUM(p.size_bytes)
      FROM orna_pdf_upload_parts p JOIN orna_pdf_objects o ON o.object_key=p.object_key
      WHERE o.user_id=? AND o.committed=0 AND o.upload_closed=0 AND o.created_at>? AND ${exclusion}),0)
      + ? <= ${limitSql}`,
    args:[user,user,user,now-3600000,object,...(part===null?[]:[part]),increase,user,now]};
}

export async function reservePdfPart(db,user,key,object,part,size,now=Date.now(),resetVersion=0){
  const capacity=storageCapacity(user,now,size,object,part);
  const gate=cloudAccessCondition(user,now);
  const [write,existing]=await readingBatch(db,user,resetVersion,[
    db.prepare(`INSERT INTO orna_pdf_upload_parts(object_key,part_number,size_bytes)
      SELECT ?,?,? WHERE EXISTS (SELECT 1 FROM orna_pdf_objects
        WHERE object_key=? AND user_id=? AND record_key=? AND committed=0 AND upload_closed=0
        AND created_at>?)
      AND (${gate.sql}) AND (${capacity.sql})
      ON CONFLICT(object_key,part_number) DO UPDATE SET size_bytes=excluded.size_bytes
      WHERE orna_pdf_upload_parts.size_bytes=excluded.size_bytes`)
      .bind(object,part,size,object,user,key,now-3600000,...gate.args,...capacity.args),
    db.prepare(`SELECT o.upload_closed,o.committed,o.created_at,p.size_bytes
      FROM orna_pdf_objects o LEFT JOIN orna_pdf_upload_parts p
      ON p.object_key=o.object_key AND p.part_number=?
      WHERE o.object_key=? AND o.user_id=? AND o.record_key=?`).bind(part,object,user,key)
  ]);
  if(write.meta.changes===1)return 'ok';
  const row=existing.results[0];
  if(!row||row.upload_closed||row.committed||row.created_at<=now-3600000)return 'expired';
  if(row.size_bytes!=null&&row.size_bytes!==size)return 'invalid';
  return 'quota';
}

// A completion cannot publish a part for which no size-bound URL was issued.
// Actual object size is independently verified by R2 and the final CAS.
export async function reservedManifest(db,object,size,partSize){
  const {results}=await db.prepare(`SELECT part_number,size_bytes FROM orna_pdf_upload_parts WHERE object_key=?`).bind(object).all();
  const parts=new Map(results.map(p=>[p.part_number,p.size_bytes]));
  for(let i=1;i<=Math.ceil(size/partSize);i++){
    if(parts.get(i)!==Math.min(partSize,size-(i-1)*partSize))return false;
  }
  return true;
}
