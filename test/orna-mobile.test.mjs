import {seedDevice} from './device-session-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import worker from '../src/index.mjs';
import {hashPassword} from 'better-auth/crypto';
import {randomToken} from '../src/shared/auth/extension.mjs';

async function migrate(db,name){
  const sql=(await readFile(new URL('../migrations/auth/'+name+'.sql',import.meta.url),'utf8')).replace(/^--.*$/gm,'');
  for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
}

test('mobile Reader uses real verified login, restricted leases and the shared PDF catalog and progress',async t=>{
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'test'},r2Buckets:['ORNA_STORAGE'],compatibilityDate:'2026-10-26'}));
  try{
    const db=await mf.getD1Database('AUTH_DB'),bucket=await mf.getR2Bucket('ORNA_STORAGE');
    for(const name of ['0001_auth','0002_extension','0003_orna_progress','0004_orna_settings','0005_orna_library','0006_orna_pdf_storage','0007_orna_online_pdf_preference','0043_orna_reader_preference','0008_orna_pdf_objects','0009_orna_pdf_generation','0010_orna_pdf_storage_usage','0045_orna_pdf_provider_settings','0011_orna_pdf_metadata','0012_orna_device_sessions','0013_orna_billing','0014_orna_payment_reconciliation','0017_orna_progress_operation_time','0019_orna_library_field_times','0021_orna_cloud_retention','0034_orna_cloud_datasets','0035_orna_retention_deadline','0023_orna_paddle_live_management','0025_orna_admin_grants','0028_orna_pdf_upload_reservations','0029_orna_online_leases','0042_orna_cloud_reset','0052_orna_account_reading_reset','0031_orna_automatic_trial','0039_orna_memberships','0041_orna_cloud_export','0050_orna_reading_activity','0054_orna_pdf_annotations'])await migrate(db,name);
    const env={AUTH_DB:db,ORNA_CRX_EXTENSION_ID:'a'.repeat(32),ORNA_STORAGE:bucket,BETTER_AUTH_SECRET:crypto.randomUUID()+crypto.randomUUID()};
    const now=Date.now(),iso=new Date(now).toISOString(),password=crypto.randomUUID(),email='reader@example.com';
    const run=(sql,...args)=>db.prepare(sql).bind(...args).run();
    await run('INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)','a','Reader',email,iso,iso);
    await run("INSERT INTO account(id,accountId,providerId,userId,password,createdAt,updatedAt) VALUES ('a','a','credential','a',?,?,?)",await hashPassword(password),iso,iso);
    const request=(path,token,body,headers={},method=body?'POST':'GET')=>worker.fetch(new Request('https://swordlab.dev/api/orna/v1/'+path,{
      method,headers:{'content-type':'application/json','cf-connecting-ip':'192.0.2.11',...(token?{authorization:'Bearer '+token}:{}),...headers},
      body:body?JSON.stringify(body):undefined}),env,{waitUntil(){}});
    const login=()=>request('mobile/session',null,{email,password,platform:'ipados'});
    const accepted=async res=>{assert.equal(res.status,200,await res.clone().text());return res.json();};
    const reason=async(res,error)=>assert.equal((await res.json()).error,error);
    await reason(await request('mobile/session',null,{email,password:'wrong credentials',platform:'ios'}),'invalid_credentials');
    await reason(await request('mobile/session',null,{email,password,platform:'ios'},{origin:'https://evil.test'}),'invalid_origin');
    await run('UPDATE user SET emailVerified=0');
    await reason(await login(),'email_not_verified');
    await run('UPDATE user SET emailVerified=1');
    await reason(await login(),'cloud_sync_not_entitled');
    await run("INSERT INTO orna_subscriptions(user_id,plan,status,period_start_at,period_end_at,cancel_at_period_end,updated_at) VALUES ('a','plus','active',?,?,0,?)",now-1000,now+3600000,now);
    await reason(await login(),'sync_mode_inactive');
    await run("INSERT INTO orna_settings(user_id,sync_mode,updated_at,sync_local_pdfs,store_online_pdfs) VALUES ('a','orna_cloud',?,1,1)",now);
    await reason(await login(),'library_consent_required');
    const desktop=randomToken();
    await seedDevice(db,desktop,env.ORNA_CRX_EXTENSION_ID,'a',now+3600000);
    await accepted(await request('library/consent',desktop,{version:1}));
    const signed=await login();
    assert.equal(signed.headers.get('set-cookie'),null);
    const user=await accepted(signed);
    assert.equal(user.plan,'plus');
    const access=user.access_token;
    assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM session').first()).n,0);
    for(const op of ['library/push','progress/push','settings','pdf/anything/upload-start','translation/config','account/me']){
      assert.equal((await request(op,access,{})).status,401,op);
    }
    const other=await seedDevice(db,randomToken(),env.ORNA_CRX_EXTENSION_ID,'a',now+3600000);
    await reason(await login(),'device_limit_reached');
    await run('DELETE FROM orna_device_session WHERE id=?',other);
    assert.equal((await request('mobile/library',desktop)).status,401);
    assert.equal((await request('mobile/library/push',access,{changes:[]})).status,404);
    const hash=parts=>createHash('sha256').update(JSON.stringify(parts)).digest('base64url');
    const local=crypto.randomUUID();
    const changes=['local_pdf','online_pdf','web'].map(source=>{
      const url=source==='local_pdf'?'file:///private/book.pdf':'https://example.org/book.pdf';
      const key=hash(['orna-library-v1','a',source,source==='local_pdf'?local:url]);
      return {key,mutation_id:crypto.randomUUID(),base_revision:0,payload:{kind:'record',title:source,url,source,
        local_id:source==='local_pdf'?local:null,content_hash:null,category_id:null,reading_status:'reading',created_at:100}};
    });
    changes[0].last_read_at=200;
    await accepted(await request('library/push',desktop,{changes}));
    const shelf=await accepted(await request('mobile/library?after=0',access));
    assert.equal(shelf.records.length,2);
    assert.doesNotMatch(JSON.stringify(shelf),/field_times|last_read_at|submitted_read_at/);
    assert.equal(shelf.records[0].operation_at,null);
    assert.equal(JSON.stringify(shelf).includes('file:///'),false);
    assert.equal(shelf.records[0].revision,0);
    const beat=()=>acceptedRequest('mobile/heartbeat');
    const acceptedRequest=async path=>accepted(await request(path,access));
    const diff=base=>acceptedRequest('mobile/library?after='+base.catalog_cursor+'&since='+base.shelf_version);
    assert.ok(shelf.shelf_version>0);
    assert.ok(shelf.catalog_cursor>shelf.next_cursor); // trailing web record
    assert.equal((await beat()).shelf_version,shelf.shelf_version);
    const unchanged=await diff(shelf);
    assert.equal(unchanged.delta,true);
    assert.deepEqual(unchanged.records,[]);
    assert.deepEqual(unchanged.progress_hints,[]);
    assert.equal((await request('mobile/library?since=-1&after=1',access)).status,400);
    assert.equal((await request('mobile/library?since=1&key='+changes[1].key,access)).status,400);
    assert.equal((await diff({...shelf,shelf_version:999})).records.length,2);
    const headers={'X-Orna-Reset-Version':'0','X-Orna-Record-Created-At':'100'};
    const pdf='mobile/pdf/'+changes[0].key+'/content';
    await reason(await request(pdf,access,null,headers),'pdf_storage_not_entitled');
    const key=changes[1].key;
    const lookup=async key=>accepted(await request('mobile/library?key='+key,access));
    assert.deepEqual((await lookup(key)).records.map(r=>r.key),[key]);
    assert.deepEqual((await lookup(changes[2].key)).records,[]);
    const v2={'X-Orna-Mobile-Version':'2'};
    const get=async path=>accepted(await request('mobile/'+path,access,null,v2));
    const delta=base=>get('library?after='+base.catalog_cursor+'&since='+base.shelf_version+'&scope='+base.shelf_scope);
    const previous=await get('heartbeat');
    await t.test('versioned requests against pre-migration D1 use the export fence',async()=>{
      assert.equal(previous.shelf_scope,'export');
      assert.equal(previous.shelf_version,shelf.shelf_version);
      assert.equal((await delta(previous)).delta,true);
      const wrong=await delta({...previous,shelf_scope:'library'});
      assert.equal(wrong.delta,false);
      assert.equal(wrong.records.length,2);
    });
    const activity=async()=>{
      const date='2026-12-25';
      await accepted(await request('reading-activity/sync',desktop,{date,mutation_id:crypto.randomUUID(),
        reset_version:0,deltas:[{date,seconds:12}]}));
    };
    await migrate(db,'0055_orna_mobile_shelf');
    const checkpoint=await get('library?after=0');
    await t.test('a scope change restarts at zero even for equal version numbers',async()=>{
      assert.equal(checkpoint.shelf_scope,'library');
      assert.equal(checkpoint.shelf_version,0);
      assert.equal(checkpoint.records.length,2);
      for(const scope of ['&scope=export','']){
        const page=await get('library?after='+checkpoint.catalog_cursor+'&since=0'+scope);
        assert.equal(page.delta,false);
        assert.deepEqual(page.records,checkpoint.records);
      }
      assert.equal((await diff(shelf)).delta,true);
    });
    await t.test('a time-only sync advances exports but preserves the mobile checkpoint',async()=>{
      const legacy=await beat();
      await activity();
      assert.equal((await beat()).shelf_version,legacy.shelf_version+1);
      const current=await get('heartbeat');
      assert.equal(current.shelf_version,checkpoint.shelf_version);
      assert.equal(current.catalog_cursor,checkpoint.catalog_cursor);
      const same=await delta(checkpoint);
      assert.equal(same.delta,true);
      assert.deepEqual(same.progress_hints,[]);
      assert.deepEqual(same.records,[]);
    });
    const legacyBeforeCover=await beat();
    const jpeg=Buffer.from([255,216,255,224,0,4,255,217]);
    await accepted(await request('pdf-metadata/'+key,desktop,{page_count:100,cover:jpeg.toString('base64')}));
    assert.equal((await lookup(key)).records[0].cover,true);
    const updated=await delta(checkpoint);
    assert.equal(updated.delta,true);
    assert.equal(updated.shelf_version,checkpoint.shelf_version+1);
    assert.deepEqual((await diff(legacyBeforeCover)).records,updated.records);
    assert.deepEqual(updated.records.map(r=>r.key),[key]);
    assert.equal(updated.records[0].cover_version.length,43);
    assert.deepEqual(updated.removed_keys,[]);
    const coverPath='mobile/pdf/'+key+'/cover';
    const coverResponse=await request(coverPath,access,null,headers);
    assert.equal(coverResponse.headers.get('X-Orna-File-Version'),null);
    assert.deepEqual(Buffer.from(await coverResponse.arrayBuffer()),jpeg);
    await reason(await request(coverPath,access,null,{...headers,'X-Orna-Record-Created-At':'101'}),'record_unavailable');
    const push={key,page:42,operation_at:now,base_revision:0,created_at:100,mutation_id:crypto.randomUUID()};
    const send=change=>request('mobile/progress',access,change,headers);
    assert.equal((await accepted(await send(push))).status,'applied');
    assert.equal((await accepted(await send(push))).record.revision,1);
    const flipped=await delta(updated);
    assert.equal(flipped.delta,true);
    assert.deepEqual(flipped.progress_hints,[{key:updated.records[0].progress_key,revision:1}]);
    assert.deepEqual(flipped.records,[]);
    assert.equal(flipped.shelf_version,updated.shelf_version+1);
    const desktopProgress=await accepted(await request('progress/pull',desktop,{keys:[hash(['orna-progress-v1','a',changes[1].payload.url])]}));
    assert.equal(desktopProgress.records[0].page,42);
    assert.equal((await accepted(await send({...push,page:1,mutation_id:crypto.randomUUID()}))).status,'conflict');
    await reason(await send({...push,created_at:99}),'record_unavailable');
    await reason(await send({...push,page:101}),'invalid_request');
    await t.test('only opted-in clients receive a distinct error for a page beyond the cloud count',async()=>{
      const sendV2=page=>request('mobile/progress',access,{...push,page,base_revision:1,operation_at:now+1,mutation_id:crypto.randomUUID()},{...headers,...v2});
      const rejected=await sendV2(101);
      assert.equal(rejected.status,400);
      await reason(rejected,'page_count_mismatch');
      for(const page of [0,101.5,'101'])await reason(await sendV2(page),'invalid_request');
      const current=(await lookup(key)).records[0];
      assert.equal(current.page,42);
      assert.equal(current.page_count,100);
    });
    const newer={...push,page:18,base_revision:1,operation_at:now+1000,mutation_id:crypto.randomUUID()};
    assert.equal((await accepted(await send(newer))).record.page,18);
    assert.equal((await lookup(key)).records[0].page,18);
    await reason(await request('mobile/progress',access,push,{'X-Orna-Reset-Version':'3'}),'reading_reset_required');
    await t.test('desktop progress uses the same fence and a concurrent change forces a full snapshot',async()=>{
      const base=await get('heartbeat'),position=updated.records[0].progress_key;
      const change={key:position,page:43,base_revision:2,operation_at:now+2000,
        device_id:crypto.randomUUID(),mutation_id:crypto.randomUUID()};
      await accepted(await request('progress/push',desktop,{changes:[change]}));
      await activity();
      const page=await delta(base);
      assert.equal(page.shelf_version,base.shelf_version+1);
      assert.deepEqual(page.progress_hints,[{key:position,revision:3}]);
      // Commit another page between the catalog lookup and the hints batch.
      env.AUTH_DB={prepare:sql=>db.prepare(sql),batch:async statements=>{
        if(statements.length===3)await run("UPDATE orna_progress SET page=44,revision=revision+1 WHERE user_id='a' AND record_key=?",position);
        return db.batch(statements);
      }};
      try{
        const raced=await delta(base);
        assert.equal(raced.delta,false);
        assert.equal(raced.records.find(r=>r.key===key).page,44);
        assert.deepEqual(raced.progress_hints,[]);
      }finally{env.AUTH_DB=db;}
    });
    await t.test('repeated turns on one PDF keep a bounded delta even beyond one catalog page',async()=>{
      const base=await get('library?after=0'),legacy=await beat();
      const book=base.records.find(r=>r.key===key);
      let turns=0;
      for(const count of [9,72]){
        await db.batch(Array.from({length:count},()=>db.prepare(
          "UPDATE orna_progress SET page=page%100+1,revision=revision+1 WHERE user_id='a' AND record_key=?"
        ).bind(book.progress_key)));
        turns+=count;
        const page=await delta(base);
        assert.equal(page.delta,true);
        assert.deepEqual(page.records,[]);
        assert.equal(page.shelf_version,base.shelf_version+turns);
        assert.deepEqual(page.progress_hints,[{key:book.progress_key,revision:book.revision+turns}]);
        assert.equal((await diff(legacy)).delta,false);
      }
    });
    const beforeDelete=await get('heartbeat');
    await run("UPDATE orna_library_state SET sequence=sequence+1 WHERE user_id='a'");
    await run("UPDATE orna_library SET payload=NULL,sequence=(SELECT sequence FROM orna_library_state WHERE user_id='a') WHERE record_key=?",key);
    assert.deepEqual((await delta(beforeDelete)).removed_keys,[key]);
    await reason(await send(push),'record_unavailable');
    await run('UPDATE orna_library SET payload=? WHERE record_key=?',JSON.stringify({...changes[1].payload,created_at:500}),key);
    await reason(await send(newer),'record_unavailable');
    await run("UPDATE orna_subscriptions SET plan='pro'");
    const preUpload=await get('heartbeat');
    const archive=await worker.fetch(new Request('https://swordlab.dev/api/orna/v1/pdf/'+changes[0].key,{
      method:'PUT',headers:{authorization:'Bearer '+desktop,'content-type':'application/pdf'},body:'%PDF-1.7 test'}),env,{});
    assert.equal(archive.status,200,await archive.text());
    const content=await request(pdf,access,null,headers);
    assert.equal(content.status,200);
    assert.equal(await content.text(),'%PDF-1.7 test');
    const stored=await delta(preUpload);
    assert.equal(stored.delta,true);
    assert.equal(stored.records.length,1);
    assert.equal(stored.records[0].stored,true);
    assert.equal(stored.records[0].file_version.length,43);
    const versionHeader='X-Orna-File-Version';
    assert.equal(content.headers.get(versionHeader),stored.records[0].file_version);
    const head=()=>request(pdf,access,null,headers,'HEAD');
    const metadata=await head();
    assert.equal(metadata.status,200);
    assert.equal(metadata.headers.get(versionHeader),stored.records[0].file_version);
    assert.equal(metadata.headers.get('content-length'),'13');
    assert.equal(metadata.body,null);
    assert.equal((await request(coverPath,access,null,headers,'HEAD')).status,405);
    const probe=await request(pdf,access,null,{...headers,Range:'bytes=0-0'});
    assert.equal(probe.status,206);
    assert.equal(probe.headers.get(versionHeader),stored.records[0].file_version);
    assert.equal(probe.headers.get('content-range'),'bytes 0-0/13');
    assert.equal(await probe.text(),'%');
    assert.equal((await lookup(changes[0].key)).records[0].revision,0);
    // Replacing a PDF while the bucket read is in flight must not return
    // content from a different generation to a stale catalog view.
    const localPayload=changes[0].payload;
    const setLocalGeneration=created_at=>run('UPDATE orna_library SET payload=? WHERE record_key=?',
      JSON.stringify({...localPayload,created_at}),changes[0].key);
    env.ORNA_STORAGE={head:bucket.head.bind(bucket),get:async(...args)=>{
      await setLocalGeneration(101);
      return bucket.get(...args);
    }};
    const stale=await request(pdf,access,null,headers);
    assert.equal(stale.headers.get(versionHeader),null);
    await reason(stale,'record_unavailable');
    env.ORNA_STORAGE=bucket;
    await setLocalGeneration(100);
    const localPush={...push,key:changes[0].key,mutation_id:crypto.randomUUID()};
    await accepted(await send(localPush));
    const localProgress=await accepted(await request('progress/pull',desktop,{keys:[hash(['orna-progress-v1','a','local:'+local])]}));
    assert.equal(localProgress.records[0].page,42);
    await t.test('desktop additions, renames and removals count once, retries and annotations do not',async()=>{
      const base=await get('heartbeat'),url='https://example.org/another.pdf';
      const extra={...changes[1],key:hash(['orna-library-v1','a','online_pdf',url]),
        payload:{...changes[1].payload,url},mutation_id:crypto.randomUUID()};
      const edit=async change=>accepted(await request('library/push',desktop,{changes:[change]}));
      await edit(extra);
      const added=await delta(base);
      assert.equal(added.shelf_version,base.shelf_version+1);
      assert.deepEqual(added.records.map(r=>r.key),[extra.key]);
      await edit(extra);
      await run("UPDATE orna_library SET annotations=? WHERE user_id='a' AND record_key=?",JSON.stringify({items:[]}),extra.key);
      assert.equal((await get('heartbeat')).shelf_version,added.shelf_version);
      await edit({...extra,base_revision:1,mutation_id:crypto.randomUUID(),payload:{...extra.payload,title:'Renamed'}});
      const renamed=await delta(added);
      assert.equal(renamed.shelf_version,added.shelf_version+1);
      assert.equal(renamed.records[0].title,'Renamed');
      await edit({...extra,base_revision:2,mutation_id:crypto.randomUUID(),payload:null});
      const removed=await delta(renamed);
      assert.equal(removed.shelf_version,renamed.shelf_version+1);
      assert.deepEqual(removed.removed_keys,[extra.key]);
    });
    await t.test('a thousand PDFs keep the same heartbeat after syncing reading time',async()=>{
      const start=await get('heartbeat');
      await run(`WITH RECURSIVE ids(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM ids WHERE i<998)
        INSERT INTO orna_library(user_id,record_key,payload,revision,sequence,mutation_id,updated_at)
        SELECT 'a',printf('%042dA',i),json_set(?,'$.url','https://example.org/'||i||'.pdf'),1,?+i,?,? FROM ids`,
        JSON.stringify(changes[1].payload),start.catalog_cursor,crypto.randomUUID(),now);
      await run("UPDATE orna_library_state SET sequence=sequence+998 WHERE user_id='a'");
      const full=await delta(start);
      assert.equal(full.delta,false);
      assert.equal(full.shelf_version,start.shelf_version+998);
      let page=full,count=page.records.length;
      while(page.has_more){
        page=await get('library?after='+page.next_cursor);
        count+=page.records.length;
      }
      assert.equal(count,1000);
      const baseline=await get('heartbeat');
      await activity();
      assert.deepEqual(await get('heartbeat'),baseline);
    });
    await t.test('nine distinct updates leave the full version gap visible with at most eight hints',async()=>{
      const base=await get('heartbeat');
      const changes=Array.from({length:9},(_,i)=>({
        key:hash(['orna-progress-v1','a','https://example.org/'+(i+1)+'.pdf']),page:2,base_revision:0,
        device_id:crypto.randomUUID(),mutation_id:crypto.randomUUID()
      }));
      await accepted(await request('progress/push',desktop,{changes}));
      const page=await delta(base);
      assert.equal(page.delta,true);
      assert.equal(page.shelf_version,base.shelf_version+9);
      assert.equal(page.catalog_changes,0);
      assert.equal(page.progress_hints.length,8);
    });
    await run("UPDATE orna_subscriptions SET plan='plus'");
    await reason(await request(pdf,access,null,headers),'pdf_storage_not_entitled');
    const deniedHead=await head();
    assert.equal(deniedHead.status,403);
    assert.equal(deniedHead.headers.get(versionHeader),null);
    await reason(await send(localPush),'pdf_storage_not_entitled');
    assert.equal((await lookup(changes[0].key)).records[0].page,42);
    await run("INSERT INTO orna_membership_cutover (id,cutover_at) VALUES (1,?)",now);
    await run("DELETE FROM orna_memberships WHERE user_id='a'");
    await reason(await request('mobile/library',access),'orna_activation_required');
    await run("INSERT INTO orna_memberships(user_id,activated_at,source) VALUES ('a',?,'grandfathered')",now);
    await run("UPDATE orna_subscriptions SET status='canceled'");
    await reason(await request('mobile/heartbeat',access),'cloud_sync_not_entitled');
    await run("UPDATE orna_subscriptions SET status='active',plan='pro'");
    const v3={'X-Orna-Mobile-Version':'3','X-Orna-Reset-Version':'0'};
    const share=(body,token=access,h=v3)=>request('mobile/share',token,body,h);
    const upload=(data,extra={},token=access)=>worker.fetch(new Request('https://swordlab.dev/api/orna/v1/mobile/share',{
      method:'PUT',headers:{...v3,authorization:'Bearer '+token,'content-type':'application/pdf',
        'X-Orna-Shared-At':String(now),'X-Orna-Title':encodeURIComponent('移动端资料.pdf'),...extra},body:data
    }),env,{waitUntil(){}});
    const v3get=async path=>accepted(await request('mobile/'+path,access,null,v3));
    const shareBody={url:'https://Example.com/blog/?article=1#section',title:'Article',shared_at:now};
    const fileData='%PDF-1.7 original mobile file';
    await t.test('v3 mobile shares are create-only and preserve PDF progress and web fragments',async()=>{
      const base=await v3get('heartbeat');
      assert.equal(base.shelf_scope,'library-web');
      await reason(await share(shareBody,desktop),'sign_in_required');
      assert.equal((await share(shareBody,access,v2)).status,404);
      await reason(await share(shareBody,access,{'X-Orna-Mobile-Version':'3'}),'reading_reset_required');
      await reason(await share(shareBody,access,{...v3,'X-Orna-Reset-Version':'5'}),'reading_reset_required');
      for(const url of ['javascript:alert(0)','file:///example.pdf','https://user:secret@example.org/x.pdf',
        'https://swordlab.dev/orna/pdf/abc','https://swordlab.dev/api/orna/v1/pdf/test/content?ticket=secret',
        'https://private.r2.cloudflarestorage.com/orna-storage/a.pdf?X-Amz-Signature=secret']){
        await reason(await share({...shareBody,url}),'invalid_request');
      }
      await reason(await share({...shareBody,source:'local_pdf'}),'invalid_request');
      await reason(await share({...shareBody,category_id:crypto.randomUUID()}),'invalid_request');
      await reason(await share({...shareBody,source:'online_pdf',url:'http://example.org/book.pdf'}),'invalid_request');
      await reason(await share({...shareBody,shared_at:null}),'invalid_request');
      const url='https://example.com/blog/?article=1#section';
      const web=await accepted(await share(shareBody));
      assert.deepEqual(web,{key:hash(['orna-library-v1','a','web',url]),source:'web',status:'added'});
      assert.deepEqual(await accepted(await share({...shareBody,title:'Do not overwrite'})),{...web,status:'existing'});
      const changes=await v3get('library?after='+base.catalog_cursor+'&since='+base.shelf_version+'&scope='+base.shelf_scope);
      assert.equal(changes.delta,true);
      assert.equal(changes.catalog_changes,1);
      assert.equal(changes.records[0].title,'Article');
      assert.equal(changes.records[0].url,url);
      assert.equal(changes.records[0].progress_key,null);
      assert.equal((await get('library?key='+web.key)).records.length,0);
      await reason(await request('mobile/progress',access,{...push,key:web.key,created_at:now},v3),'record_unavailable');
      const scopeChange=await v3get('library?after='+base.catalog_cursor+'&since='+base.shelf_version+'&scope=library');
      assert.equal(scopeChange.delta,false);
      // The fixture includes a legacy web entry sharing a URL with a PDF.
      const webPage=scopeChange.records.find(r=>r.source==='web'&&r.url==='https://example.org/book.pdf');
      assert.ok(webPage);
      assert.equal(webPage.page,null);
      assert.equal((await get('library?after='+base.catalog_cursor+'&since='+base.shelf_version+'&scope=library-web')).delta,false);
      const book=await lookup(key);
      const prior=await accepted(await share({...shareBody,url:'https://example.org/book.pdf#page=30'}));
      assert.deepEqual(prior,{key,source:'online_pdf',status:'existing'});
      assert.deepEqual((await lookup(key)).records,book.records);
      const source='online_pdf',href='https://example.org/download?item=24';
      const add=await accepted(await share({source,url:href+'#page=17',shared_at:now}));
      assert.deepEqual(add,{key:hash(['orna-library-v1','a',source,href]),source,status:'added'});
      assert.equal((await lookup(add.key)).records[0].url,href);
      const deletion={key:add.key,base_revision:1,mutation_id:crypto.randomUUID(),payload:null,deleted_at:now+100};
      await accepted(await request('library/push',desktop,{changes:[deletion]}));
      await reason(await share({source,url:href,shared_at:now}),'record_unavailable');
      assert.equal((await lookup(add.key)).records.length,0);
    });
    await t.test('mobile PDF publishing handles malformed files, quota, races and retries',async()=>{
      const count=async()=>db.prepare('SELECT count(*) AS n FROM orna_library WHERE user_id=? AND payload IS NOT NULL').bind('a').first();
      const before=await count();
      await reason(await upload('html goes here'),'invalid_pdf');
      await reason(await upload(fileData,{'content-type':'text/html'}),'invalid_pdf');
      await reason(await upload(fileData,{'X-Orna-Title':'%FF'}),'invalid_request');
      await run("UPDATE orna_settings SET sync_local_pdfs=0");
      await reason(await upload(fileData),'pdf_storage_inactive');
      await run("UPDATE orna_settings SET sync_local_pdfs=1,pdf_storage_provider='google_drive'");
      await reason(await upload(fileData),'pdf_provider_unavailable');
      await run("UPDATE orna_settings SET pdf_storage_provider='orna_cloud'");
      await run("UPDATE orna_subscriptions SET plan='plus'");
      await reason(await upload(fileData),'pdf_storage_not_entitled');
      await reason(await share({...shareBody,url:'https://example.org/over-limit'}),'record_quota_exceeded');
      assert.equal((await accepted(await share(shareBody))).status,'existing');
      await run("UPDATE orna_subscriptions SET plan='pro'");
      await run('UPDATE orna_pdf_storage SET size_bytes=? WHERE record_key=?',Number.MAX_SAFE_INTEGER-100,changes[0].key);
      await reason(await upload(fileData),'storage_quota_exceeded');
      await run('UPDATE orna_pdf_storage SET size_bytes=13 WHERE record_key=?',changes[0].key);
      env.ORNA_STORAGE={delete:bucket.delete.bind(bucket),put:async(...args)=>{
        await run("UPDATE orna_settings SET sync_local_pdfs=0");
        return bucket.put(...args);
      }};
      try{
        await reason(await upload(fileData),'record_unavailable');
      }finally{
        env.ORNA_STORAGE=bucket;
        await run("UPDATE orna_settings SET sync_local_pdfs=1");
      }
      assert.deepEqual(await count(),before);
      const result=await accepted(await upload(fileData));
      assert.equal(result.status,'added');
      assert.equal(result.source,'local_pdf');
      const first=await lookup(result.key);
      const book=first.records[0];
      assert.equal(book.stored,true);
      assert.equal(book.title,'移动端资料.pdf');
      assert.equal(book.url,null);
      assert.equal(book.page,null);
      assert.equal(await (await request('mobile/pdf/'+result.key+'/content',access,null,
        {...v3,'X-Orna-Record-Created-At':String(book.created_at)})).text(),fileData);
      const saved=await db.prepare('SELECT payload,revision FROM orna_library WHERE record_key=?').bind(result.key).first();
      const payload=JSON.parse(saved.payload);
      assert.equal(payload.content_hash,createHash('sha256').update(fileData).digest('base64url'));
      assert.equal(payload.reading_status,'unread');
      assert.equal(hash(['orna-library-v1','a','local_pdf',payload.local_id]),result.key);
      assert.equal(hash(['orna-progress-v1','a','local:'+payload.local_id]),book.progress_key);
      assert.deepEqual(await accepted(await upload(fileData,{'X-Orna-Title':'Renamed'})),{...result,status:'existing'});
      assert.deepEqual((await lookup(result.key)).records,first.records);
      assert.equal((await count()).n,before.n+1);
      // A second device wins the race while the first is still writing R2.
      // The losing upload must leave neither another pointer nor a reservation.
      const content='%PDF-1.7 two concurrent mobile uploads';
      let winner;
      env.ORNA_STORAGE={delete:bucket.delete.bind(bucket),put:async(...args)=>{
        env.ORNA_STORAGE=bucket;
        winner=await accepted(await upload(content));
        return bucket.put(...args);
      }};
      try{
        const other=await accepted(await upload(content));
        assert.equal(winner.status,'added');
        assert.deepEqual(other,{...winner,status:'existing'});
      }finally{env.ORNA_STORAGE=bucket;}
      const rows=await db.prepare('SELECT committed,size_bytes FROM orna_pdf_objects WHERE record_key=?').bind(winner.key).all();
      assert.deepEqual(rows.results,[{committed:1,size_bytes:content.length}]);
      assert.equal((await count()).n,before.n+2);
    });
    const refresh={refresh_token:user.refresh_token,next_refresh_token:randomToken(),next_access_token:randomToken()};
    const rotated=await accepted(await request('mobile/refresh',null,refresh));
    assert.deepEqual(await accepted(await request('mobile/refresh',null,refresh)),rotated);
    await reason(await request('mobile/refresh',null,{...refresh,next_refresh_token:randomToken()}),'sign_in_required');
    await reason(await request('mobile/refresh',null,{...refresh,refresh_token:desktop}),'sign_in_required');
    assert.equal((await request('mobile/heartbeat',access)).status,401);
    assert.equal((await accepted(await request('mobile/heartbeat',rotated.access_token))).plan,'pro');
    await accepted(await request('mobile/logout',null,{refresh_token:rotated.refresh_token}));
    assert.equal((await request('mobile/heartbeat',rotated.access_token)).status,401);
    const removed=await accepted(await login());
    await run('DELETE FROM orna_device_session WHERE id=?',removed.device_id);
    await reason(await request('mobile/heartbeat',removed.access_token),'sign_in_required');
    await reason(await request('mobile/refresh',null,{...refresh,refresh_token:removed.refresh_token}),'sign_in_required');
  }finally{await mf.dispose();}
});
