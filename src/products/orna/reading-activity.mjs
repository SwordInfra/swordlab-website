const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const exact=(obj,keys)=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).length===keys.length&&keys.every(k=>Object.hasOwn(obj,k));
const validDate=date=>typeof date==='string'&&/^[1-9][0-9]{3}-[0-9]{2}-[0-9]{2}$/.test(date)&&!Number.isNaN(Date.parse(date+'T00:00:00Z'))&&new Date(date+'T00:00:00Z').toISOString().slice(0,10)===date;
const validDelta=d=>exact(d,['date','seconds'])&&validDate(d.date)&&Number.isSafeInteger(d.seconds)&&d.seconds>0&&d.seconds<=1000000000;
const json=(value,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const pad=n=>String(n).padStart(2,'0');
function periods(day){
  const thursday=new Date(day+'T00:00:00Z');
  thursday.setUTCDate(thursday.getUTCDate()+3-(thursday.getUTCDay()+6)%7);
  const y=thursday.getUTCFullYear(),w=Math.ceil(((thursday-Date.UTC(y,0,1))/86400000+1)/7);
  return [day.slice(0,4),day.slice(0,7),y+'-W'+pad(w),'ALL'];
}
function recentStart(day){
  const d=new Date(day+'T00:00:00Z');d.setUTCDate(d.getUTCDate()-29);
  return d.toISOString().slice(0,10);
}
const state=(db,id)=>db.prepare(`SELECT COALESCE(reset_version,0) AS reset_version, COALESCE(clearing,0) AS clearing,
  CASE WHEN cleared_at IS NULL THEN 0 ELSE reset_version END AS account_version
  FROM (SELECT ? AS user_id) LEFT JOIN orna_cloud_reset USING(user_id)`).bind(id);
const receipt=(db,id,mutation)=>db.prepare('SELECT mutation_id FROM orna_reading_activity_receipt WHERE user_id=? AND mutation_id=?').bind(id,mutation);
function snapshot(db,id,date){
  const year=date.slice(0,4),week=periods(date)[2];
  // Calendar-year aggregates, current ISO week, rolling 30 daily values
  // (including the preceding year), and materialized lifetime total.
  return db.prepare(`SELECT period,read_seconds,active_days FROM orna_reading_summary
    WHERE user_id=? AND (period IN ('ALL',?,?) OR period BETWEEN ? AND ? OR
    (period BETWEEN ? AND ? AND length(period)=10)) ORDER BY period`)
    .bind(id,year,week,year+'-01',year+'-12-31',recentStart(date),date);
}
function respond(version,rows,body,resetVersion){
  const {reset_version,clearing}=version.results[0];
  if(clearing)return json({error:'clear_in_progress'},409);
  if(version.results[0].account_version!==resetVersion)return json({error:'reading_reset_required'},409);
  if(body.mutation_id&&body.reset_version!==reset_version)return json({error:'activity_reset',reset_version},409);
  return json({reset_version,summaries:rows.results,...(body.mutation_id?{ack:body.mutation_id}:{})});
}
export async function readingActivityRequest(db,userId,body,{resetVersion=0}={}){
  const push=exact(body,['date','mutation_id','reset_version','deltas']);
  if(!validDate(body?.date)||!push&&!exact(body,['date'])||push&&(
    typeof body.mutation_id!=='string'||!uuid.test(body.mutation_id)||!Number.isSafeInteger(body.reset_version)||body.reset_version<0||
    !Array.isArray(body.deltas)||!body.deltas.length||body.deltas.length>31||!body.deltas.every(validDelta)||
    new Set(body.deltas.map(d=>d.date)).size!==body.deltas.length))return json({error:'invalid_request'},400);
  const read=[state(db,userId),snapshot(db,userId,body.date)];
  if(!push)return respond(...await db.batch(read),body,resetVersion);
  // The authenticated owner may sync on any plan, even with Cloud Sync Off.
  // Clearing remains a transactional fence for both receipts and aggregates.
  const guard=`COALESCE((SELECT reset_version FROM orna_cloud_reset WHERE user_id=?),0)=?
    AND NOT EXISTS(SELECT 1 FROM orna_cloud_reset WHERE user_id=? AND (clearing=1 OR (cleared_at IS NOT NULL AND reset_version<>?)))`;
  const args=[userId,body.reset_version,userId,resetVersion];
  const upsert=`ON CONFLICT(user_id,period) DO UPDATE SET read_seconds=read_seconds+excluded.read_seconds,
    active_days=active_days+excluded.active_days`;
  const guardedReceipt=`(${guard}) AND EXISTS(SELECT 1 FROM orna_reading_activity_receipt WHERE user_id=? AND mutation_id=?)`;
  const guardedArgs=[...args,userId,body.mutation_id];
  const writes=[db.prepare(`INSERT INTO orna_reading_activity_receipt(user_id,mutation_id) SELECT ?,? WHERE ${guard}`).bind(userId,body.mutation_id,...args)];
  for(const d of body.deltas){
    // Parent rows are written before the day, so a new active date adds
    // exactly one to every containing period, even across concurrent clients.
    writes.push(db.prepare(`INSERT INTO orna_reading_summary(user_id,period,read_seconds,active_days)
      SELECT ?,column1,?,CASE WHEN EXISTS(SELECT 1 FROM orna_reading_summary WHERE user_id=? AND period=?) THEN 0 ELSE 1 END
      FROM (VALUES (?),(?),(?),(?)) WHERE ${guardedReceipt} ${upsert}`)
      .bind(userId,d.seconds,userId,d.date,...periods(d.date),...guardedArgs));
    writes.push(db.prepare(`INSERT INTO orna_reading_summary(user_id,period,read_seconds,active_days)
      SELECT ?,?,?,1 WHERE ${guardedReceipt}
      ON CONFLICT(user_id,period) DO UPDATE SET read_seconds=read_seconds+excluded.read_seconds`)
      .bind(userId,d.date,d.seconds,...guardedArgs));
  }
  writes.push(db.prepare(`INSERT INTO orna_export_state(user_id,revision) SELECT ?,1 WHERE ${guardedReceipt}
    ON CONFLICT(user_id) DO UPDATE SET revision=revision+1`).bind(userId,...guardedArgs));
  try{
    const results=await db.batch([...writes,...read]);
    return respond(...results.slice(-2),body,resetVersion);
  }catch(error){
    // Unique receipt conflict rolls back the entire transaction. Only a
    // committed receipt can acknowledge an uncertain request; a different
    // database failure must remain retryable.
    const [version,rows,seen]=await db.batch([...read,receipt(db,userId,body.mutation_id)]);
    if(version.results[0].clearing||version.results[0].account_version!==resetVersion||version.results[0].reset_version!==body.reset_version||seen.results.length)
      return respond(version,rows,body,resetVersion);
    throw error;
  }
}
