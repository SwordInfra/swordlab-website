import {resolveEntitlements} from './billing.mjs';
import {retentionStatement} from './cloud-retention.mjs';

// Internal service only. No Worker route calls it in this phase.
// Future adapters must authenticate events, fetch the authoritative provider
// state using server credentials, verify products/prices and live/test mode,
// and establish customer ownership before binding an identity.
const validId=id=>typeof id==='string'&&/^[A-Za-z0-9_.:-]{1,200}$/.test(id);
function identity(value){
  if(!value||!['provider','customer_id','subscription_id'].every(k=>validId(value[k])))throw Error('invalid_payment_identity');
  return [value.provider,value.customer_id,value.subscription_id];
}

export async function bindPaymentIdentity(db,userId,link){
  const ids=identity(link);
  if(typeof userId!=='string'||!userId||userId.length>256)throw Error('invalid_account');
  // Only verified accounts can acquire an initial link. Never replace an
  // existing mapping or infer ownership from an email address or event body.
  const [,read]=await db.batch([
    db.prepare(`INSERT INTO orna_payment_identities(user_id,provider,customer_id,subscription_id)
      SELECT id,?,?,? FROM user WHERE id=? AND emailVerified=1
      ON CONFLICT DO NOTHING`).bind(...ids,userId),
    db.prepare(`SELECT user_id FROM orna_payment_identities
      WHERE user_id=? AND provider=? AND customer_id=? AND subscription_id=?`).bind(userId,...ids)
  ]);
  return !!read.results[0];
}

export async function reconcilePaymentEvent(db,event,fetchCurrent){
  const ids=identity(event);
  if(!validId(event.event_id)||typeof fetchCurrent!=='function')throw Error('invalid_payment_event');
  const key=event.event_id;
  // Each notification, irrespective of its delivery order, requests fresh
  // provider state. A new claim fences off older in-flight provider reads.
  const claim=await db.prepare(`UPDATE orna_payment_identities
    SET generation=generation+1,pending_event_id=?
    WHERE provider=? AND customer_id=? AND subscription_id=?
      AND NOT EXISTS (SELECT 1 FROM orna_payment_receipts WHERE provider=? AND event_id=?)
    RETURNING user_id,generation`).bind(key,...ids,ids[0],key).first();
  if(!claim){
    const receipt=await db.prepare('SELECT 1 AS processed FROM orna_payment_receipts WHERE provider=? AND event_id=?').bind(ids[0],key).first();
    return receipt?'duplicate':'unmapped';
  }

  // No event payload is trusted as proof of a paid entitlement. The adapter
  // must retrieve current state, not translate a possibly delayed event body.
  const current=await fetchCurrent({provider:ids[0],customer_id:ids[1],subscription_id:ids[2]});
  const returned=identity(current);
  if(returned.some((id,i)=>id!==ids[i]))throw Error('payment_identity_mismatch');
  const now=Date.now();
  const row={plan:current.plan,status:current.status,period_start_at:current.period_start_at,
    period_end_at:current.period_end_at,cancel_at_period_end:current.cancel_at_period_end,updated_at:now};
  const hasDowngrade=Object.hasOwn(current,'pending_downgrade_at');
  if(hasDowngrade)row.pending_downgrade_at=current.pending_downgrade_at;
  resolveEntitlements(row,null,now); // strict shared schema validation

  // A single D1 batch atomically publishes the subscription and receipt. The
  // fence also checks that another account hasn't processed this event ID.
  const guard=`user_id=? AND provider=? AND customer_id=? AND subscription_id=?
    AND generation=? AND pending_event_id=?
    AND NOT EXISTS (SELECT 1 FROM orna_payment_receipts WHERE provider=? AND event_id=?)`;
  const params=[claim.user_id,...ids,claim.generation,key,ids[0],key];
  const [,write]=await db.batch([
    retentionStatement(db,claim.user_id,now),
    db.prepare(`INSERT INTO orna_subscriptions(user_id,plan,status,period_start_at,period_end_at,cancel_at_period_end,updated_at${hasDowngrade?',pending_downgrade_at':''})
      SELECT user_id,?,?,?,?,?,?${hasDowngrade?',?':''} FROM orna_payment_identities WHERE ${guard}
      ON CONFLICT(user_id) DO UPDATE SET plan=excluded.plan,status=excluded.status,
        period_start_at=excluded.period_start_at,period_end_at=excluded.period_end_at,
        cancel_at_period_end=excluded.cancel_at_period_end,updated_at=excluded.updated_at${hasDowngrade?',pending_downgrade_at=excluded.pending_downgrade_at':''}`)
      .bind(row.plan,row.status,row.period_start_at,row.period_end_at,row.cancel_at_period_end,row.updated_at,...(hasDowngrade?[row.pending_downgrade_at]:[]),...params),
    retentionStatement(db,claim.user_id,now),
    db.prepare(`INSERT INTO orna_payment_receipts(provider,event_id,processed_at)
      SELECT provider,?,? FROM orna_payment_identities WHERE ${guard}`).bind(key,now,...params)
  ]);
  // Superseded or failed reads must be retried/reconciled by the caller, not
  // acknowledged as processed. Receipts are created only with the paid state.
  return write.meta.changes===1?'applied':'superseded';
}
