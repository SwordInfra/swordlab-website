// Activity's legacy reset_version also counts historical cloud-only clears.
// Only a timestamped, explicit account clear is a client reset.
const state=(db,id)=>db.prepare('SELECT reset_version,clearing,cleared_at FROM orna_cloud_reset WHERE user_id=?').bind(id);
export async function readingReset(db,id){
  const row=await state(db,id).first();
  if(!row)return null;
  return {version:row.cleared_at===null?0:row.reset_version,cleared_at:row.cleared_at,clearing:!!row.clearing};
}

export async function readingAccess(db,id,request,write){
  const reset=await readingReset(db,id);
  if(reset?.clearing)return {error:'clear_in_progress'};
  const version=reset?.version??0;
  const header=request.headers.get('X-Orna-Reset-Version');
  if((header!==null||write&&version!==0)&&header!==String(version))return {error:'reading_reset_required'};
  return {version};
}

// Recheck inside the transaction. A clear can start AND finish between
// accepting an HTTP request and committing a mutation.
export async function readingBatch(db,id,version,statements){
  const [, ...results]=await db.batch([
    db.prepare('INSERT INTO orna_reading_write_guard(user_id,reset_version) VALUES (?,?)').bind(id,version),
    ...statements
  ]);
  return results;
}

// Keep list, progress pull and cover lookups read-only. Check the version
// from the same D1 snapshot before returning any rows to the client.
export async function readingSnapshot(db,id,version,statements){
  const [status,...results]=await db.batch([state(db,id),...statements]);
  const row=status.results[0];
  if(row?.clearing)throw Error('clear_in_progress');
  if((row?.cleared_at==null?0:row.reset_version)!==version)throw Error('reading_reset_required');
  return results;
}
