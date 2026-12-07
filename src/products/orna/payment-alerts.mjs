// Internal Live operations alert. Never read or emit customer/payment identifiers.
const hour=3600000, cooldown=24*hour;
export async function monitorLivePayments(env,health,now=Date.now()){
  const to=env.ORNA_PAYMENT_ALERT_EMAIL;
  if(!to)return;
  if(typeof to!=='string'||!/^[-A-Za-z0-9._+]+@swordlab\.dev$/.test(to)||!env.AUTH_DB||!env.EMAIL?.send)throw Error('payment_alert_configuration');
  const db=env.AUTH_DB,token=crypto.randomUUID();
  const state=await db.prepare(`UPDATE orna_payment_alert_state SET lease_until=?,lease_token=?
    WHERE singleton=1 AND lease_until<=? AND last_check_at<?
    RETURNING failure_streak,last_check_at,last_alert_at,last_alert_key`).bind(now+10*60000,token,now,now).first();
  if(!state)return;
  const release=()=>db.prepare('UPDATE orna_payment_alert_state SET lease_until=0,lease_token=NULL WHERE singleton=1 AND lease_token=?').bind(token).run();
  try{
    // Consecutive observed hourly failures, not ordinary customer payment declines.
    const streak=health.failed?(now-state.last_check_at<=2*hour?state.failure_streak+1:1):0;
    const [events,due,reviews]=await db.batch([
      db.prepare('SELECT COUNT(*) AS count,MAX(attempts) AS attempts,MIN(received_at) AS oldest FROM orna_paddle_live_events WHERE processed_at IS NULL'),
      db.prepare(`SELECT COUNT(*) AS count FROM orna_payment_identities i
        LEFT JOIN orna_subscriptions s ON s.user_id=i.user_id
        WHERE i.provider='paddle_live' AND i.reconcile_after_at<=?
        AND (s.status IS NULL OR s.status<>'canceled' OR EXISTS(SELECT 1 FROM orna_paddle_live_mutations m WHERE m.user_id=i.user_id))`).bind(now-2*hour),
      db.prepare('SELECT COUNT(*) AS count FROM orna_paddle_live_adjustment_reviews')
    ]);
    const e=events.results[0],d=due.results[0].count,r=reviews.results[0].count;
    const issues=[];
    if(e.count>0&&(e.attempts>=3||now-e.oldest>=2*hour))issues.push(['backlog',`Webhook backlog: ${e.count}; oldest ${Math.floor((now-e.oldest)/60000)} minutes; max attempts ${e.attempts}.`]);
    if(d>0)issues.push(['overdue',`Subscription reconciliation overdue: ${d}.`]);
    if(streak>=2)issues.push(['scheduled',`Scheduled reconciliation or scan failed on ${streak} consecutive checks.`]);
    if(r>0)issues.push(['review',`Financial review signals: ${r}.`]);
    const key=issues.map(([k])=>k).join(',');
    const previous=new Set(state.last_alert_key.split(','));
    const send=issues.length>0&&(issues.some(([k])=>!previous.has(k))||now-state.last_alert_at>=cooldown);
    // Persist the streak before delivery. Failure must not advance the last-sent marker.
    await db.prepare('UPDATE orna_payment_alert_state SET last_check_at=?,failure_streak=? WHERE singleton=1 AND lease_token=?').bind(now,streak,token).run();
    if(send){
      try{
        await env.EMAIL.send({from:{email:'accounts@swordlab.dev',name:'SwordLab Operations'},to,subject:'[Orna] Payment operations alert',
          text:['Orna Live payment operations needs attention.',...issues.map(([,line])=>line),'Inspect the protected D1 console and Paddle dashboard using docs/orna-payment-provider.md. Do not retry payment mutations blindly.'].join('\n\n')});
      }catch{throw Error('payment_alert_delivery_failed');}
      await db.prepare('UPDATE orna_payment_alert_state SET last_alert_at=?,last_alert_key=? WHERE singleton=1 AND lease_token=?').bind(now,key,token).run();
    }else if(key!==state.last_alert_key){
      // Clear recovered conditions so recurrence alerts immediately.
      await db.prepare('UPDATE orna_payment_alert_state SET last_alert_key=? WHERE singleton=1 AND lease_token=?').bind(key,token).run();
    }
  }finally{await release();}
}
