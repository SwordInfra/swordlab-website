import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {readFile,readdir} from 'node:fs/promises';
import {build} from 'esbuild';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createAuth} from '../src/shared/auth/auth.mjs';

// Local D1 only. Use a real verified session and all schema migrations. Never
// log request headers, SQL bindings, account information or response bodies.
export async function consoleFixture(options={}){
  const {outputFiles}=await build({entryPoints:[fileURLToPath(new URL('./console-worker.mjs',import.meta.url))],
    bundle:true,format:'esm',platform:'node',target:'es2022',conditions:['workerd'],write:false});
  const secret=crypto.randomUUID()+crypto.randomUUID();
  const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:outputFiles[0].text,
    d1Databases:{AUTH_DB:'perf'},compatibilityDate:'2026-11-28',compatibilityFlags:['nodejs_compat'],
    bindings:{...options,BETTER_AUTH_SECRET:secret,ORNA_ADMISSION_MODE:'waitlist',AUTH_ORIGIN:'https://swordlab.dev'}}));
  try{
    const db=await mf.getD1Database('AUTH_DB'),origin='https://swordlab.dev';
    const dir=new URL('../migrations/auth/',import.meta.url);
    for(const name of (await readdir(dir)).filter(x=>x.endsWith('.sql')).sort()){
      const sql=(await readFile(new URL(name,dir),'utf8')).replace(/^--.*$/gm,'');
      for(const stmt of sql.split(/;\s*(?=\n(?:CREATE|ALTER|INSERT|UPDATE|DELETE|DROP)\b|$)/).map(s=>s.trim()).filter(Boolean))await db.prepare(stmt).run();
    }
    const tasks=[],ctx={waitUntil:p=>tasks.push(p)};
    const env={AUTH_DB:db,AUTH_ORIGIN:origin,BETTER_AUTH_SECRET:secret,EMAIL:{send:async()=>{}}};
    const email='bench@example.test',password=crypto.randomUUID(),headers={origin,'content-type':'application/json','cf-connecting-ip':'198.51.100.50'};
    const auth=createAuth(env,origin,ctx);
    const post=(path,body)=>auth.handler(new Request(origin+'/api/auth/'+path,{method:'POST',headers,body:JSON.stringify(body)}));
    assert.equal((await post('sign-up/email',{name:'Reader',email,password})).status,200);
    await db.prepare('UPDATE user SET emailVerified=1 WHERE email=?').bind(email).run();
    const login=await post('sign-in/email',{email,password});
    assert.equal(login.status,200);
    const cookie=login.headers.getSetCookie().map(v=>v.split(';')[0]).join('; ');
    const cutover=(await readFile(new URL('../scripts/sql/orna-membership-cutover.sql',import.meta.url),'utf8')).replace(/^--.*$/gm,'').trim();
    await db.prepare(cutover).run();
    const {id}=await db.prepare('SELECT id FROM user WHERE email=?').bind(email).first();
    await Promise.all(tasks.splice(0));
    async function measure(path,delay=0,session=cookie){
      const start=performance.now();
      const response=await mf.dispatchFetch(origin+path,{headers:{...headers,cookie:session,'x-fixture-delay':String(delay)}});
      const row=await response.json();
      return {...row,ms:performance.now()-start};
    }
    return {db,id,measure,dispose:()=>mf.dispose()};
  }catch(error){await mf.dispose();throw error;}
}
