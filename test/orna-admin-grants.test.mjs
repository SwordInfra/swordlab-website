import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {adminRequest} from '../src/shared/admin/admin.mjs';
import {getEntitlements,resolveEntitlements} from '../src/products/orna/billing.mjs';
import {cloudAccess} from '../src/products/orna/cloud-retention.mjs';

const origin='https://swordlab.dev';
const endpoint='/admin/api/orna/users/a/entitlement';
const now=Date.now(), until=now+86400000;
const paid={plan:'plus',status:'active',period_start_at:now-1000,period_end_at:until+1000,cancel_at_period_end:0,updated_at:now};
const grant={plan:'pro',started_at:now,ends_at:until};
test('complimentary grant only raises the existing effective plan and expires exactly at its deadline',()=>{
  assert.equal(resolveEntitlements(paid,null,now,grant).effective_plan,'pro');
  assert.equal(resolveEntitlements(paid,null,until,grant).effective_plan,'plus');
  assert.equal(resolveEntitlements({...paid,plan:'pro'},null,now,{...grant,plan:'plus'}).source,'subscription');
  assert.equal(resolveEntitlements(null,null,now,grant).source,'admin_grant');
  assert.equal(resolveEntitlements(null,null,now-1,grant).effective_plan,'free');
  assert.throws(()=>resolveEntitlements(null,null,now,{...grant,ends_at:now}));
});
test('admin mutation validates origin, actor, target, expiry and preserves subscription state; audit and grant are atomic',async()=>{
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'grants'},compatibilityDate:'2026-11-28'}));
  try{
    const db=await mf.getD1Database('AUTH_DB');
    for(const name of (await readdir('migrations/auth')).sort()){
      const sql=(await readFile('migrations/auth/'+name,'utf8')).replace(/^--.*$/gm,'');
      for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
    }
    for(const u of ['a','b'])await db.prepare('INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,1,1)').bind(u,u,u+'@example.test').run();
    const update=(body,{actor='admin-sub',requestOrigin=origin,path=endpoint}={})=>adminRequest(new Request(origin+path,{method:'PUT',headers:{origin:requestOrigin,'content-type':'application/json'},body:JSON.stringify(body)}),db,actor);
    const body={plan:'pro',ends_at:until,reason:'complimentary access'};
    assert.equal((await update(body,{actor:''})).status,403);
    assert.equal((await update(body,{requestOrigin:'https://evil.test'})).status,403);
    assert.equal((await update({...body,ends_at:now-1})).status,400);
    assert.equal((await update({...body,plan:'enterprise'})).status,400);
    assert.equal((await update(body,{path:endpoint.replace('/a/','/missing/')})).status,404);
    assert.equal((await update({...body,reason:123})).status,400);
    assert.equal((await update({...body,reason:'x'.repeat(501)})).status,400);
    assert.equal((await update({plan:'pro',ends_at:until})).status,200);
    assert.equal((await getEntitlements(db,'a')).effective_plan,'pro');
    assert.equal((await getEntitlements(db,'b')).effective_plan,'free');
    assert.equal((await cloudAccess(db,'a')).state,'eligible');
    const details=await (await adminRequest(new Request(origin+'/admin/api/orna/users/a'),db)).json();
    assert.equal(details.user.effective_plan,'pro');
    assert.equal(details.user.admin_grant.ends_at,until);
    await db.prepare("INSERT INTO orna_subscriptions(user_id,plan,status,period_start_at,period_end_at,cancel_at_period_end,updated_at) VALUES ('a','plus','active',?,?,0,?)").bind(now-1000,until+1000,now).run();
    assert.equal((await update({plan:'free',ends_at:null,reason:''})).status,200);
    assert.equal((await getEntitlements(db,'a')).effective_plan,'plus');
    assert.equal((await db.prepare("SELECT plan FROM orna_subscriptions WHERE user_id='a'").first()).plan,'plus');
    assert.equal((await update(body)).status,200);
    assert.equal(await db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='orna_cloud_retention'").first(),null);
    assert.equal((await cloudAccess(db,'a',until+1000)).state,'retained');
    const audit=(await db.prepare('SELECT * FROM orna_admin_grant_audit WHERE user_id=? ORDER BY changed_at').bind('a').all()).results;
    assert.equal(audit.length,3);assert.equal(audit.filter(row=>row.reason==='').length,2);assert.ok(audit.some(row=>row.reason==='complimentary access'));assert.ok(audit.every(row=>row.actor==='admin-sub'));assert.ok(audit.some(row=>row.previous_plan==='pro'&&row.plan==='free'));
  }finally{await mf.dispose();}
});
