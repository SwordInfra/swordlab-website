import {seedDevice} from './device-session-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {translationConfigRequest} from '../src/products/orna/translation-config.mjs';
import worker from '../src/index.mjs';
import {hashPassword} from 'better-auth/crypto';
import {randomToken} from '../src/shared/auth/extension.mjs';

async function migrate(db,name){
  const sql=(await readFile(new URL('../migrations/auth/'+name+'.sql',import.meta.url),'utf8')).replace(/^--.*$/gm,'');
  for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
}

test('device grants share the catalog, files and progress with scoped permissions',async t=>{
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'test'},r2Buckets:['ORNA_STORAGE'],compatibilityDate:'2026-10-26'}));
  try{
    const db=await mf.getD1Database('AUTH_DB'),bucket=await mf.getR2Bucket('ORNA_STORAGE');
    for(const name of ['0001_auth','0002_extension','0003_orna_progress','0004_orna_settings','0005_orna_library','0006_orna_pdf_storage','0007_orna_online_pdf_preference','0043_orna_reader_preference','0008_orna_pdf_objects','0009_orna_pdf_generation','0010_orna_pdf_storage_usage','0045_orna_pdf_provider_settings','0011_orna_pdf_metadata','0012_orna_device_sessions','0013_orna_billing','0014_orna_payment_reconciliation','0017_orna_progress_operation_time','0019_orna_library_field_times','0021_orna_cloud_retention','0034_orna_cloud_datasets','0035_orna_retention_deadline','0023_orna_paddle_live_management','0025_orna_admin_grants','0028_orna_pdf_upload_reservations','0029_orna_online_leases','0042_orna_cloud_reset','0052_orna_account_reading_reset','0031_orna_automatic_trial','0039_orna_memberships','0041_orna_cloud_export','0050_orna_reading_activity','0051_orna_translation_config','0054_orna_pdf_annotations'])await migrate(db,name);
    const env={AUTH_DB:db,ORNA_CRX_EXTENSION_ID:'a'.repeat(32),ORNA_STORAGE:bucket,BETTER_AUTH_SECRET:crypto.randomUUID()+crypto.randomUUID()};
    const now=Date.now(),iso=new Date(now).toISOString(),password=crypto.randomUUID(),email='reader@example.com';
    const run=(sql,...args)=>db.prepare(sql).bind(...args).run();
    await run('INSERT INTO user (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,?,?)','a','Reader',email,iso,iso);
    await run("INSERT INTO account(id,accountId,providerId,userId,password,createdAt,updatedAt) VALUES ('a','a','credential','a',?,?,?)",await hashPassword(password),iso,iso);
    const request=(path,token,body,headers={},method=body?'POST':'GET')=>worker.fetch(new Request('https://swordlab.dev/api/orna/v1/'+path,{
      method,headers:{'content-type':'application/json','cf-connecting-ip':'192.0.2.11',...(token?{authorization:'Bearer '+token}:{}),...headers},
      body:body?JSON.stringify(body):undefined}),env,{waitUntil(){}});
    const client_id='orna-ios-v1';
    const grant={client_id,grant_type:'password',email,password,platform:'ipados'};
    const login=()=>request('account/token',null,grant);
    const list=(params={},token=access)=>request('library/list',token,{view:'shelf',...params});
    const heartbeat=(token=access)=>request('account/heartbeat',token,{view:'shelf'});
    const accepted=async res=>{assert.equal(res.status,200,await res.clone().text());return res.json();};
    const reason=async(res,error)=>assert.equal((await res.json()).error,error);
    await reason(await request('account/token',null,{...grant,password:'wrong credentials',platform:'ios'}),'invalid_credentials');
    await reason(await request('account/token',null,{...grant,platform:'ios'},{origin:'https://evil.test'}),'invalid_origin');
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
    await reason(await request('library/push',access,{}),'create_only_required');
    await reason(await request('progress/push',access,{}),'reading_reset_required');
    await reason(await request('library/list',access,{after:0}),'shelf_view_required');
    for(const op of ['settings','pdf/anything/upload-start','translation/config','account/me']){
      assert.equal((await request(op,access,{})).status,401,op);
    }
    const initial=await accepted(await list({after:0,since:0,scope:'library-web'}));
    assert.equal(initial.shelf_version,null);
    assert.equal(initial.delta,false,'no revision proof until the counter is installed');
    await migrate(db,'0055_orna_mobile_shelf');
    const other=await seedDevice(db,randomToken(),env.ORNA_CRX_EXTENSION_ID,'a',now+3600000);
    await reason(await login(),'device_limit_reached');
    await run('DELETE FROM orna_device_session WHERE id=?',other);
    for(const path of ['session','library','share','progress','heartbeat','refresh','logout']){
      assert.equal((await request('mobile/'+path,desktop,{})).status,404);
    }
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
    const shelf=await accepted(await list({after:0}));
    assert.equal(shelf.records.length,3);
    assert.deepEqual(await accepted(await list({after:0},desktop)),shelf);
    assert.doesNotMatch(JSON.stringify(shelf),/field_times|content_hash|submitted_read_at|file:\/\/\//);
    assert.deepEqual(shelf.categories,[]);
    assert.equal(shelf.records[0].local_id,local);
    assert.equal(shelf.records[0].last_read_at,200);
    assert.equal(shelf.records[0].reading_status,'reading');
    assert.equal(shelf.records[0].reading_status_at,null);
    assert.equal(shelf.records[2].last_read_at,null);
    assert.equal(shelf.records[0].operation_at,null);
    assert.equal(shelf.records[0].revision,0);
    const beat=async()=>accepted(await heartbeat());
    const delta=async base=>accepted(await list({after:base.catalog_cursor,since:base.shelf_version,scope:base.shelf_scope}));
    assert.ok(shelf.shelf_version>0);
    assert.equal(shelf.catalog_cursor,shelf.next_cursor);
    assert.equal((await beat()).shelf_version,shelf.shelf_version);
    const unchanged=await delta(shelf);
    assert.equal(unchanged.delta,true);
    assert.deepEqual(unchanged.records,[]);
    assert.deepEqual(unchanged.progress_hints,[]);
    assert.equal((await list({since:-1,after:1})).status,400);
    assert.equal((await list({since:1,key:changes[1].key})).status,400);
    assert.equal((await delta({...shelf,shelf_version:999})).delta,false);
    const headers={'X-Orna-Reset-Version':'0','X-Orna-Record-Created-At':'100'};
    const pdf='pdf/'+changes[0].key+'/content';
    await reason(await request(pdf,access,null,headers),'pdf_storage_not_entitled');
    const key=changes[1].key;
    await t.test('reader grants can read only highlights for an accessible live edition',async()=>{
      const path='annotations/'+key;
      const empty={version:0,items:[],fingerprint:null};
      const body={version:0,fingerprint:'0123456789abcdef',items:[{id:crypto.randomUUID(),color:2,rects:[[1,10,20,30,40]]}]};
      const read=(h=headers,token=access)=>request(path,token,null,h);
      assert.deepEqual(await accepted(await read()),empty);
      const written=await accepted(await request(path,desktop,body,headers,'PUT'));
      assert.deepEqual(written,{...body,version:1});
      assert.deepEqual(await accepted(await read()),written);
      await reason(await read({'X-Orna-Record-Created-At':'100'}),'reading_reset_required');
      await reason(await read({'X-Orna-Reset-Version':'0'}),'invalid_request');
      await reason(await read({...headers,'X-Orna-Record-Created-At':'101'}),'record_unavailable');
      await reason(await read({...headers,'X-Orna-Reset-Version':'9'}),'reading_reset_required');
      await reason(await request('annotations/'+changes[0].key,access,null,headers),'pdf_storage_not_entitled');
      await reason(await request('annotations/'+changes[2].key,access,null,headers),'record_unavailable');
      assert.equal((await request(path,access,{...written,items:[]},headers,'PUT')).status,401);
      assert.deepEqual(await accepted(await read(headers,desktop)),written);
    });
    await t.test('reader grants retrieve only their own translation config over the shared GET',async()=>{
      const path='translation/config',reset={'X-Orna-Reset-Version':'0'};
      const get=(h=reset)=>request(path,access,null,h);
      await reason(await get({}),'reading_reset_required');
      await reason(await get({'X-Orna-Reset-Version':'9'}),'reading_reset_required');
      await reason(await get({...reset,origin:'https://evil.test'}),'invalid_origin');
      await reason(await request(path+'?user=b',access,null,reset),'invalid_request');
      for(const verb of ['POST','DELETE'])assert.equal((await request(path,access,null,reset,verb)).status,401);
      assert.deepEqual(await accepted(await get()),{configured:false});
      env.ORNA_TRANSLATION_KEYRING=JSON.stringify({v1:Buffer.alloc(32,1).toString('base64url')});
      env.ORNA_TRANSLATION_KEY_VERSION='v1';
      const body={api_key:'sk-'+crypto.randomUUID(),model:'deepseek-flash'};
      await accepted(await translationConfigRequest({db,env,userId:'a',method:'POST',body}));
      const response=await get();
      assert.equal(response.headers.get('cache-control'),'no-store');
      assert.deepEqual(await accepted(response),{configured:true,...body});
      assert.deepEqual(await accepted(await request(path,desktop)),{configured:true,...body});
      await accepted(await translationConfigRequest({db,env,userId:'a',method:'DELETE'}));
      delete env.ORNA_TRANSLATION_KEYRING;
      delete env.ORNA_TRANSLATION_KEY_VERSION;
    });
    const lookup=async key=>accepted(await list({key}));
    assert.deepEqual((await lookup(key)).records.map(r=>r.key),[key]);
    assert.equal((await lookup(changes[2].key)).records[0].source,'web');
    const activity=async()=>{
      const date='2026-12-25';
      await accepted(await request('reading-activity/sync',desktop,{date,mutation_id:crypto.randomUUID(),
        reset_version:0,deltas:[{date,seconds:12}]}));
    };
    await t.test('shared catalog observations preserve categories, explicit status and independent page revisions',async()=>{
      const id=crypto.randomUUID(),name='Study',category=hash(['orna-library-v1','a','category',id]);
      const url='https://example.org/study.pdf',key=hash(['orna-library-v1','a','online_pdf',url]);
      const payload={...changes[1].payload,url,category_id:id,reading_status:'unread'};
      const write=async(...changes)=>(await accepted(await request('library/push',desktop,
        {changes:changes.map(c=>({...c,mutation_id:crypto.randomUUID()}))}))).results;
      await write({key:category,base_revision:0,payload:{kind:'category',id,name}},
        {key,base_revision:0,payload,field_times:{title:130,category_id:120}});
      const added=await delta(shelf);
      assert.equal(added.catalog_changes,2);
      assert.deepEqual(added.categories,[{key:category,id,name}]);
      assert.equal(added.records[0].category_id,id);
      assert.deepEqual((await accepted(await list({},desktop))).categories,added.categories);
      await write({key:category,base_revision:1,payload:{kind:'category',id,name:'Renamed'}});
      const renamed=await delta(added);
      assert.deepEqual(renamed.records,[]);
      assert.deepEqual(renamed.categories,[{key:category,id,name:'Renamed'}]);
      const read=(last_read_at,reading_started_at=last_read_at)=>({key,last_read_at,reading_started_at,mutation_id:crypto.randomUUID()});
      const observe=(c,token=access,h=headers)=>request('library/push',token,{changes:[c]},h);
      const apply=async(...args)=>(await accepted(await observe(...args))).results[0];
      const first=read(140,null);
      await reason(await observe(first,desktop,{'X-Orna-Reset-Version':'0'}),'invalid_request');
      await reason(await observe({...changes[1],payload,key}),'create_only_required');
      const missing={key,mutation_id:first.mutation_id,last_read_at:140};
      for(const c of [missing,{...missing,mark_reading:true},{...first,payload},{...first,field_times:{}},
        {...first,mutation_id:'oops'},read(99,null),read(200.5),read(140,99),read(140,141),read(140,120.5),
        read(140,true),read(140,'130')])await reason(await observe(c),'invalid_request');
      await reason(await observe(first,access,{'X-Orna-Record-Created-At':'100'}),'reading_reset_required');
      await reason(await observe(first,desktop,{'X-Orna-Record-Created-At':'100'}),'reading_reset_required');
      await reason(await observe(first,access,{...headers,'X-Orna-Record-Created-At':'101'}),'record_unavailable');
      await reason(await observe({...first,key:changes[2].key}),'record_unavailable');
      await reason(await observe({...first,key:changes[0].key}),'pdf_storage_not_entitled');
      assert.deepEqual(await apply(first),{key,status:'applied',last_read_at:140,reading_status:'unread',reading_status_at:null});
      const observed=await beat();
      assert.equal(observed.shelf_version,renamed.shelf_version+1);
      assert.deepEqual(await apply(first),await apply(first,desktop));
      assert.deepEqual(await beat(),observed);
      assert.deepEqual(await apply(read(170,155),desktop),{key,status:'applied',last_read_at:170,reading_status:'reading',reading_status_at:155});
      const promoted=(await delta(observed)).records[0];
      assert.equal(promoted.last_read_at,170);
      assert.equal(promoted.reading_status,'reading');
      assert.equal(promoted.reading_status_at,155);
      assert.equal(promoted.revision,0);
      assert.equal(promoted.page,null);
      const row=(await accepted(await request('library/list',desktop,{after:observed.catalog_cursor}))).records[0];
      assert.deepEqual(row.field_times,{title:130,category_id:120,reading_status:155});
      assert.deepEqual(row.payload,{...payload,reading_status:'reading'});
      await write({key,base_revision:row.revision,payload,field_times:{reading_status:220}});
      // An offline session qualified before a desktop reset, but continued
      // collecting samples after it. Upload time must not become status time.
      const delayed=read(245,215);
      const reset={key,status:'applied',last_read_at:245,reading_status:'unread',reading_status_at:220};
      assert.deepEqual(await apply(delayed),reset);
      const afterReset=await beat();
      assert.deepEqual(await apply(delayed),reset);
      assert.deepEqual(await apply(read(245,220)),reset);
      assert.deepEqual(await apply(read(195)),reset);
      assert.deepEqual(await beat(),afterReset);
      // A newer qualifying event may arrive before the previous sample
      // in event time. Keep the winning clock independently for each field.
      assert.deepEqual(await apply(read(240,225)),{key,status:'applied',last_read_at:245,reading_status:'reading',reading_status_at:225});
      await write({key,base_revision:row.revision+3,payload:{...payload,reading_status:'finished'},field_times:{reading_status:250}});
      assert.deepEqual(await apply(read(270)),{key,status:'applied',last_read_at:270,reading_status:'finished',reading_status_at:250});
      const beforeDelete=await beat();
      await write({key:category,base_revision:2,payload:null},{key,base_revision:row.revision+5,payload:null});
      const removed=await delta(beforeDelete);
      assert.deepEqual(removed.removed_keys,[category,key]);
      assert.deepEqual(removed.categories,[]);
      await reason(await observe(first),'record_unavailable');
    });
    const checkpoint=await accepted(await list({after:0}));
    await t.test('a different counter scope always requires a complete snapshot',async()=>{
      assert.equal(checkpoint.shelf_scope,'library-web');
      for(const scope of ['unknown',undefined]){
        const page=await delta({...checkpoint,shelf_scope:scope});
        assert.equal(page.delta,false);
        assert.deepEqual(page.records,checkpoint.records);
      }
    });
    await t.test('reading-time sync leaves the shelf checkpoint unchanged',async()=>{
      await activity();
      const date='2026-12-25',mutation_id=crypto.randomUUID();
      const body={date,mutation_id,reset_version:0,deltas:[{date,seconds:8}]};
      const sync=(token,body,h={'X-Orna-Reset-Version':'0'})=>request('reading-activity/sync',token,body,h);
      await reason(await sync(access,body,{}),'reading_reset_required');
      await reason(await sync(access,body,{'X-Orna-Reset-Version':'5'}),'reading_reset_required');
      await reason(await sync(access,{...body,reset_version:1}),'activity_reset');
      const response=await accepted(await sync(access,body));
      assert.equal(response.ack,mutation_id);
      assert.equal(response.summaries.find(row=>row.period===date).read_seconds,20);
      assert.deepEqual(await accepted(await sync(desktop,body)),response);
      assert.deepEqual(await accepted(await sync(access,{date})),await accepted(await sync(desktop,{date})));
      const current=await beat();
      assert.equal(current.shelf_version,checkpoint.shelf_version);
      assert.equal(current.catalog_cursor,checkpoint.catalog_cursor);
      const same=await delta(checkpoint);
      assert.equal(same.delta,true);
      assert.deepEqual(same.progress_hints,[]);
      assert.deepEqual(same.records,[]);
    });
    const jpeg=Buffer.from([255,216,255,224,0,4,255,217]);
    await accepted(await request('pdf-metadata/'+key,desktop,{page_count:100,cover:jpeg.toString('base64')}));
    assert.equal((await lookup(key)).records[0].cover,true);
    const updated=await delta(checkpoint);
    assert.equal(updated.delta,true);
    assert.equal(updated.shelf_version,checkpoint.shelf_version+1);
    assert.deepEqual(updated.records.map(r=>r.key),[key]);
    assert.equal(updated.records[0].cover_version.length,43);
    assert.deepEqual(updated.removed_keys,[]);
    const coverPath='pdf-metadata/'+key+'/cover';
    const coverResponse=await request(coverPath,access,null,headers);
    assert.equal(coverResponse.headers.get('X-Orna-File-Version'),null);
    assert.deepEqual(Buffer.from(await coverResponse.arrayBuffer()),jpeg);
    await reason(await request(coverPath,access,null,{...headers,'X-Orna-Record-Created-At':'101'}),'record_unavailable');
    const push={key,page:42,operation_at:now,base_revision:0,created_at:100,mutation_id:crypto.randomUUID()};
    const send=({key:record_key,...fields},h=headers)=>{
      const key=record_key===changes[0].key?hash(['orna-progress-v1','a','local:'+local]):updated.records[0].progress_key;
      return request('progress/push',access,{changes:[{record_key,key,device_id:user.device_id,...fields}]},h);
    };
    const resultOf=async response=>(await accepted(response)).results[0];
    await reason(await send({...push,device_id:crypto.randomUUID()}),'invalid_request');
    assert.equal((await resultOf(await send(push))).status,'applied');
    assert.equal((await resultOf(await send(push))).record.revision,1);
    const flipped=await delta(updated);
    assert.equal(flipped.delta,true);
    assert.deepEqual(flipped.progress_hints,[{key:updated.records[0].progress_key,revision:1}]);
    assert.deepEqual(flipped.records,[]);
    assert.equal(flipped.shelf_version,updated.shelf_version+1);
    const desktopProgress=await accepted(await request('progress/pull',desktop,{keys:[hash(['orna-progress-v1','a',changes[1].payload.url])]}));
    assert.equal(desktopProgress.records[0].page,42);
    assert.equal((await resultOf(await send({...push,page:1,mutation_id:crypto.randomUUID()}))).status,'conflict');
    await reason(await send({...push,created_at:99}),'record_unavailable');
    await t.test('reports an out-of-range page without changing progress',async()=>{
      const observation=page=>send({...push,page,base_revision:1,operation_at:now+1,mutation_id:crypto.randomUUID()});
      const rejected=await observation(101);
      assert.equal(rejected.status,400);
      await reason(rejected,'page_count_mismatch');
      for(const page of [0,101.5,'101'])await reason(await observation(page),'invalid_request');
      const current=(await lookup(key)).records[0];
      assert.equal(current.page,42);
      assert.equal(current.page_count,100);
    });
    const newer={...push,page:18,base_revision:1,operation_at:now+1000,mutation_id:crypto.randomUUID()};
    assert.equal((await resultOf(await send(newer))).record.page,18);
    assert.equal((await lookup(key)).records[0].page,18);
    await reason(await send(push,{'X-Orna-Reset-Version':'3'}),'reading_reset_required');
    await t.test('desktop progress uses the same fence and a concurrent change forces a full snapshot',async()=>{
      const base=await beat(),position=updated.records[0].progress_key;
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
      const base=await accepted(await list({after:0}));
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
      }
    });
    const beforeDelete=await beat();
    await run("UPDATE orna_library_state SET sequence=sequence+1 WHERE user_id='a'");
    await run("UPDATE orna_library SET payload=NULL,sequence=(SELECT sequence FROM orna_library_state WHERE user_id='a') WHERE record_key=?",key);
    assert.deepEqual((await delta(beforeDelete)).removed_keys,[key]);
    await reason(await send(push),'record_unavailable');
    await run('UPDATE orna_library SET payload=? WHERE record_key=?',JSON.stringify({...changes[1].payload,created_at:500}),key);
    await reason(await send(newer),'record_unavailable');
    await run("UPDATE orna_subscriptions SET plan='pro'");
    const preUpload=await beat();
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
    await resultOf(await send(localPush));
    const localProgress=await accepted(await request('progress/pull',desktop,{keys:[hash(['orna-progress-v1','a','local:'+local])]}));
    assert.equal(localProgress.records[0].page,42);
    await t.test('desktop additions, renames and removals count once, retries and annotations do not',async()=>{
      const base=await beat(),url='https://example.org/another.pdf';
      const extra={...changes[1],key:hash(['orna-library-v1','a','online_pdf',url]),
        payload:{...changes[1].payload,url},mutation_id:crypto.randomUUID()};
      const edit=async change=>accepted(await request('library/push',desktop,{changes:[change]}));
      await edit(extra);
      const added=await delta(base);
      assert.equal(added.shelf_version,base.shelf_version+1);
      assert.deepEqual(added.records.map(r=>r.key),[extra.key]);
      await edit(extra);
      await run("UPDATE orna_library SET annotations=? WHERE user_id='a' AND record_key=?",JSON.stringify({items:[]}),extra.key);
      assert.equal((await beat()).shelf_version,added.shelf_version);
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
      const start=await beat();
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
        page=await accepted(await list({after:page.next_cursor}));
        count+=page.records.length;
      }
      assert.equal(count,1001); // 1,000 PDFs and the web record
      const baseline=await beat();
      await activity();
      assert.deepEqual(await beat(),baseline);
    });
    await t.test('nine distinct updates leave the full version gap visible with at most eight hints',async()=>{
      const base=await beat();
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
    await reason(await list(),'orna_activation_required');
    await run("INSERT INTO orna_memberships(user_id,activated_at,source) VALUES ('a',?,'grandfathered')",now);
    await run("UPDATE orna_subscriptions SET status='canceled'");
    await run('UPDATE orna_device_session SET lease_expires_at=1 WHERE id=?',user.device_id);
    await reason(await heartbeat(),'cloud_sync_not_entitled');
    await reason(await request('translation/config',access,null,headers),'cloud_sync_not_entitled');
    await reason(await request('annotations/'+key,access,null,headers),'cloud_sync_not_entitled');
    const lease=await db.prepare('SELECT lease_expires_at AS expiry FROM orna_device_session WHERE id=?').bind(user.device_id).first();
    assert.equal(lease.expiry,1,'an ineligible reader must not renew a device slot');
    await run("UPDATE orna_subscriptions SET status='active',plan='pro'");
    const reset={'X-Orna-Reset-Version':'0'};
    const addOnly={'X-Orna-Create-Only':'1'};
    const linkChange=fields=>({base_revision:0,mutation_id:crypto.randomUUID(),payload:{
      kind:'record',source:'web',local_id:null,content_hash:null,category_id:null,reading_status:'unread',...fields
    }});
    const share=(fields,token=access,h=reset)=>request('library/push',token,{changes:[linkChange(fields)]},{...addOnly,...h});
    const receipt=async res=>{
      const {results}=await accepted(res);
      assert.equal(results.length,1);
      assert.deepEqual(Object.keys(results[0]).sort(),['key','status']);
      return results[0];
    };
    const localKey=data=>{
      const bytes=createHash('sha256').update(data).digest().subarray(0,16);
      bytes[6]=(bytes[6]&15)|64;
      bytes[8]=(bytes[8]&63)|128;
      const id=bytes.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/,'$1-$2-$3-$4-$5');
      return hash(['orna-library-v1','a','local_pdf',id]);
    };
    const upload=(data,extra={},token=access,key=localKey(data))=>worker.fetch(new Request('https://swordlab.dev/api/orna/v1/pdf/'+key,{
      method:'PUT',headers:{...(token===access?reset:{}),...addOnly,authorization:'Bearer '+token,'content-type':'application/pdf',
        'X-Orna-Record-Created-At':String(now),'X-Orna-Title':encodeURIComponent('移动端资料.pdf'),...extra},body:data
    }),env,{waitUntil(){}});
    const shareBody={url:'https://Example.com/blog/?article=1#section',title:'Article',created_at:now};
    const fileData='%PDF-1.7 original mobile file';
    await t.test('shelf additions are create-only and preserve PDF progress and web fragments',async()=>{
      const base=await beat();
      assert.equal(base.shelf_scope,'library-web');
      assert.equal((await request('mobile/share',desktop,null,reset,'PUT')).status,404);
      await reason(await share(shareBody,access,{...reset,origin:'https://evil.test'}),'invalid_origin');
      const change=linkChange(shareBody);
      await reason(await request('library/push',access,{changes:[change]},reset),'create_only_required');
      for(const list of [[change,change],[{...change,base_revision:1}],[{...change,payload:null}],
        [{...change,key:localKey(fileData)}],[{...change,last_read_at:10}],
        [{...change,payload:{kind:'category',id:crypto.randomUUID(),name:'Unexpected'}}]]){
        await reason(await request('library/push',access,{changes:list},{...reset,...addOnly}),'invalid_request');
      }
      await reason(await share(shareBody,access,{}),'reading_reset_required');
      await reason(await share(shareBody,access,{...reset,'X-Orna-Reset-Version':'5'}),'reading_reset_required');
      for(const url of ['javascript:alert(0)','file:///example.pdf','https://user:secret@example.org/x.pdf',
        'https://swordlab.dev/orna/pdf/abc','https://swordlab.dev/api/orna/v1/pdf/test/content?ticket=secret',
        'https://private.r2.cloudflarestorage.com/orna-storage/a.pdf?X-Amz-Signature=secret']){
        await reason(await share({...shareBody,url}),'invalid_request');
      }
      await reason(await share({...shareBody,source:'local_pdf'}),'invalid_request');
      await reason(await share({...shareBody,category_id:crypto.randomUUID()}),'category_unavailable');
      await reason(await share({...shareBody,source:'online_pdf',url:'http://example.org/book.pdf'}),'invalid_request');
      await reason(await share({...shareBody,created_at:null}),'invalid_request');
      const url='https://example.com/blog/?article=1#section';
      const web=await receipt(await share(shareBody));
      assert.deepEqual(web,{key:hash(['orna-library-v1','a','web',url]),status:'applied'});
      assert.deepEqual(await receipt(await share({...shareBody,title:'Do not overwrite'})),{...web,status:'conflict'});
      // An extension can submit the exact same create-only request.
      assert.deepEqual(await receipt(await share(shareBody,desktop,{})),{...web,status:'conflict'});
      const changes=await delta(base);
      assert.equal(changes.delta,true);
      assert.equal(changes.catalog_changes,1);
      assert.equal(changes.records[0].title,'Article');
      assert.equal(changes.records[0].url,url);
      assert.equal(changes.records[0].progress_key,null);
      assert.equal((await lookup(web.key)).records[0].source,'web');
      await reason(await send({...push,key:web.key,created_at:now}),'record_unavailable');
      const scopeChange=await delta({...base,shelf_scope:'unknown'});
      assert.equal(scopeChange.delta,false);
      // The fixture includes a legacy web entry sharing a URL with a PDF.
      const webPage=scopeChange.records.find(r=>r.source==='web'&&r.url==='https://example.org/book.pdf');
      assert.ok(webPage);
      assert.equal(webPage.page,null);
      const book=await lookup(key);
      const prior=await receipt(await share({...shareBody,source:'online_pdf',url:'https://example.org/book.pdf#page=30'}));
      assert.deepEqual(prior,{key,status:'conflict'});
      assert.deepEqual((await lookup(key)).records,book.records);
      const source='online_pdf',href='https://example.org/download?item=24';
      const add=await receipt(await share({...shareBody,source,url:href+'#page=17'}));
      assert.deepEqual(add,{key:hash(['orna-library-v1','a',source,href]),status:'applied'});
      assert.equal((await lookup(add.key)).records[0].url,href);
      const deletion={key:add.key,base_revision:1,mutation_id:crypto.randomUUID(),payload:null,deleted_at:now+100};
      await accepted(await request('library/push',desktop,{changes:[deletion]}));
      await reason(await share({...shareBody,source,url:href}),'record_unavailable');
      assert.equal((await lookup(add.key)).records.length,0);
    });
    await t.test('mobile PDF publishing handles malformed files, quota, races and retries',async()=>{
      const count=async()=>db.prepare('SELECT count(*) AS n FROM orna_library WHERE user_id=? AND payload IS NOT NULL').bind('a').first();
      const before=await count();
      await reason(await upload('html goes here'),'invalid_pdf');
      await reason(await upload(fileData,{'X-Orna-Create-Only':'0'}),'create_only_required');
      await reason(await upload(fileData,{},access,changes[0].key),'invalid_request');
      await reason(await upload(fileData,{'content-type':'text/html'}),'invalid_pdf');
      await reason(await upload(fileData,{'X-Orna-Title':'%FF'}),'invalid_request');
      await run("UPDATE orna_settings SET sync_local_pdfs=0");
      await reason(await upload(fileData),'pdf_storage_inactive');
      await run("UPDATE orna_settings SET sync_local_pdfs=1,pdf_storage_provider='google_drive'");
      await reason(await upload(fileData),'pdf_provider_unavailable');
      await run("UPDATE orna_settings SET pdf_storage_provider='orna_cloud'");
      await run("UPDATE orna_subscriptions SET plan='plus'");
      await reason(await upload(fileData),'pdf_storage_not_entitled');
      assert.equal((await receipt(await share({...shareBody,url:'https://example.org/over-limit'}))).status,'quota');
      assert.equal((await receipt(await share(shareBody))).status,'conflict');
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
      assert.deepEqual(result,{status:'stored',created:true,key:localKey(fileData)});
      const first=await lookup(result.key);
      const book=first.records[0];
      assert.equal(book.stored,true);
      assert.equal(book.title,'移动端资料.pdf');
      assert.equal(book.url,null);
      assert.equal(book.page,null);
      assert.equal(await (await request('pdf/'+result.key+'/content',access,null,
        {...reset,'X-Orna-Record-Created-At':String(book.created_at)})).text(),fileData);
      const saved=await db.prepare('SELECT payload,revision FROM orna_library WHERE record_key=?').bind(result.key).first();
      const payload=JSON.parse(saved.payload);
      assert.equal(payload.content_hash,createHash('sha256').update(fileData).digest('base64url'));
      assert.equal(payload.reading_status,'unread');
      assert.equal(hash(['orna-library-v1','a','local_pdf',payload.local_id]),result.key);
      assert.equal(hash(['orna-progress-v1','a','local:'+payload.local_id]),book.progress_key);
      assert.deepEqual(await accepted(await upload(fileData,{'X-Orna-Title':'Renamed'})),{...result,created:false});
      assert.deepEqual(await accepted(await upload(fileData,{},desktop)),{...result,created:false});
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
        assert.equal(winner.created,true);
        assert.deepEqual(other,{...winner,created:false});
      }finally{env.ORNA_STORAGE=bucket;}
      const rows=await db.prepare('SELECT committed,size_bytes FROM orna_pdf_objects WHERE record_key=?').bind(winner.key).all();
      assert.deepEqual(rows.results,[{committed:1,size_bytes:content.length}]);
      assert.equal((await count()).n,before.n+2);
    });
    await t.test('single-record shares create or select a shelf only when the book is committed',async()=>{
      const category_id=crypto.randomUUID(),name='Résumé 文集';
      const header=value=>({...reset,'X-Orna-Category-Name':encodeURIComponent(value)});
      const category=async id=>db.prepare(`SELECT json_extract(payload,'$.name') AS name FROM orna_library
        WHERE user_id='a' AND record_key=?`).bind(hash(['orna-library-v1','a','category',id])).first();
      const add={...shareBody,url:'https://example.org/article#start',category_id};
      for(const value of ['', ' ', 'bad\rname', 'a'.repeat(41)]){
        await reason(await share(add,access,header(value)),'invalid_request');
      }
      await reason(await share(add,access,{...reset,'X-Orna-Category-Name':'%FF'}),'invalid_request');
      await reason(await share({...add,category_id:null},access,header(name)),'invalid_request');
      await reason(await share({...add,category_id:'bad'},access,header(name)),'invalid_request');
      await reason(await share(add,access,header('未分类')),'category_name_taken');
      const checkpoint=await beat();
      const added=await receipt(await share(add,access,header(' '+name+' ')));
      assert.deepEqual(await receipt(await share(add,access,header(name))),{...added,status:'conflict'});
      assert.equal(added.status,'applied');
      assert.equal((await category(category_id)).name,name);
      const published=await delta(checkpoint);
      assert.deepEqual(published.categories.map(c=>c.id),[category_id]);
      assert.equal(published.records[0].category_id,category_id);
      assert.equal(published.catalog_changes,2);
      const another={...add,url:'https://example.org/second.pdf',source:'online_pdf'};
      const other=crypto.randomUUID();
      await reason(await share({...another,category_id:other},access,header(name.toUpperCase())),'category_name_taken');
      await reason(await share(another,access,header('Reused ID')),'category_unavailable');
      const linked=await receipt(await share(another));
      assert.equal((await lookup(linked.key)).records[0].category_id,category_id);
      assert.equal((await receipt(await share({...add,category_id:other},access,header('Duplicate')))).status,'conflict');
      assert.equal(await category(other),null);
      await run("UPDATE orna_subscriptions SET plan='plus'");
      const denied={...another,url:'https://example.org/over-limit.pdf',category_id:other};
      assert.equal((await receipt(await share(denied,access,header('Over limit')))).status,'quota');
      assert.equal(await category(other),null);
      await run("UPDATE orna_subscriptions SET plan='pro'");

      const data='%PDF-1.7 new shelf';
      const dest={'X-Orna-Category-ID':other};
      await reason(await upload(data,dest),'category_unavailable');
      assert.equal((await lookup(localKey(data))).records.length,0);
      const stored=await accepted(await upload(data,{...dest,...header('我的 PDF')}));
      assert.equal(stored.created,true);
      assert.equal((await category(other)).name,'我的 PDF');
      assert.equal((await lookup(stored.key)).records[0].category_id,other);
      const repeat=crypto.randomUUID();
      assert.equal((await accepted(await upload(data,{'X-Orna-Category-ID':repeat,...header('Never created')}))).created,false);
      assert.equal(await category(repeat),null);
      const selected=await accepted(await upload(data+' 2',dest));
      assert.equal((await lookup(selected.key)).records[0].category_id,other);

      const created={...reset,'X-Orna-Record-Created-At':String(now)};
      const move=(key,from_category_id,category_id)=>({key,mutation_id:crypto.randomUUID(),from_category_id,category_id});
      const apply=(change,h=created,token=access)=>request('library/push',token,{changes:[change]},h);
      const relocating=move(added.key,category_id,other);
      await reason(await apply(relocating,reset),'create_only_required');
      await reason(await apply(relocating,{...created,...addOnly}),'invalid_request');
      await reason(await apply({...relocating,title:'forged'}),'invalid_request');
      await reason(await apply({...relocating,category_id:'bad'}),'invalid_request');
      await reason(await apply(relocating,{...created,'X-Orna-Record-Created-At':'5'}),'record_unavailable');
      await reason(await apply(relocating,{...created,'X-Orna-Reset-Version':'2'}),'reading_reset_required');
      await reason(await apply({...relocating,category_id:crypto.randomUUID()}),'category_unavailable');
      const before=(await lookup(added.key)).records[0];
      assert.equal((await receipt(await apply(relocating))).status,'applied');
      assert.equal((await receipt(await apply(relocating))).status,'applied');
      assert.deepEqual((await lookup(added.key)).records[0],{...before,category_id:other});
      const newShelf=move(added.key,category_id,repeat);
      assert.equal((await receipt(await apply(newShelf,{...created,...header('Stale')}))).status,'conflict');
      assert.equal(await category(repeat),null);
      const time=now+20;
      const observation={key:stored.key,mutation_id:crypto.randomUUID(),reading_started_at:time,last_read_at:time+2};
      await accepted(await apply(observation));
      const original=(await lookup(stored.key)).records[0];
      assert.equal(original.reading_status,'reading');
      assert.equal(original.last_read_at,time+2);
      const toNew=move(stored.key,other,repeat);
      assert.equal((await receipt(await apply(toNew,{...created,...header('新书架')}))).status,'applied');
      assert.equal((await category(repeat)).name,'新书架');
      assert.deepEqual((await lookup(stored.key)).records[0],{...original,category_id:repeat});
      assert.equal((await receipt(await apply(move(stored.key,repeat,null),created,desktop))).status,'applied');
      assert.equal((await lookup(stored.key)).records[0].category_id,null);
    });
    const refresh={client_id,refresh_token:user.refresh_token,next_refresh_token:randomToken(),next_access_token:randomToken()};
    const rotated=await accepted(await request('account/refresh',null,refresh));
    assert.deepEqual(await accepted(await request('account/refresh',null,refresh)),rotated);
    await reason(await request('account/refresh',null,{...refresh,next_refresh_token:randomToken()}),'sign_in_required');
    await reason(await request('account/refresh',null,{...refresh,refresh_token:desktop}),'sign_in_required');
    assert.equal((await heartbeat(access)).status,401);
    assert.equal((await accepted(await heartbeat(rotated.access_token))).plan,'pro');
    await accepted(await request('account/logout',null,{client_id,refresh_token:rotated.refresh_token}));
    assert.equal((await heartbeat(rotated.access_token)).status,401);
    const removed=await accepted(await login());
    await run('DELETE FROM orna_device_session WHERE id=?',removed.device_id);
    await reason(await heartbeat(removed.access_token),'sign_in_required');
    await reason(await request('account/refresh',null,{...refresh,refresh_token:removed.refresh_token}),'sign_in_required');
  }finally{await mf.dispose();}
});
