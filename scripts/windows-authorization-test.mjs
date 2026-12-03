// Run the actual HTTP-generated command files only on a disposable Windows CI runner.
import assert from 'node:assert/strict';
import {execFileSync,spawnSync,spawn} from 'node:child_process';
import {mkdtemp,writeFile,rm,mkdir,readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {crxInstallRelease} from '../src/products/orna/crx-install.mjs';
import {downloadEnv,downloadObject} from '../test/fixtures/download-signing.mjs';
assert.equal(process.platform,'win32');
assert.equal(process.env.GITHUB_ACTIONS,'true');
assert.equal(process.env.RUNNER_OS,'Windows');
const id='a'.repeat(32),account='b'.repeat(32),version='0.0.58';
const url='https://assets.swordlab.dev/orna/crx/releases/'+'c'.repeat(64)+'/Orna-'+version+'.crx';
const xml='<?xml version="1.0" encoding="UTF-8"?><gupdate xmlns="http://www.google.com/update2/response" protocol="2.0"><app appid="'+id+'"><updatecheck codebase="'+url+'" version="'+version+'"/></app></gupdate>';
const env={...downloadEnv,ORNA_DOWNLOADS_R2_ACCOUNT_ID:account,ORNA_CRX_INSTALL_ENABLED:'true',ORNA_CRX_EXTENSION_ID:id,DOWNLOADS:{get:async()=>({size:xml.length,text:async()=>xml}),head:async key=>downloadObject(key)}};
const root='HKCU\\SOFTWARE\\Policies\\Microsoft\\Edge';
const sources=root+'\\ExtensionInstallSources',allow=root+'\\ExtensionInstallAllowlist';
const reg=(...args)=>spawnSync('reg.exe',args,{encoding:'utf8',timeout:10000});
const missing=key=>reg('query',key).status!==0;
assert.ok(missing(sources)&&missing(allow),'runner already has policy; refusing test');
const dir=await mkdtemp(join(tmpdir(),'orna-auth-'));
let context,browser,child;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const profileDir=join(dir,'edge-profile');
// Mirror the successful Orna #174 desktop startup: launch the genuine
// browser normally, then attach for observation only. No Playwright default
// startup flags, headless mode, policy reload, or browser replacement.
function browserProcessId(){
 assert.ok(child&&child.exitCode===null&&child.signalCode===null,'original browser must be running');
 return child.pid;
}
async function launchEdge(){
 await mkdir(profileDir,{recursive:true});
 const executable=[process.env['ProgramFiles(x86)'],process.env.ProgramFiles,process.env.LOCALAPPDATA]
  .filter(Boolean).map(base=>join(base,'Microsoft','Edge','Application','msedge.exe')).find(existsSync);
 assert.ok(executable,'installed Edge executable missing');
 child=spawn(executable,['--user-data-dir='+profileDir,'--remote-debugging-port=0','--no-first-run','--no-default-browser-check','--enable-logging=stderr','about:blank'],{stdio:['ignore','ignore','ignore']});
 let port;
 const deadline=Date.now()+30000;
 while(Date.now()<deadline){
  browserProcessId();
  try{
   const value=Number((await readFile(join(profileDir,'DevToolsActivePort'),'utf8')).split('\n')[0]);
   if(value>0&&(await fetch('http://127.0.0.1:'+value+'/json/version',{signal:AbortSignal.timeout(1000)})).ok){port=value;break;}
  }catch{}
  await sleep(500);
 }
 assert.ok(port,'Edge CDP did not become ready');
 browser=await chromium.connectOverCDP('http://127.0.0.1:'+port,{noDefaults:true});
 console.log('Desktop Edge version',browser.version(),'PID',browserProcessId());
 context=browser.contexts()[0];assert.ok(context);
}
async function stopEdge(){
 if(browser){
  const session=await browser.newBrowserCDPSession().catch(()=>null);
  await session?.send('Browser.close').catch(()=>{});
  await browser.close().catch(()=>{});
 }
 if(child){
  const deadline=Date.now()+15000;
  while(child.exitCode===null&&child.signalCode===null&&Date.now()<deadline)await sleep(250);
  if(child.exitCode===null&&child.signalCode===null){child.kill();throw Error('test browser did not close normally');}
 }
 context=null;browser=null;child=null;
}
const expectedSources=['https://swordlab.dev/products/orna/download/*','https://assets.swordlab.dev/orna/crx/releases/*','https://'+account+'.r2.cloudflarestorage.com/swordlab-downloads/orna/crx/releases/*'];
// Edge's current policy UI uses ARIA rows and truncates long list values.
// Read the complete expanded value and the effective status, not a registry
// value or a substring of an unrelated policy.
async function effectiveRows(page){
 return page.evaluate(()=>{
  const names=['ExtensionInstallSources','ExtensionInstallAllowlist'];
  const rows=[];
  const parse=text=>{try{const value=JSON.parse(text);return Array.isArray(value)&&value.every(x=>typeof x==='string')?value:null;}catch{return null;}};
  for(const row of document.querySelectorAll('#chrome-table [role="row"]')){
   const name=row.querySelector(':scope > [role="rowheader"]')?.textContent.trim();
   if(!names.includes(name))continue;
   const cells=[...row.querySelectorAll(':scope > [role="cell"]')];
   if(cells.length<6)continue;
   const summary=cells[0].textContent.trim();
   let value=parse(summary);
   if(!value&&summary.endsWith('…')){
    const prefix=summary.slice(0,-1);
    for(let el=row;el&&!value;el=el.nextElementSibling){
     if(el!==row&&(el.matches('.entry')||el.querySelector('[role="rowheader"] a[title^="ExtensionInstall"]')))break;
     for(const node of [el,...el.querySelectorAll('*')]){
      const parsed=parse(node.textContent.trim());
      if(parsed&&JSON.stringify(parsed).startsWith(prefix)){value=parsed;break;}
     }
    }
    if(!value)cells[5].querySelector('button[aria-label="Show more for '+name+'"]')?.click();
   }
   rows.push({name,value,source:cells[1].textContent.trim(),scope:cells[2].textContent.trim(),level:cells[3].textContent.trim(),status:cells[4].textContent.trim()});
  }
  return rows;
 });
}
function matchesPolicy(rows,name,expected){
 const selected=rows.filter(row=>row.name===name);
 if(selected.length!==1)return false;
 const row=selected[0];
 return row.source==='Platform'&&row.scope==='Current user'&&row.level==='Mandatory'&&row.status==='OK'&&Array.isArray(row.value)&&row.value.length===expected.length&&expected.every(x=>row.value.includes(x));
}
async function waitPolicy(page){
 const deadline=Date.now()+3000;
 let rows;
 do{
  rows=await effectiveRows(page);
  if(matchesPolicy(rows,'ExtensionInstallSources',expectedSources)&&matchesPolicy(rows,'ExtensionInstallAllowlist',[id]))return rows;
  await new Promise(r=>setTimeout(r,500));
 }while(Date.now()<deadline);
 throw Error('Live Edge policy refresh not confirmed at authorization completion: '+JSON.stringify(rows));
}
async function download(route,name){
 const r=await crxInstallRelease(new Request('https://swordlab.dev/api/products/orna/install/crx/windows/'+route),env);
 assert.equal(r.status,200);
 await writeFile(join(dir,name),await r.text());
}
function run(name,expected){
 const r=spawnSync('cmd.exe',['/d','/c',name],{cwd:dir,encoding:'utf8',input:'\r\n',timeout:75000});
 console.log(r.stdout,r.stderr);
 assert.equal(r.status,expected,r.error?.message);
 return r.stdout;
}
try{
 await download('authorize.cmd','authorize.cmd');await download('remove.cmd','remove.cmd');
 // A real branded Edge instance must be running before the registry changes.
 await launchEdge();
 const policy=await context.newPage();
 await policy.goto('edge://policy/');
 const reload=policy.getByRole('button',{name:/reload policies/i});
 await reload.waitFor({timeout:15000});
 const before=await effectiveRows(policy);
 assert.ok(!matchesPolicy(before,'ExtensionInstallAllowlist',[id]),'authorization must start absent');
 console.log('Before authorization',JSON.stringify(before));
 const originalPid=browserProcessId();
 const beforePages=context.pages().length;
 const started=Date.now();
 const output=run('authorize.cmd',0);
 console.log('Authorization script elapsed ms',Date.now()-started);
 assert.match(output,/Refreshing browser authorization/);
 assert.match(output,/Orna authorization complete/);
 const s=reg('query',sources),a=reg('query',allow);
 assert.equal(s.status,0);assert.equal(a.status,0);
 for(const source of ['https://swordlab.dev/products/orna/download/*','https://assets.swordlab.dev/orna/crx/releases/*','https://'+account+'.r2.cloudflarestorage.com/swordlab-downloads/orna/crx/releases/*'])assert.ok(s.stdout.includes(source));
 assert.ok(a.stdout.includes(id));
 // Do not click Reload policies, reopen the page, or restart Edge: verify
 // that the downloaded command itself notified the already-running browser.
 const effective=await waitPolicy(policy);
 assert.ok(!policy.isClosed());
 assert.equal(browserProcessId(),originalPid,'authorization must not restart or replace Edge');
 assert.equal(context.pages().length,beforePages,'refresh must not open additional browser tabs');
 console.log('Live Edge policy refresh confirmed without restart:',JSON.stringify(effective));
 await stopEdge();
 run('authorize.cmd',0); // Idempotent.
 assert.equal(reg('query',sources).stdout,s.stdout);
 assert.equal(reg('query',allow).stdout,a.stdout);
 assert.match(run('remove.cmd',0),/Orna authorization removed/);
 assert.ok(missing(sources)&&missing(allow));
 // A foreign value must stop the entire operation before any writes.
 assert.equal(reg('add',allow,'/v','1','/t','REG_SZ','/d','foreign-policy','/f').status,0);
 run('authorize.cmd',1);
 assert.ok(missing(sources));
 assert.match(reg('query',allow).stdout,/foreign-policy/);
 run('remove.cmd',1);
 assert.match(reg('query',allow).stdout,/foreign-policy/);
 assert.equal(reg('delete',allow,'/f').status,0);
 console.log('Actual generated authorization files passed Windows execution, repeat, conflict protection, and removal.');
}finally{
 if(child)await stopEdge().catch(()=>{});
 // Keys were verified absent on this disposable runner before this test.
 for(const k of [sources,allow])if(!missing(k))execFileSync('reg.exe',['delete',k,'/f'],{stdio:'ignore'});
 await rm(dir,{recursive:true,force:true});
}
