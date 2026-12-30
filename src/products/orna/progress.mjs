import {readingGuard} from './reading-guard.mjs';
import {readingBatch,readingSnapshot} from './reading-reset.mjs';
import {cloudAccessCondition} from './cloud-retention.mjs';
import {modeStatement} from './settings.mjs';
const keyPattern=/^[A-Za-z0-9_-]{43}$/;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const validKey=key=>typeof key==='string'&&keyPattern.test(key);
const validUUID=id=>typeof id==='string'&&uuid.test(id);
const exact=(obj,keys)=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).length===keys.length&&keys.every(k=>Object.hasOwn(obj,k));
const batchValid=items=>Array.isArray(items)&&items.length>=1&&items.length<=20;
const distinct=keys=>new Set(keys).size===keys.length;
const fields=['key','page','base_revision','device_id','mutation_id'];
const validChange=c=>(exact(c,fields)||exact(c,[...fields,'operation_at'])&&Number.isSafeInteger(c.operation_at)&&c.operation_at>0)&&validKey(c.key)&&Number.isSafeInteger(c.page)&&c.page>=1&&c.page<=10000000&&Number.isSafeInteger(c.base_revision)&&c.base_revision>=0&&validUUID(c.device_id)&&validUUID(c.mutation_id);
const query='SELECT record_key AS key,page,revision,device_id,mutation_id,updated_at,operation_at FROM orna_progress WHERE user_id=? AND record_key=?';
const select=(db,userId,key)=>db.prepare(query).bind(userId,key);
const enabled=result=>result.results[0]?.sync_mode==='orna_cloud';
const disabled=()=>json({error:'sync_mode_inactive'},409);
const json=(value,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
export async function progressRequest(db,userId,op,body,now=Date.now(),{resetVersion=0,reader=null}={}){
  const gate=cloudAccessCondition(userId,now);
  if(op==='pull'){
    if(!exact(body,['keys'])||!batchValid(body.keys)||!body.keys.every(validKey)||!distinct(body.keys))return json({error:'invalid_request'},400);
    const [mode,...rows]=await readingSnapshot(db,userId,resetVersion,[modeStatement(db,userId,now),...body.keys.map(key=>select(db,userId,key))]);
    if(!enabled(mode))return disabled();
    return json({records:rows.flatMap(r=>r.results)});
  }
  if(op==='push'){
    if(!exact(body,['changes'])||!batchValid(body.changes)||!body.changes.every(validChange)||!distinct(body.changes.map(c=>c.key)))return json({error:'invalid_request'},400);
    const {sql:guard,args:guardArgs}=readingGuard(userId,reader,now);
    // CAS still fences concurrent writes. When both operations have actual
    // reading times, an older or equal-time operation cannot replace the
    // committed one. Legacy requests have no trustworthy operation time.
    const statements=body.changes.flatMap(c=>[
      db.prepare(`INSERT INTO orna_progress (user_id,record_key,page,revision,device_id,mutation_id,updated_at,operation_at)
        SELECT ?,?,?,1,?,?,?,?
        WHERE EXISTS (SELECT 1 FROM orna_settings WHERE user_id=? AND sync_mode='orna_cloud')
          AND (${gate.sql}) AND ${guard}
          AND (EXISTS (SELECT 1 FROM orna_progress WHERE user_id=? AND record_key=?)
           OR (?=0))
        ON CONFLICT(user_id,record_key) DO UPDATE SET
          page=excluded.page,revision=orna_progress.revision+1,
          device_id=excluded.device_id,mutation_id=excluded.mutation_id,updated_at=excluded.updated_at,operation_at=excluded.operation_at
        WHERE orna_progress.revision=? AND orna_progress.mutation_id<>excluded.mutation_id
          AND (excluded.operation_at IS NULL OR orna_progress.operation_at IS NULL OR excluded.operation_at>orna_progress.operation_at)
          AND orna_progress.revision<9007199254740991`)
        .bind(userId,c.key,c.page,c.device_id,c.mutation_id,now,c.operation_at??null,userId,...gate.args,...guardArgs,userId,c.key,c.base_revision,c.base_revision),
      select(db,userId,c.key)
    ]);
    const [mode,...rows]=await readingBatch(db,userId,resetVersion,[modeStatement(db,userId,now),...statements,
      ...(reader?[db.prepare(`SELECT ${guard} AS live`).bind(...guardArgs)]:[])]);
    if(reader&&!rows.at(-1).results[0]?.live)return json({error:'record_unavailable'},409);
    if(!enabled(mode))return disabled();
    return json({results:body.changes.map((c,i)=>{
      const record=rows[2*i+1].results[0]||null;
      const applied=record?.mutation_id===c.mutation_id&&record.device_id===c.device_id&&record.page===c.page&&record.revision===c.base_revision+1&&record.operation_at===(c.operation_at??null);
      return {key:c.key,status:applied?'applied':!record&&c.base_revision===0?'quota':'conflict',record};
    })});
  }
  return json({error:'not_found'},404);
}
