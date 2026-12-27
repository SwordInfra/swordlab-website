import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile,readdir} from 'node:fs/promises';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import worker from '../src/index.mjs';
import {seedDevice} from './device-session-fixture.mjs';

const fingerprint='0123456789abcdef0123456789abcdef';
const mark=()=>({id:crypto.randomUUID(),color:1,rects:[[7,-30.4,1.1,45,8],[8,10,25,100,33]]});
const empty={version:0,items:[],fingerprint:null};
const created='X-Orna-Record-Created-At',reset='X-Orna-Reset-Version';
const check=async(response,status,code)=>{
  assert.equal(response.status,status,await response.clone().text());
  const body=await response.json();
  if(code)assert.equal(body.error,code);
  return body;
};
const pdf={kind:'record',source:'online_pdf',url:'https://example.test/a.pdf',local_id:null,content_hash:null,title:'Book',category_id:null,reading_status:'reading',created_at:100};
const local={...pdf,source:'local_pdf',url:null,local_id:crypto.randomUUID()};
const web={...pdf,source:'web'};
const keyFor=p=>createHash('sha256').update(JSON.stringify(['orna-library-v1','a',p.source,p.local_id??p.url])).digest('base64url');
const key=keyFor(pdf);
const endpoint='/annotations/'+key;
const headers={[created]:'100',[reset]:'0'};

test('PDF annotations are isolated from catalog, progress and other records and use their own CAS',async t=>{
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'export default {fetch(){return new Response("ok")}}',d1Databases:{AUTH_DB:'annotations'},compatibilityDate:'2026-11-28'}));
  t.after(()=>mf.dispose());
  const db=await mf.getD1Database('AUTH_DB');
  for(const name of (await readdir('migrations/auth')).filter(f=>f.endsWith('.sql')).sort()){
    const sql=(await readFile('migrations/auth/'+name,'utf8')).replace(/^--.*$/gm,'');
    for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
  }
  const env={AUTH_DB:db,ORNA_CRX_EXTENSION_ID:'a'.repeat(32),BETTER_AUTH_SECRET:crypto.randomUUID()+crypto.randomUUID()};
  const now=Date.now();
  for(const user of ['a','b']){
    await db.prepare('INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,1,1)').bind(user,user,user+'@example.test').run();
    await seedDevice(db,user.repeat(43),env.ORNA_CRX_EXTENSION_ID,user,now+3600000);
    await db.prepare("INSERT INTO orna_subscriptions(user_id,plan,status,period_start_at,period_end_at,cancel_at_period_end,updated_at) VALUES (?,'plus','active',?,?,0,?)").bind(user,now-1000,now+3600000,now).run();
    await db.prepare("INSERT INTO orna_settings(user_id,sync_mode,updated_at) VALUES (?,'orna_cloud',1)").bind(user).run();
  }
  const call=(path,method='GET',data,extra=headers,user='a')=>worker.fetch(new Request('https://swordlab.dev/api/orna/v1'+path,{
    method,headers:{'content-type':'application/json',...(user?{authorization:'Bearer '+user.repeat(43)}:{}),...extra},
    body:data===undefined?undefined:JSON.stringify(data)
  }),env,{});
  const catalog=async(op,data)=>check(await call('/library/'+op,'POST',data),200);
  const push=async(payload,base_revision=0,recordKey=keyFor(payload))=>{
    const change={key:recordKey,payload,base_revision,mutation_id:crypto.randomUUID(),...(payload?{}:{deleted_at:120})};
    const [result]=(await catalog('push',{changes:[change]})).results;
    assert.equal(result.status,'applied');
    return result.record;
  };
  const get=(h=headers)=>call(endpoint,'GET',undefined,h);
  const put=(doc,h=headers)=>call(endpoint,'PUT',doc,h);
  const doc={version:0,items:[mark()],fingerprint};
  await catalog('consent',{version:1});
  await check(await call('/library/consent','POST',{version:1},{},'b'),200);
  const first=await push(pdf);
  await push(local);await push(web);
  const before=await catalog('list',{after:0});
  const exportRevision=()=>db.prepare("SELECT revision FROM orna_export_state WHERE user_id='a'").first('revision');
  const startRevision=await exportRevision();
  await t.test('requires bearer and owner, live PDF, generation and exact route',async()=>{
    await check(await call(endpoint,'GET',undefined,{},null),401);
    await check(await call(endpoint,'GET',undefined,headers,'b'),404,'annotations_not_found');
    await check(await call(endpoint,'PUT',doc,headers,'b'),404,'annotations_not_found');
    await check(await call('/annotations/'+keyFor(web),'PUT',doc),404,'annotations_not_found');
    await check(await call(endpoint+'?user_id=b'),400);
    await check(await call(endpoint,'DELETE'),405);
    await check(await put(doc,{}),400);
    await check(await put(doc,{[created]:'1.0'}),400);
    await check(await get({[created]:'101'}),409,'annotations_record_changed');
    const response=await get({});
    assert.equal(response.headers.get('cache-control'),'no-store');
    assert.deepEqual(await check(response,200),empty);
    assert.deepEqual(await check(await call('/annotations/'+keyFor(local),'PUT',doc),200),{...doc,version:1});
  });
  await t.test('rejects invalid/extra data and bounds item count, geometry and body bytes',async()=>{
    const one=doc.items[0];
    for(const invalid of [
      {...doc,version:-1},{...doc,version:1.5},{...doc,version:Number.MAX_SAFE_INTEGER},{...doc,items:null},
      {...doc,fingerprint:'ab'},{...doc,fingerprint:'x'.repeat(32)},{...doc,fingerprint:null},{...doc,user_id:'a'},
      {...doc,items:[one,one]},...[null,{...one,text:'secret'},{...one,id:'abc'},{...one,color:4},{...one,color:1.2},
        {...one,rects:[]},...[[0,0,0,1,1],[1.5,0,0,1,1],[1,1,0,1,1],[1,0,1,1,0],[1,0,1,null,2],
          [1,-1e8,0,1,1],[1,0,0,1,1,1]].map(rect=>({...one,rects:[rect]}))].map(item=>({...doc,items:[item]}))
    ])await check(await put(invalid),400,'invalid_request');
    for(const invalid of [
      {...doc,items:Array.from({length:101},mark)},
      {...doc,items:[{...one,rects:Array(513).fill(one.rects[0])}]},
      {...doc,items:Array.from({length:10},()=>({...mark(),rects:Array(200).fill(one.rects[0])}))}
    ])await check(await put(invalid),413,'annotations_too_large');
    assert.deepEqual(await check(await get(),200),empty);
  });
  await t.test('concurrent devices cannot lose edits, annotation changes leave the catalog untouched',async()=>{
    const writes=await Promise.all([put(doc),put({...doc,items:[mark()]})]);
    assert.deepEqual(writes.map(r=>r.status).sort(),[200,409]);
    const winner=await check(writes.find(r=>r.status===200),200);
    assert.equal(winner.version,1);
    assert.deepEqual(await check(writes.find(r=>r.status===409),409),{error:'annotations_conflict',...winner});
    assert.deepEqual(await check(await get(),200),winner);
    await check(await put({...winner,fingerprint:'f'.repeat(32)}),409,'annotations_fingerprint_mismatch');
    assert.deepEqual(await catalog('list',{after:0}),before);
    assert.deepEqual((await catalog('list',{after:before.next_cursor})).records,[]);
    assert.equal(await db.prepare('SELECT COUNT(*) AS n FROM orna_progress').first('n'),0);
    assert.equal(await exportRevision(),startRevision);
    const renamed=await push({...pdf,title:'Renamed'},first.revision);
    assert.equal(renamed.revision,2);
    assert.equal(await exportRevision(),startRevision+1);
    assert.deepEqual(await check(await get(),200),winner);
    const hundred={...winner,items:Array.from({length:100},mark)};
    assert.deepEqual(await check(await put(hundred),200),{...hundred,version:2});
    const removed={version:3,fingerprint,items:[]};
    assert.deepEqual(await check(await put({...removed,version:2}),200),removed);
    assert.deepEqual(await check(await get(),200),removed);
    assert.deepEqual(await check(await put(doc),409),{error:'annotations_conflict',...removed});
  });
  await t.test('tombstoning clears marks, re-adding a URL rejects the old generation even at version zero',async()=>{
    await check(await put({...doc,version:3}),200);
    await push(null,2,key);
    await check(await get(),404,'annotations_not_found');
    await check(await put({...doc,version:4}),404,'annotations_not_found');
    assert.equal(await db.prepare("SELECT annotations FROM orna_library WHERE user_id='a' AND record_key=?").bind(key).first('annotations'),null);
    await push({...pdf,created_at:150},3);
    await check(await put(doc),409,'annotations_record_changed');
    assert.deepEqual(await check(await get({[created]:'150'}),200),empty);
  });
  await t.test('an account clear completed between authorization and the transaction blocks a pending write',async()=>{
    const {annotationsRequest}=await import('../src/products/orna/annotations.mjs');
    await db.prepare("INSERT INTO orna_cloud_reset(user_id,reset_version,clearing,cleared_at) VALUES ('a',1,0,1)").run();
    await assert.rejects(annotationsRequest(db,'a',key,'150',doc,0),/reading_reset_required/);
    await assert.rejects(annotationsRequest(db,'a',key,'150',undefined,0),/reading_reset_required/);
    assert.deepEqual(await check(await get({[created]:'150',[reset]:'1'}),200),empty);
  });
  await t.test('account reset, inactive sync and expired subscriptions fence reads and writes',async()=>{
    const h={[created]:'150',[reset]:'1'};
    await db.prepare("UPDATE orna_cloud_reset SET clearing=1 WHERE user_id='a'").run();
    await check(await get(h),409,'clear_in_progress');
    await check(await put(doc,h),409,'clear_in_progress');
    await db.prepare("UPDATE orna_cloud_reset SET clearing=0 WHERE user_id='a'").run();
    await check(await get(),409,'reading_reset_required');
    await check(await put(doc,{[created]:'150'}),409,'reading_reset_required');
    await check(await put(doc,h),200);
    await db.prepare("UPDATE orna_settings SET sync_mode='off' WHERE user_id='a'").run();
    await check(await get(h),409,'sync_mode_inactive');
    await check(await put({...doc,version:1},h),409,'sync_mode_inactive');
    await db.prepare("UPDATE orna_settings SET sync_mode='orna_cloud' WHERE user_id='a'").run();
    await db.prepare("DELETE FROM orna_subscriptions WHERE user_id='a'").run();
    await check(await put({...doc,version:1},h),409,'sync_mode_inactive');
    await check(await get(h),409,'sync_mode_inactive');
    const stored=await db.prepare("SELECT annotations FROM orna_library WHERE user_id='a' AND record_key=?").bind(key).first('annotations');
    assert.deepEqual(JSON.parse(stored),{...doc,version:1});
  });
});
