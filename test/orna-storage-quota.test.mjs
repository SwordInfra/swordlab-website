import {seedDevice} from './device-session-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import worker from '../src/index.mjs';
import {digest} from '../src/shared/auth/extension.mjs';
import {plans} from '../src/products/orna/billing.mjs';
import {getBillingUsage} from '../src/products/orna/live-billing-ui.mjs';

test('PDF-only cloud capacity: exact boundary, concurrent reservations, retry, abort, commit, downgrade',async()=>{
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'quota'},r2Buckets:['ORNA_STORAGE'],compatibilityDate:'2026-10-26'}));
  try{
    const db=await mf.getD1Database('AUTH_DB'),bucket=await mf.getR2Bucket('ORNA_STORAGE'),now=Date.now();
    for(const name of ['0001_auth','0002_extension','0003_orna_progress','0004_orna_settings','0005_orna_library','0006_orna_pdf_storage','0007_orna_online_pdf_preference','0008_orna_pdf_objects','0009_orna_pdf_generation','0010_orna_pdf_storage_usage','0011_orna_pdf_metadata','0012_orna_device_sessions','0013_orna_billing','0014_orna_payment_reconciliation','0019_orna_library_field_times','0021_orna_cloud_retention','0034_orna_cloud_datasets','0035_orna_retention_deadline','0023_orna_paddle_live_management','0025_orna_admin_grants','0028_orna_pdf_upload_reservations','0029_orna_online_leases','0042_orna_cloud_reset','0043_orna_device_reset_consent']){
      const sql=(await readFile(new URL('../migrations/auth/'+name+'.sql',import.meta.url),'utf8')).replace(/^--.*$/gm,'');
      for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
    }
    const env={AUTH_DB:db,ORNA_STORAGE:bucket,ORNA_CRX_EXTENSION_ID:'a'.repeat(32),BETTER_AUTH_SECRET:crypto.randomUUID()+crypto.randomUUID(),ORNA_R2_ACCOUNT_ID:'a'.repeat(32),ORNA_R2_ACCESS_KEY_ID:'b'.repeat(32),ORNA_R2_SECRET_ACCESS_KEY:'c'.repeat(64),ORNA_CLOUD_ENTITLEMENTS_ENABLED:'true'};
    const limit=plans.plus.limits.storage_bytes,pdf='%PDF-1.7\nexample\n%%EOF',size=Buffer.byteLength(pdf),jpeg=Buffer.from([255,216,255,224,0,4,255,217]);
    for(const id of ['a','b']){
      await db.prepare('INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)').bind(id,id,id+'@example.test',now,now).run();
      await db.prepare('INSERT INTO session(id,expiresAt,token,createdAt,updatedAt,userId) VALUES (?,?,?,?,?,?)').bind(id,now+3600000,id,now,now,id).run();
      await seedDevice(db,id.repeat(43),env.ORNA_CRX_EXTENSION_ID,id,now+3600000);
      await db.prepare("INSERT INTO orna_subscriptions(user_id,plan,status,period_start_at,period_end_at,cancel_at_period_end,updated_at) VALUES (?,'plus','active',?,?,0,?)").bind(id,now-1000,now+3600000,now).run();
      await db.prepare("INSERT INTO orna_settings(user_id,sync_mode,updated_at,store_online_pdfs) VALUES (?,'orna_cloud',?,1)").bind(id,now).run();
    }
    const request=(id,path,body,method='POST',type='application/json')=>worker.fetch(new Request('https://swordlab.dev/api/orna/v1/'+path,{method,headers:{authorization:'Bearer '+id.repeat(43),'content-type':type},body:body===undefined?undefined:type==='application/json'?JSON.stringify(body):body}),env,{});
    const ok=async r=>{assert.equal(r.status,200,await r.clone().text());return r.json();};
    const denied=async r=>{assert.equal(r.status,409,await r.clone().text());assert.equal((await r.json()).error,'storage_quota_exceeded');};
    const lib=(id,op,body)=>request(id,'library/'+op,body);
    const add=async(id,n)=>{
      const url='https://example.test/'+n+'.pdf',payload={kind:'record',source:'online_pdf',url,local_id:null,content_hash:null,title:n,category_id:null,reading_status:'reading',created_at:now};
      const key=createHash('sha256').update(JSON.stringify(['orna-library-v1',id,payload.source,url])).digest('base64url');
      assert.equal((await ok(await lib(id,'push',{changes:[{key,payload,base_revision:0,mutation_id:crypto.randomUUID()}]}))).results[0].status,'applied');
      return {key,payload};
    };
    for(const id of ['a','b'])await ok(await lib(id,'consent',{version:1}));
    const base=await add('a','baseline'),a=await add('a','a'),b=await add('a','b'),c=await add('a','c'),d=await add('b','d');
    // Synthetic already-accounted historical PDF avoids allocating 20 GB in CI.
    const object='synthetic-baseline';
    await db.prepare('INSERT INTO orna_pdf_objects(object_key,user_id,record_key,created_at) VALUES (?,?,?,?)').bind(object,'a',base.key,now).run();
    await db.prepare('INSERT INTO orna_pdf_storage(user_id,record_key,object_key,filename) VALUES (?,?,?,?)').bind('a',base.key,object,'baseline.pdf').run();
    await db.prepare('UPDATE orna_pdf_objects SET committed=1,size_bytes=? WHERE object_key=?').bind(limit-size,object).run();
    const control=(rec,op,body={},id='a')=>request(id,'pdf/'+rec.key+'/'+op,body);
    const start=async(rec,id='a')=>(await ok(await control(rec,'upload-start',{},id))).session;
    const sign=(rec,session,n=size,partNumber=1,id='a')=>control(rec,'upload-part',{session,partNumber,size:n},id);
    const meta=rec=>request('a','pdf-metadata/'+rec.key,{page_count:123,cover:jpeg.toString('base64')});
    await ok(await meta(a));
    assert.equal((await getBillingUsage(db,'a')).storage_bytes,limit-size,'covers excluded from customer quota');
    assert.equal((await db.prepare("SELECT orna_storage_bytes AS n FROM user WHERE id='a'").first()).n,limit-size+jpeg.length,'admin aggregate still counts covers');
    const sessions=await Promise.all([a,b].map(rec=>start(rec)));
    const results=await Promise.all([a,b].map((rec,i)=>sign(rec,sessions[i])));
    assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
    const winner=results.findIndex(r=>r.ok),loser=1-winner,records=[a,b];
    await denied(results[loser]);
    await ok(await sign(records[winner],sessions[winner]));
    const changed=await sign(records[winner],sessions[winner],size-1);
    assert.equal(changed.status,409);
    assert.equal((await changed.json()).error,'part_size_changed');
    await denied(await request('a','pdf/'+c.key,pdf,'PUT','application/pdf'));
    await ok(await control(records[winner],'upload-abort',{session:sessions[winner]}));
    const aborted=await sign(records[winner],sessions[winner]);
    assert.equal(aborted.status,409);
    assert.equal((await aborted.json()).error,'upload_expired');
    const signed=await ok(await sign(records[loser],sessions[loser]));
    const url=new URL(signed.url);
    const key=decodeURIComponent(url.pathname.slice('/orna-storage/'.length));
    const multipart=bucket.resumeMultipartUpload(key,url.searchParams.get('uploadId'));
    const part=await multipart.uploadPart(1,pdf);
    await ok(await control(records[loser],'upload-complete',{session:sessions[loser],parts:[part],size}));
    assert.equal((await getBillingUsage(db,'a')).storage_bytes,limit);
    await ok(await lib('a','push',{changes:[{key:records[loser].key,payload:{...records[loser].payload,title:'Renamed at quota'},base_revision:1,mutation_id:crypto.randomUUID()}]}));
    assert.equal((await getBillingUsage(db,'a')).storage_bytes,limit);
    assert.equal(await (await request('a','pdf/'+records[loser].key+'/content',undefined,'GET')).text(),pdf);
    await ok(await meta(c));
    assert.equal((await getBillingUsage(db,'a')).storage_bytes,limit);
    await denied(await request('a','pdf/'+c.key,pdf,'PUT','application/pdf'));
    await ok(await request('b','pdf/'+d.key,pdf,'PUT','application/pdf'));
    await db.prepare("UPDATE orna_subscriptions SET plan='pro' WHERE user_id='a'").run();
    const s=await start(c);const signed2=await ok(await sign(c,s));
    const url2=new URL(signed2.url),obj2=decodeURIComponent(url2.pathname.slice('/orna-storage/'.length));
    const p2=await bucket.resumeMultipartUpload(obj2,url2.searchParams.get('uploadId')).uploadPart(1,pdf);
    await db.prepare("UPDATE orna_subscriptions SET plan='plus' WHERE user_id='a'").run();
    await denied(await control(c,'upload-complete',{session:s,parts:[p2],size}));
    assert.equal((await getBillingUsage(db,'a')).storage_bytes,limit);
    await ok(await lib('a','push',{changes:[{key:records[loser].key,payload:null,base_revision:2,mutation_id:crypto.randomUUID()}]}));
    await ok(await request('a','pdf/'+c.key,pdf,'PUT','application/pdf'));
    assert.equal((await getBillingUsage(db,'a')).storage_bytes,limit);
    // Pro's decimal 100 GB boundary is also exact. Abandoned reservations
    // stop consuming quota at their GC fence; old sessions cannot publish.
    const proLimit=plans.pro.limits.storage_bytes;
    await db.prepare("UPDATE orna_subscriptions SET plan='pro' WHERE user_id='a'").run();
    await db.prepare('UPDATE orna_pdf_storage SET size_bytes=? WHERE object_key=?').bind(proLimit-2*size,object).run();
    const e=await add('a','e'),f=await add('a','f'),se=await start(e),sf=await start(f);
    const signE=await ok(await sign(e,se));
    await denied(await sign(f,sf));
    const eKey=decodeURIComponent(new URL(signE.url).pathname.slice('/orna-storage/'.length));
    await db.prepare('UPDATE orna_pdf_objects SET created_at=? WHERE object_key=?').bind(Date.now()-3600001,eKey).run();
    await ok(await sign(f,sf));
    const expired=await sign(e,se);
    assert.equal(expired.status,409);
    assert.equal((await expired.json()).error,'upload_expired');
    // The pre-existing unknown-size pointer must not allow unaccounted growth.
    await ok(await control(f,'upload-abort',{session:sf}));
    await db.prepare('UPDATE orna_pdf_storage SET size_bytes=NULL WHERE object_key=?').bind(object).run();
    await denied(await request('a','pdf/'+e.key,pdf,'PUT','application/pdf'));
    // Both flags off preserve legacy behavior, including in-flight uploads.
    env.ORNA_CLOUD_ENTITLEMENTS_ENABLED='false';
    await ok(await request('a','pdf/'+e.key,pdf,'PUT','application/pdf'));
  }finally{await mf.dispose();}
});
