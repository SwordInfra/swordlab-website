import {SignJWT,jwtVerify} from 'jose';

// Only a browser-confirmed account clear may publish a device reset. Legacy
// cloud-only operations keep their original scope through retries and replay.
export const clearPath="/api/products/orna/data/v1/clear";
export const CLEAR_BATCH_SIZE=100;
const lifetime=15*60;
const encoder=new TextEncoder();
const invalid=()=>Error('clear_authorization_invalid');
const changed=()=>Error('clear_changed');
const validCounter=n=>Number.isSafeInteger(n)&&n>=0;
const validSession=s=>Boolean(s?.user?.emailVerified&&s.user.id&&s.session?.id);
const digest=async value=>new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(JSON.stringify(value))));
const signingKey=secret=>digest(['orna-clear-v1',secret]);
const binding=async s=>btoa(String.fromCharCode(...await digest(['orna-clear-session-v1',s.user.id,s.session.id]))).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
const stateSql=`SELECT
  COALESCE((SELECT reset_version FROM orna_cloud_reset WHERE user_id=?),0) AS reset_version,
  COALESCE((SELECT clearing FROM orna_cloud_reset WHERE user_id=?),0) AS clearing,
  (SELECT cleared_at FROM orna_cloud_reset WHERE user_id=?) AS cleared_at,
  (SELECT updated_at FROM orna_settings WHERE user_id=?) AS settings_updated_at`;
const remainingSql=`SELECT
  (SELECT COUNT(*) FROM orna_library WHERE user_id=?) AS catalog,
  (SELECT COUNT(*) FROM orna_progress WHERE user_id=?) AS progress,
  (SELECT COUNT(*) FROM orna_pdf_objects WHERE user_id=? AND committed=0 AND upload_closed=0) AS uploads,
  (SELECT COUNT(*) FROM orna_reading_summary WHERE user_id=?)+(SELECT COUNT(*) FROM orna_reading_activity_receipt WHERE user_id=?) AS activity`;
const state=(db,id)=>db.prepare(stateSql).bind(id,id,id,id);
const remaining=(db,id)=>db.prepare(remainingSql).bind(id,id,id,id,id);
const operationScope=clearedAt=>clearedAt===null?'cloud_only':'all_reading_data';
const view=(id,{cleared_at,...s},r)=>({user_id:id,...s,scope:s.clearing?operationScope(cleared_at):'all_reading_data',clearing:!!s.clearing,remaining:{...r}});
const fence='EXISTS(SELECT 1 FROM orna_cloud_reset WHERE user_id=? AND reset_version=? AND clearing=1)';
const zero=()=>({catalog:0,progress:0,uploads:0,activity:0});

export const clearStatements=(db,id)=>[state(db,id),remaining(db,id)];
export const clearView=(id,[s,r])=>view(id,s.results[0],r.results[0]);
export async function clearStatus(db,session){
  if(!validSession(session))throw invalid();
  const id=session.user.id;
  return clearView(id,await db.batch(clearStatements(db,id)));
}

async function capability(secret,session,version,now){
  const iat=Math.floor(now/1000);
  return new SignJWT({owner:await binding(session),reset_version:version})
    .setProtectedHeader({alg:'HS256',typ:'JWT'})
    .setIssuer('orna-cloud-clear').setAudience('orna-cloud-clear-v1')
    .setIssuedAt(iat).setExpirationTime(iat+lifetime).sign(await signingKey(secret));
}

// Caller must verify the current password and rate-limit attempts BEFORE
// invoking this function. A fresh authorization resumes the same clearing
// version, without starting another operation or extending an old token.
export async function beginClear(db,secret,session,expected,now=Date.now()){
  if(!validSession(session)||!validCounter(now))throw invalid();
  if(!expected||expected.expected_user_id!==session.user.id||!validCounter(expected.reset_version)||
     !(expected.settings_updated_at===null||validCounter(expected.settings_updated_at)))throw changed();
  const id=session.user.id;
  const previous=expected.reset_version,settings=expected.settings_updated_at;
  const current=await clearStatus(db,session);
  // A resume form can outlive the clear it saw. Treat completion as a
  // conflict even when the settings and version have not changed.
  if(current.clearing!==expected.expected_clearing||current.scope!==expected.scope||
    current.reset_version!==previous||current.settings_updated_at!==settings)throw changed();
  if(current.clearing)return {...current,token:await capability(secret,session,previous,now)};
  if(previous===Number.MAX_SAFE_INTEGER)throw changed();
  const version=previous+1;
  // The timestamp and version are committed atomically, even for an empty
  // catalog or a Free account with no settings. Never rewrite user choices.
  const [started,,s,r]=await db.batch([
    db.prepare(`INSERT INTO orna_cloud_reset(user_id,reset_version,clearing,cleared_at)
      SELECT ?,?,1,? WHERE (SELECT updated_at FROM orna_settings WHERE user_id=?) IS ?
        AND COALESCE((SELECT reset_version FROM orna_cloud_reset WHERE user_id=?),0)=?
        AND NOT EXISTS(SELECT 1 FROM orna_cloud_reset WHERE user_id=? AND clearing=1)
        AND EXISTS(SELECT 1 FROM user WHERE id=? AND emailVerified=1)
      ON CONFLICT(user_id) DO UPDATE SET reset_version=excluded.reset_version,clearing=1,
        cleared_at=MAX(COALESCE(orna_cloud_reset.cleared_at,0),excluded.cleared_at)
      WHERE orna_cloud_reset.reset_version=? AND orna_cloud_reset.clearing=0`)
      .bind(id,version,now,id,settings,id,previous,id,id,previous),
    db.prepare(`INSERT INTO orna_export_state(user_id,revision) SELECT ?,1
      WHERE changes()=1 AND ${fence}
      ON CONFLICT(user_id) DO UPDATE SET revision=revision+1`).bind(id,id,version),
    state(db,id),remaining(db,id)
  ]);
  if(started.meta.changes!==1)throw changed();
  return {...view(id,s.results[0],r.results[0]),token:await capability(secret,session,version,now)};
}

async function authorizedVersion(secret,session,token,now){
  if(!validSession(session)||!validCounter(now)||typeof token!=='string'||token.length>2048)throw invalid();
  try{
    const {payload:p}=await jwtVerify(token,await signingKey(secret),{
      algorithms:['HS256'],issuer:'orna-cloud-clear',audience:'orna-cloud-clear-v1',
      currentDate:new Date(now),requiredClaims:['iat','exp']
    });
    if(p.owner!==await binding(session)||!validCounter(p.reset_version)||p.reset_version===0||
      p.exp-p.iat!==lifetime||p.iat>Math.floor(now/1000))throw invalid();
    return p.reset_version;
  }catch{throw invalid();}
}

// No cursor, task or counters. Each request works only on rows still
// present, and every destructive statement repeats the owner/version fence.
// Catalog FK cascades detach PDF/cover pointers, retaining immutable journals.
// Closed uploads no longer reserve quota; journals/parts stay until existing
// GC and R2 incomplete-multipart lifecycle remove them.
export async function clearBatch(db,secret,session,token,now=Date.now()){
  const version=await authorizedVersion(secret,session,token,now);
  const id=session.user.id;
  const [, , , , , ,s,r]=await db.batch([
    db.prepare(`DELETE FROM orna_library WHERE user_id=? AND record_key IN
      (SELECT record_key FROM orna_library WHERE user_id=? ORDER BY record_key LIMIT ?) AND ${fence}`)
      .bind(id,id,CLEAR_BATCH_SIZE,id,version),
    db.prepare(`DELETE FROM orna_progress WHERE user_id=? AND record_key IN
      (SELECT record_key FROM orna_progress WHERE user_id=? ORDER BY record_key LIMIT ?) AND ${fence}`)
      .bind(id,id,CLEAR_BATCH_SIZE,id,version),
    db.prepare(`UPDATE orna_pdf_objects SET upload_closed=1 WHERE user_id=? AND committed=0 AND upload_closed=0
      AND object_key IN (SELECT object_key FROM orna_pdf_objects WHERE user_id=? AND committed=0 AND upload_closed=0 ORDER BY object_key LIMIT ?)
      AND ${fence}`).bind(id,id,CLEAR_BATCH_SIZE,id,version),
    db.prepare(`DELETE FROM orna_reading_summary WHERE user_id=? AND period IN
      (SELECT period FROM orna_reading_summary WHERE user_id=? ORDER BY period LIMIT ?) AND ${fence}`)
      .bind(id,id,CLEAR_BATCH_SIZE,id,version),
    db.prepare(`DELETE FROM orna_reading_activity_receipt WHERE user_id=? AND mutation_id IN
      (SELECT mutation_id FROM orna_reading_activity_receipt WHERE user_id=? ORDER BY mutation_id LIMIT ?) AND ${fence}`)
      .bind(id,id,CLEAR_BATCH_SIZE,id,version),
    // Keep ordinary consent and the monotonic catalog sequence. Neither is
    // reading data; deleting them would invalidate old clients’ cursors.
    db.prepare(`UPDATE orna_cloud_reset SET clearing=0 WHERE user_id=? AND reset_version=? AND clearing=1
      AND NOT EXISTS(SELECT 1 FROM orna_library WHERE user_id=?)
      AND NOT EXISTS(SELECT 1 FROM orna_progress WHERE user_id=?)
      AND NOT EXISTS(SELECT 1 FROM orna_pdf_objects WHERE user_id=? AND committed=0 AND upload_closed=0)
      AND NOT EXISTS(SELECT 1 FROM orna_reading_summary WHERE user_id=?)
      AND NOT EXISTS(SELECT 1 FROM orna_reading_activity_receipt WHERE user_id=?)`)
      .bind(id,version,id,id,id,id,id),
    state(db,id),remaining(db,id)
  ]);
  const current=s.results[0];
  if(current.reset_version!==version)throw changed();
  // Replay of a completed token cannot touch or report a newer live library.
  return {user_id:id,scope:operationScope(current.cleared_at),reset_version:version,clearing:!!current.clearing,remaining:current.clearing?{...r.results[0]}:zero()};
}
