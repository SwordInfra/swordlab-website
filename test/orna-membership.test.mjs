import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {activateOrnaMembership,getOrnaMembership,prepareOrnaActivation,ornaMembershipCutover} from '../src/products/orna/membership.mjs';
import {getEntitlements,TRIAL_DURATION_MS} from '../src/products/orna/billing.mjs';

test('staged membership foundation, atomic cutover and first activation trial',async()=>{
 const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'membership'},compatibilityDate:'2026-11-28'}));
 try{
  const db=await mf.getD1Database('AUTH_DB');
  const migrate=async file=>{
   const sql=(await readFile(new URL('../migrations/auth/'+file,import.meta.url),'utf8')).replace(/^--.*$/gm,'');
   for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
  };
  for(const f of ['0001_auth.sql','0013_orna_billing.sql','0021_orna_cloud_retention.sql','0034_orna_cloud_datasets.sql','0025_orna_admin_grants.sql'])await migrate(f);
  const add=(id,verified=0)=>db.prepare('INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,?,?,?)').bind(id,id,id+'@example.test',verified,new Date().toISOString(),new Date().toISOString()).run();
  const verify=id=>db.prepare('UPDATE user SET emailVerified=1 WHERE id=?').bind(id).run();
  const trial=id=>db.prepare('SELECT * FROM orna_trials WHERE user_id=?').bind(id).first();
  const legacyRegistration=id=>db.prepare('SELECT * FROM orna_trial_registrations WHERE user_id=?').bind(id).first();
  const sub=(id,now,status='active')=>db.prepare("INSERT INTO orna_subscriptions(user_id,plan,status,period_start_at,period_end_at,updated_at) VALUES (?,'plus',?,?,?,?)").bind(id,status,now-100000,now+(status==='active'?100000:-1000),now).run();
  const grant=(id,now)=>db.prepare("INSERT INTO orna_admin_grants(user_id,plan,started_at,ends_at,updated_by) VALUES (?,'pro',?,?, 'admin')").bind(id,now-1000,now+100000).run();
  await add('legacy-free',1);
  await add('legacy-old-unverified');
  for(const f of ['0031_orna_automatic_trial.sql','0035_orna_retention_deadline.sql','0036_orna_trial_retention_deadline.sql','0037_orna_disable_retention_scheduling.sql','0038_account_waitlist.sql','0039_orna_memberships.sql'])await migrate(f);
  assert.equal(await ornaMembershipCutover(db),null);
  await add('legacy-paid',1);
  await sub('legacy-paid',Date.now());
  await add('legacy-grant',1);
  await grant('legacy-grant',Date.now());
  await add('legacy-pending');
  await add('legacy-trial');
  await verify('legacy-trial');
  const original=await trial('legacy-trial');
  assert.ok(original);
  assert.equal(await getOrnaMembership(db,'legacy-free'),null);
  assert.equal(await activateOrnaMembership(db,'legacy-free'),null);
  assert.equal(await trial('legacy-free'),null);
  assert.ok(await legacyRegistration('legacy-pending'));
  // The operational cutover is a separate single statement, not an auto-applied migration.
  const cutover=(await readFile(new URL('../scripts/sql/orna-membership-cutover.sql',import.meta.url),'utf8')).replace(/^--.*$/gm,'').trim();
  // A failed backfill cannot leave the cutover marker committed.
  await db.prepare("CREATE TRIGGER fail_backfill BEFORE INSERT ON orna_memberships WHEN NEW.user_id='legacy-grant' BEGIN SELECT RAISE(ABORT,'test failure'); END").run();
  await assert.rejects(db.prepare(cutover).run());
  assert.equal(await ornaMembershipCutover(db),null);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM orna_memberships').first()).n,0);
  await db.prepare('DROP TRIGGER fail_backfill').run();
  // A concurrent registration is classified entirely on one side of the boundary.
  await Promise.all([db.prepare(cutover).run(),add('boundary-race')]);
  const boundary=await ornaMembershipCutover(db);
  assert.ok(Number.isSafeInteger(boundary));
  const boundaryMember=await getOrnaMembership(db,'boundary-race');
  assert.equal(!!boundaryMember,!!await legacyRegistration('boundary-race'));
  if(boundaryMember)assert.equal(boundaryMember.source,'grandfathered');
  await verify('boundary-race');
  assert.equal(!!await trial('boundary-race'),!!boundaryMember);
  const legacy=['legacy-free','legacy-old-unverified','legacy-paid','legacy-grant','legacy-pending','legacy-trial'];
  for(const id of legacy)assert.deepEqual(await getOrnaMembership(db,id),{user_id:id,activated_at:boundary,source:'grandfathered'});
  assert.equal(await trial('legacy-free'),null);
  assert.equal(await trial('legacy-paid'),null);
  assert.equal(await trial('legacy-grant'),null);
  assert.deepEqual(await trial('legacy-trial'),original);
  assert.equal(await activateOrnaMembership(db,'legacy-pending'),null);
  // A pending legacy verification retains exactly its original trial eligibility.
  await verify('legacy-pending');await verify('legacy-old-unverified');
  assert.ok(await trial('legacy-pending'));
  assert.equal(await trial('legacy-old-unverified'),null);
  assert.equal(await legacyRegistration('legacy-pending'),null);
  await add('new');await add('unverified');await add('direct-verified',1);
  await verify('new');
  for(const id of ['new','unverified','direct-verified']){
   assert.equal(await legacyRegistration(id),null);
   assert.equal(await trial(id),null);
   assert.equal(await getOrnaMembership(db,id),null);
  }
  await db.prepare(cutover).run();
  assert.equal(await ornaMembershipCutover(db),boundary);
  assert.equal(await getOrnaMembership(db,'new'),null);
  assert.equal(await activateOrnaMembership(db,'unverified'),null);
  assert.equal(await activateOrnaMembership(db,'missing'),null);
  assert.equal(await trial('unverified'),null);
  await assert.rejects(db.prepare("INSERT INTO orna_memberships(user_id,activated_at,source) VALUES ('unverified',?,'activation')").bind(boundary).run());
  assert.equal(await getOrnaMembership(db,'unverified'),null);
  // Approval has no product membership or entitlement side effect.
  await db.prepare("INSERT INTO account_waitlist(id,email,requested_at,approved_at,approved_by) VALUES ('approval','new@example.test',?,?,'admin')").bind(boundary,boundary).run();
  assert.equal(await getOrnaMembership(db,'new'),null);
  assert.equal(await trial('new'),null);
  const now=boundary+1000;
  const race=await Promise.all([activateOrnaMembership(db,'new',now),activateOrnaMembership(db,'new',now+1)]);
  const membership=await getOrnaMembership(db,'new');
  assert.equal(membership.source,'activation');
  assert.deepEqual(race,[membership,membership]);
  const first=await trial('new');
  assert.equal(first.started_at,membership.activated_at);
  assert.equal(first.ends_at-first.started_at,TRIAL_DURATION_MS);
  assert.equal((await getEntitlements(db,'new',first.started_at)).effective_plan,'pro');
  assert.equal((await getEntitlements(db,'new',first.ends_at)).effective_plan,'free');
  assert.deepEqual(await activateOrnaMembership(db,'new',first.ends_at+1),membership);
  assert.deepEqual(await trial('new'),first);
  await db.prepare("UPDATE user SET emailVerified=0 WHERE id='new'").run();await verify('new');
  assert.deepEqual(await trial('new'),first);
  for(const id of ['old-trial','old-subscription','new-grant','failure'])await add(id,1);
  const used=now-TRIAL_DURATION_MS-1000;
  await db.prepare("INSERT INTO orna_trials(user_id,started_at,ends_at) VALUES ('old-trial',?,?)").bind(used,used+TRIAL_DURATION_MS).run();
  await sub('old-subscription',now,'canceled');await grant('new-grant',now);
  await activateOrnaMembership(db,'old-trial',now);
  await activateOrnaMembership(db,'old-subscription',now);
  await activateOrnaMembership(db,'new-grant',now);
  assert.equal((await trial('old-trial')).started_at,used);
  assert.equal(await trial('old-subscription'),null);
  assert.equal((await trial('new-grant')).started_at,now);
  assert.equal((await db.prepare("SELECT plan FROM orna_admin_grants WHERE user_id='new-grant'").first()).plan,'pro');
  // A trial write failure must roll back membership and the enclosing D1 batch.
  await db.prepare("CREATE TRIGGER fail_trial BEFORE INSERT ON orna_trials WHEN NEW.user_id='failure' BEGIN SELECT RAISE(ABORT,'test failure'); END").run();
  await assert.rejects(db.batch([db.prepare("UPDATE account_waitlist SET approved_by='changed' WHERE id='approval'"),prepareOrnaActivation(db,'failure',now)]));
  assert.equal(await getOrnaMembership(db,'failure'),null);
  assert.equal(await trial('failure'),null);
  assert.equal((await db.prepare("SELECT approved_by FROM account_waitlist WHERE id='approval'").first()).approved_by,'admin');
  await db.prepare('DROP TRIGGER fail_trial').run();
  assert.ok(await activateOrnaMembership(db,'failure',now));
  // Membership's original activation time cannot be overwritten.
  await assert.rejects(db.prepare("UPDATE orna_memberships SET activated_at=activated_at+1 WHERE user_id='new'").run());
  await assert.rejects(db.prepare('DELETE FROM orna_membership_cutover').run());
  assert.deepEqual(await getOrnaMembership(db,'new'),membership);
 }finally{await mf.dispose();}
});
