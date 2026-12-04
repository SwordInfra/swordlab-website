// This module performs only provider reads and local accounting writes.
// Adjustments and subscriptions have different lifecycles.
const provider='paddle_live';
const validId=(v,p)=>typeof v==='string'&&v.startsWith(p+'_')&&/^[A-Za-z0-9_]{4,100}$/.test(v);
const actions=new Set(['refund','credit','credit_reverse','chargeback','chargeback_reverse','chargeback_warning','chargeback_warning_reverse']);
const statuses=new Set(['pending_approval','approved','rejected','reversed']);
const validType=v=>v==='full'||v==='partial';
// Keep fractional seconds to avoid collapsing distinct Paddle versions into
// the same millisecond. Paddle timestamps are RFC3339 UTC.
function version(value){
  const m=typeof value==='string'&&value.match(/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?Z$/);
  if(!m||!Number.isSafeInteger(Date.parse(value)))throw Error('live_adjustment_version');
  return m[1]+'.'+(m[2]||'').padEnd(9,'0')+'Z';
}
const revision=v=>v.replace(/[^0-9]/g,'');
const laterStatus=(a,b)=>a===b||a==='pending_approval'&&['approved','rejected','reversed'].includes(b)||a==='approved'&&b==='reversed';
function cents(v){
  if(typeof v!=='string'||!(/^-?\d{1,12}$/).test(v))throw Error('live_adjustment_amount');
  return Number(v);
}
function header(a,resource){
  if(a.id!==resource||!validId(a.id,'adj')||!validId(a.transaction_id,'txn')||!validId(a.customer_id,'ctm')||(a.subscription_id!==null&&!validId(a.subscription_id,'sub'))||!actions.has(a.action)||!statuses.has(a.status)||!validType(a.type))throw Error('live_adjustment_mismatch');
  return version(a.updated_at);
}
export async function reconcileLiveAdjustment(env,event,readProvider,syncCurrent){
  const db=env.AUTH_DB;
  const adjustment=await readProvider('/adjustments/'+event.resource_id),updated=header(adjustment,event.resource_id);
  if(event.event_id.startsWith('evt_adjscan_')){
    const prefix='evt_adjscan_'+adjustment.id+'_',hint=event.event_id.slice(prefix.length);
    const m=event.event_id.startsWith(prefix)&&hint.match(/^(\d{23})_(pending_approval|approved|rejected|reversed)$/);
    // The list was more recent than the individual GET: keep the queue
    // entry retryable instead of marking the listed change as handled.
    if(!m||revision(updated)<m[1]||revision(updated)===m[1]&&!laterStatus(m[2],adjustment.status))throw Error('live_adjustment_scan_stale');
  }
  const tx=await readProvider('/transactions/'+adjustment.transaction_id);
  if(tx.id!==adjustment.transaction_id||tx.customer_id!==adjustment.customer_id||tx.subscription_id!==adjustment.subscription_id||tx.currency_code!==adjustment.currency_code||!Array.isArray(tx.items))throw Error('live_adjustment_mismatch');
  const recognized=new Set([env.PADDLE_LIVE_PLUS_PRICE_ID,env.PADDLE_LIVE_PRO_PRICE_ID]);
  if(!tx.items.some(item=>recognized.has(item.price?.id)))return; // other Paddle products
  if(!validId(tx.subscription_id,'sub')||tx.currency_code!=='USD'||tx.collection_mode!=='automatic'||!['completed','billed'].includes(tx.status)||tx.items.some(item=>!recognized.has(item.price?.id)))throw Error('live_adjustment_transaction');
  const owner=await db.prepare('SELECT user_id,provider,customer_id,subscription_id FROM orna_payment_identities WHERE provider=? AND customer_id=?').bind(provider,tx.customer_id).first();
  if(!owner){
    // A refund can race the initial payment binding. A recognized checkout
    // must not be silently dropped while that reservation can still bind.
    const pending=await db.prepare('SELECT 1 FROM orna_paddle_live_checkout WHERE transaction_id=? OR (transaction_id IS NULL AND attempt_id=?) LIMIT 1').bind(tx.id,tx.custom_data?.orna_live_attempt||'').first();
    if(pending)throw Error('live_adjustment_owner_pending');
    return; // no account link; never infer identity from email/event
  }
  const totals=adjustment.totals;
  if(totals?.currency_code!=='USD')throw Error('live_adjustment_amount');
  const subtotal=cents(totals.subtotal),tax=cents(totals.tax),total=cents(totals.total),transactionTotal=cents(tx.details?.totals?.grand_total);
  if(subtotal+tax!==total||transactionTotal<0)throw Error('live_adjustment_amount');
  const review=adjustment.status==='approved'&&(['chargeback','chargeback_warning'].includes(adjustment.action)||(['refund','credit'].includes(adjustment.action)&&adjustment.type==='full'))?1:0;
  // The current owner is checked again within the write. Historic paid
  // transactions under the same customer are recorded but never replace the
  // currently bound subscription. A stale read cannot undo a reversal.
  const write=await db.prepare(`INSERT INTO orna_paddle_live_adjustments(adjustment_id,user_id,customer_id,subscription_id,transaction_id,action,adjustment_type,status,currency_code,subtotal_cents,tax_cents,total_cents,transaction_total_cents,provider_updated_at,observed_at,review_required)
    SELECT ?,user_id,?,?,?,?,?,?,?,?,?,?,?,?,?,? FROM orna_payment_identities WHERE user_id=? AND provider=? AND customer_id=?
    ON CONFLICT(adjustment_id) DO UPDATE SET adjustment_type=excluded.adjustment_type,status=excluded.status,subtotal_cents=excluded.subtotal_cents,tax_cents=excluded.tax_cents,total_cents=excluded.total_cents,transaction_total_cents=excluded.transaction_total_cents,provider_updated_at=excluded.provider_updated_at,observed_at=excluded.observed_at,review_required=excluded.review_required
    WHERE user_id=excluded.user_id AND customer_id=excluded.customer_id AND subscription_id=excluded.subscription_id AND transaction_id=excluded.transaction_id AND action=excluded.action
      AND (excluded.provider_updated_at>provider_updated_at OR (excluded.provider_updated_at=provider_updated_at AND (status='pending_approval' AND excluded.status IN ('approved','rejected') OR status='approved' AND excluded.status='reversed')))
      AND (status=excluded.status OR status='pending_approval' AND excluded.status IN ('approved','rejected','reversed') OR status='approved' AND excluded.status='reversed')`)
    .bind(adjustment.id,tx.customer_id,tx.subscription_id,tx.id,adjustment.action,adjustment.type,adjustment.status,'USD',subtotal,tax,total,transactionTotal,updated,Date.now(),review,owner.user_id,provider,tx.customer_id).run();
  if(write.meta.changes!==1){
    const saved=await db.prepare('SELECT * FROM orna_paddle_live_adjustments WHERE adjustment_id=?').bind(adjustment.id).first();
    if(!saved||saved.user_id!==owner.user_id||saved.customer_id!==tx.customer_id||saved.subscription_id!==tx.subscription_id||saved.transaction_id!==tx.id||saved.action!==adjustment.action)throw Error('live_adjustment_identity');
    if(saved.provider_updated_at<updated)throw Error('live_adjustment_transition');
    if(saved.provider_updated_at===updated&&!laterStatus(adjustment.status,saved.status))throw Error('live_adjustment_conflict');
    if(saved.provider_updated_at===updated&&saved.status===adjustment.status&&(saved.total_cents!==total||saved.subtotal_cents!==subtotal||saved.tax_cents!==tax||saved.adjustment_type!==adjustment.type))throw Error('live_adjustment_conflict');
  }
  const current=await db.prepare('SELECT provider,customer_id,subscription_id FROM orna_payment_identities WHERE user_id=?').bind(owner.user_id).first();
  if(current?.provider===provider&&current.customer_id===tx.customer_id&&current.subscription_id===tx.subscription_id)await syncCurrent(owner.user_id,current);
}
// Bounded scan of the provider's authoritative list, with a durable cursor
// and lease. List entries only enqueue GET work; they never grant access or
// become accounting records directly. Each sweep restarts to repair missed
// state updates as well as missed creation events.
export async function scanAdjustments(env,readProvider,enqueue,now=Date.now()){
  const db=env.AUTH_DB;
  const lease=Math.max(now,Date.now())+120000;
  const claimed=await db.prepare('UPDATE orna_paddle_live_adjustment_scan SET lease_until=? WHERE singleton=1 AND lease_until<=? RETURNING after_id').bind(lease,now).first();
  if(!claimed)return {queued:0,busy:true};
  try{
    const params=new URLSearchParams({order_by:'id[ASC]',per_page:'10'});
    if(claimed.after_id)params.set('after',claimed.after_id);
    const list=await readProvider('/adjustments?'+params,true);
    if(!Array.isArray(list.data)||list.data.length>10||typeof list.meta?.pagination?.has_more!=='boolean')throw Error('live_adjustment_scan');
    let last=claimed.after_id;
    for(const item of list.data){
      if(!validId(item.id,'adj')||last&&item.id<=last||!statuses.has(item.status))throw Error('live_adjustment_scan');
      const rev=revision(version(item.updated_at));
      await enqueue({event_id:'evt_adjscan_'+item.id+'_'+rev+'_'+item.status,event_type:'adjustment.updated',data:{id:item.id}});
      last=item.id;
    }
    const more=list.meta.pagination.has_more;
    if(more&&(!last||last===claimed.after_id))throw Error('live_adjustment_scan');
    await db.prepare('UPDATE orna_paddle_live_adjustment_scan SET after_id=?,lease_until=0 WHERE singleton=1 AND lease_until=?').bind(more?last:null,lease).run();
    return {queued:list.data.length,busy:false};
  }catch(e){
    await db.prepare('UPDATE orna_paddle_live_adjustment_scan SET lease_until=0 WHERE singleton=1 AND lease_until=?').bind(lease).run();
    throw e;
  }
}
