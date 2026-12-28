import {chromium} from 'playwright';
import {createServer} from 'node:http';
import {readdir,readFile,stat} from 'node:fs/promises';
import {join,resolve,extname} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {plans,resolveEntitlements} from '../src/products/orna/billing.mjs';
import {integers,metadata,saveReport,installPaintObserver,pageMetrics,ready,summarize} from './benchmark-report.mjs';

const env=process.env,root=resolve('public'),samples=integers(env.BENCH_SAMPLES||'30',{min:1,max:1000})[0];
const assetDelay=integers(env.BENCH_ASSET_DELAY||'0',{max:10000})[0];
// Model the site's default revalidation and only explicit, exact public asset rules.
const headers=await readFile('public/_headers','utf8').catch(e=>{if(e.code==='ENOENT')return '';throw e;});
const policies=new Map([...headers.matchAll(/^([/]assets[/][^\s]+)\n +Cache-Control: (.+)$/gm)].map(([,path,value])=>[path,value]));
const delays=integers(env.BENCH_DELAYS||'0,200,500',{max:10000});
const counts=integers(env.BENCH_RECORDS||'128',{max:50000});
const widths=integers(env.BENCH_WIDTHS||'1440,375',{min:320,max:3840});
const timeout=integers(env.BENCH_TIMEOUT_MS||'15000',{min:1000,max:120000})[0];
const modes=(env.BENCH_CACHE||'cold,warm').split(','),tiers=(env.BENCH_PLANS||'free,plus,pro').split(',');
if(modes.some(m=>!['cold','warm'].includes(m))||tiers.some(p=>!Object.hasOwn(plans,p)))throw Error('Invalid cache mode or plan');
const live=env.BENCH_LIVE==='1',origin='https://swordlab.dev';
const selected=env.BENCH_ROUTES?.split(',');
const key='/api/products/orna/',billing=key+'billing/v1/';
const readiness={
 '/account/':'#account-form','/account/?view=profile':'#profile-settings',
 '/console/':'#console-products','/console/orna/':'#cloud-usage-metrics',
 '/console/orna/subscription/':'#billing-details','/console/orna/devices/':'#device-content',
 '/console/orna/reading/':'#translation-form','/console/orna/authorizations/':'#authorization-list',
 '/console/orna/data/':'#clear-action','#settings':'#sync-panel',
 '/products/orna/early-access/':'[data-state="activated"]','/products/orna/activate/':'[data-state="activated"]',
 '/admin/orna/':'#admin-rows tr','/admin/account/waitlist/':'#waitlist-rows tr'
};
async function inventory(dir=root){
  const paths=[];
  for(const ent of await readdir(dir,{withFileTypes:true})){
    const p=join(dir,ent.name);
    if(ent.isDirectory())paths.push(...await inventory(p));
    else if(ent.name==='index.html')paths.push('/'+p.slice(root.length+1).replace(/index\.html$/,''));
  }return paths.sort();
}
let routes=await inventory();
routes.push('/account/?view=profile');
if(live)routes=routes.filter(p=>!p.startsWith('/admin/')&&!p.startsWith('/console/')&&!p.includes('?'));
if(selected){for(const p of selected)if(!routes.includes(p))throw Error('Unknown route: '+p);routes=routes.filter(p=>selected.includes(p));}
let scenario={plan:'pro',records:128,delay:0,route:'/'};
const user={id:'benchmark',name:'Benchmark Reader',email:'bench@example.invalid',emailVerified:true};
const now=Date.now();
function fixture(path,method){
 if(method!=='GET'&&method!=='HEAD')return [405,{error:'read_only_fixture'}];
 const {plan,records,route}=scenario,ent=plans[plan],guest=route==='/account/';
 const n=plan==='plus'?Math.min(records,1000):records;
 const sub=plan==='free'?null:{plan,status:'active',period_start_at:now-86400000,period_end_at:now+86400000,cancel_at_period_end:0,updated_at:now};
 const view=resolveEntitlements(sub,null,now);
 const devices=Array.from({length:ent.limits.devices},(_,i)=>({id:'device-'+i,browser:'edge',platform:'mac',ip:'192.0.2.'+(i+1),created_at:now,last_active_at:now}));
 const values={
 '/api/auth/get-session':guest?null:{user},
 '/api/account/config':{accountAvailable:true,registrationAvailable:true,turnstileSiteKey:null},
 [key+'admission/v1/config']:{mode:'waitlist'},
 [key+'admission/v1/status']:{mode:'waitlist',status:'activated',membership:{activated_at:now,source:'activation'}},
 [key+'retain/v1/initialize']:{initialize:null},
 [key+'settings']:{sync_mode:plan==='free'?'off':'orna_cloud',sync_local_pdfs:false,store_online_pdfs:false,online_pdf_preference:'source',updated_at:100,capabilities:ent.capabilities,providers:[{mode:'off',available:true},{mode:'orna_cloud',available:plan!=='free'}]},
 [billing+'cloud-usage']:{effective_plan:plan,storage_bytes:n*1048576,synced_records:n,limits:ent.limits,capabilities:ent.capabilities,retention:{state:plan==='free'?'retained':'eligible'}},
 [billing+'trial']:{...view,eligible:false},[billing+'entitlements']:view,[billing+'config']:{enabled:true},
 [key+'translation/config']:{configured:false},
 [key+'storage-auth/v1/connections']:{can_authorize:true,providers:['google_drive','dropbox'].map(provider=>({provider,configured:true})),connections:[]},
 [key+'devices']:{plan,online:devices.length,limit:ent.limits.devices,devices},
 [key+'data/v1/clear']:{scope:'all_reading_data',user_id:'benchmark-owner',reset_version:0,clearing:false,settings_updated_at:100,remaining:{catalog:n,progress:n,uploads:0,activity:0}},
 '/admin/api/orna/users':{users:[{...user,email_verified:true,created_at:now,sync_mode:'off',cloud_record_count:n,web_record_count:n,online_pdf_record_count:0,local_pdf_record_count:0,progress_record_count:0,cloud_storage_bytes:0,effective_plan:plan,entitlement_source:view.source,trial:view.trial,subscription:view.subscription}],total:1,page:1,limit:25},
 '/admin/api/orna/waitlist':{entries:[{id:'bench',email:user.email,status:'pending',requested_at:now}],total:1,page:1,limit:20}
 };
 return Object.hasOwn(values,path)?[200,values[path]]:[404,{error:'fixture_not_implemented'}];
}
const types={'.html':'text/html','.css':'text/css','.js':'text/javascript','.mjs':'text/javascript','.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.webp':'image/webp','.woff2':'font/woff2','.ico':'image/x-icon'};
const server=createServer(async(req,res)=>{
 try{
  const path=new URL(req.url,'http://localhost').pathname;
  if(path.startsWith('/api/')||path.startsWith('/admin/api/')){
   const delay=scenario.delay;await sleep(delay);const [status,value]=fixture(path,req.method);
   res.writeHead(status,{'content-type':'application/json','cache-control':'no-store','server-timing':'fixture;dur='+delay});res.end(JSON.stringify(value));return;
  }
  if(!['GET','HEAD'].includes(req.method)){res.writeHead(405);res.end();return;}
  let file=resolve(root,'.'+decodeURIComponent(path));
  if(!file.startsWith(root+'/')&&file!==root)throw Error('path');
  if((await stat(file)).isDirectory())file=join(file,'index.html');
  if(assetDelay&&path.startsWith('/assets/'))await sleep(assetDelay);
  const data=await readFile(file);
  const policy=policies.get(path)??'public, max-age=0, must-revalidate';
  const etag='"'+data.length+'"';
  if(req.headers['if-none-match']===etag){res.writeHead(304,{etag,'cache-control':policy});res.end();return;}
  res.writeHead(200,{'content-type':types[extname(file)]||'application/octet-stream',etag,'cache-control':policy});res.end(data);
 }catch{res.writeHead(404);res.end();}
});
const fields=['readyMs','settingsReadyMs','fcpMs','lcpMs','domMs','loadMs','ttfbMs','resourceCount','transferBytes','heapBytes','apiRequests'];
let browser;
const report={schemaVersion:1,cases:[]};
try{
 if(!live)await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const base=live?origin:'http://127.0.0.1:'+server.address().port;
 browser=await chromium.launch({headless:true,...(env.BENCH_CHROMIUM?{executablePath:env.BENCH_CHROMIUM}:{}),...(env.BENCH_CHANNEL?{channel:env.BENCH_CHANNEL}:{}),args:live?[]:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--no-proxy-server']});
 report.metadata=metadata(browser.version(),{mode:live?'public-live-read-only':'local-http-fixture',assetDelay,region:env.BENCH_REGION||'unspecified',samples,timeout,cache:live?'interception disables HTTP cache':'cold new context; warm same context after unmeasured priming',thirdParty:'blocked',lcp:'last observed candidate at capture'});
 for(const route of routes)for(const width of widths){
  const dynamic=Object.hasOwn(readiness,route)&&!live;
  for(const plan of dynamic&&route!=='/account/'?tiers:['pro'])for(const records of dynamic?counts:[counts[0]])for(const delay of dynamic?delays:[0])for(const cache of live?['cold']:modes){
   scenario={route,width,plan,records,delay,cache};
   const rows=[];let context,page;
   async function open(){
    context=await browser.newContext({viewport:{width,height:900},locale:'en-US',serviceWorkers:'block'});
    if(live)await context.route('**/*',r=>new URL(r.request().url()).origin===origin&&['GET','HEAD'].includes(r.request().method())?r.continue():r.abort());
    await installPaintObserver(context);page=await context.newPage();
    if(!live){const cdp=await context.newCDPSession(page);await cdp.send('Network.enable');await cdp.send('Network.setBlockedURLs',{urls:['https://*']});}
   }
   async function measure(){
    const issues=[],api=[];
    const onError=()=>issues.push('pageerror');
    const onResponse=r=>{const u=new URL(r.url());if(u.pathname.startsWith('/api/')||u.pathname.startsWith('/admin/api/'))api.push({path:u.pathname,status:r.status()});};
    page.on('pageerror',onError);page.on('response',onResponse);
    let row={};
    try{
     const response=await page.goto(base+route,{waitUntil:'commit',timeout});
     if(!response?.ok())throw Error('document_http_'+response?.status());
     const selector=live?'h1':readiness[route]||'h1';
     if(route==='/console/orna/'&&!live){
      const [readyMs,settingsReadyMs]=await Promise.all([ready(page,selector,timeout),ready(page,readiness['#settings'],timeout)]);
      row={readyMs,settingsReadyMs};
     }else row.readyMs=await ready(page,selector,timeout);
     await page.waitForLoadState('load',{timeout});
     await page.waitForTimeout(100);
     Object.assign(row,await pageMetrics(page));
     if(issues.length)throw Error('pageerror');
    }catch(e){row.error=e.name==='TimeoutError'?'timeout':String(e.message).slice(0,160);try{Object.assign(row,await pageMetrics(page));}catch{}}
    finally{page.off('pageerror',onError);page.off('response',onResponse);}
    return {...row,apiRequests:api.length,api,issues};
   }
   try{
    if(cache==='warm'){await open();await measure();}
    for(let i=0;i<samples;i++){
     if(cache==='cold')await open();
     try{rows.push(await measure());}finally{if(cache==='cold')await context.close();}
    }
   }finally{if(cache==='warm')await context?.close();}
   const summary=summarize(rows,fields);
   report.cases.push({...scenario,summary,samples:rows});
   console.log(JSON.stringify({...scenario,attempts:summary.attempts,failures:summary.failures,ready:summary.metrics.readyMs}));
  }
 }
}finally{
 await browser?.close();if(!live)await new Promise(r=>server.close(r));
 await saveReport(env.BENCH_OUTPUT||'artifacts/page-benchmark.json',report);
}
if(report.cases.some(c=>c.summary.failures))process.exitCode=1;
