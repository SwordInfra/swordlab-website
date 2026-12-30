import {effectivePlanSql} from './billing.mjs';

// Page and catalog observations must still target the same live PDF and
// authorized session at commit, even if the initial lookup succeeded.
export function readingGuard(userId,reader,now){
  const local=reader?.source==='local_pdf';
  const guard=reader?`EXISTS (SELECT 1 FROM orna_library l
    JOIN orna_library_state s ON s.user_id=l.user_id AND s.consent_version=1
    JOIN orna_device_session d ON d.user_id=l.user_id
    JOIN user u ON u.id=d.user_id AND u.emailVerified=1
    WHERE l.user_id=? AND l.record_key=? AND json_extract(l.payload,'$.created_at')=?
    AND json_extract(l.payload,'$.source')=? AND d.id=? AND d.access_hash=? AND d.access_expires_at>? AND d.lease_expires_at>?
    AND (NOT EXISTS (SELECT 1 FROM orna_membership_cutover WHERE id=1)
      OR EXISTS (SELECT 1 FROM orna_memberships WHERE user_id=d.user_id))
    ${local?`AND (${effectivePlanSql})='pro' AND EXISTS (
      SELECT 1 FROM orna_pdf_locations p JOIN orna_settings t ON t.user_id=p.user_id
      WHERE p.user_id=l.user_id AND p.record_key=l.record_key AND p.provider='orna_cloud' AND t.sync_local_pdfs=1)`:''})`:'1';
  const guardArgs=reader?[userId,reader.key,reader.createdAt,reader.source,reader.device,reader.accessHash,now,now,...(local?[userId,now]:[])]:[];
  return {sql:guard,args:guardArgs};
}
