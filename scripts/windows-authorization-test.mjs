// Run the actual HTTP-generated command files only on a disposable Windows CI runner.
import assert from 'node:assert/strict';
import {execFileSync,spawnSync,spawn} from 'node:child_process';
import {mkdtemp,writeFile,rm,mkdir,readFile,appendFile} from 'node:fs/promises';
import {existsSync,openSync,closeSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {runAuthorizationProcess} from './authorization-process.mjs';
import {qualifySilentRefresh} from './silent-refresh-result.mjs';
import {crxInstallRelease} from '../src/products/orna/crx-install.mjs';
import {windowsAuthorizationCommands} from '../public/assets/orna-crx-install.js';
import {downloadEnv,downloadObject} from '../test/fixtures/download-signing.mjs';
assert.equal(process.platform,'win32');
assert.equal(process.env.GITHUB_ACTIONS,'true');
assert.equal(process.env.RUNNER_OS,'Windows');
const id='a'.repeat(32),account='b'.repeat(32),version='0.0.58';
const url='https://assets.swordlab.dev/orna/crx/releases/'+'c'.repeat(64)+'/Orna-'+version+'.crx';
const xml='<?xml version="1.0" encoding="UTF-8"?><gupdate xmlns="http://www.google.com/update2/response" protocol="2.0"><app appid="'+id+'"><updatecheck codebase="'+url+'" version="'+version+'"/></app></gupdate>';
const env={...downloadEnv,ORNA_DOWNLOADS_R2_ACCOUNT_ID:account,ORNA_CRX_EXTENSION_ID:id,DOWNLOADS:{get:async()=>({size:xml.length,text:async()=>xml}),head:async key=>downloadObject(key)}};
const kind=process.env.ORNA_AUTH_BROWSER||'edge';
assert.ok(['edge','chrome'].includes(kind),'invalid browser');
const target=kind==='chrome'
 ?{name:'Chrome',application:['Google','Chrome','Application','chrome.exe'],registry:'Google\\Chrome'}
 :{name:'Edge',application:['Microsoft','Edge','Application','msedge.exe'],registry:'Microsoft\\Edge'};
const root='HKCU\\SOFTWARE\\Policies\\'+target.registry;
const policyUrl=kind+'://policy';
const sources=root+'\\ExtensionInstallSources',allow=root+'\\ExtensionInstallAllowlist';
const reg=(...args)=>spawnSync('reg.exe',args,{encoding:'utf8',timeout:10000});
const missing=key=>reg('query',key).status!==0;
assert.ok(missing(sources)&&missing(allow),'runner already has policy; refusing test');
const dir=await mkdtemp(join(tmpdir(),'orna-auth-'));
const evidence=join(process.cwd(),'artifacts','windows-authorization');
await mkdir(evidence,{recursive:true});
let context,browser,child,edgeExecutable;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const profileDir=join(dir,kind+' profile with spaces');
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
  .filter(Boolean).map(base=>join(base,...target.application)).find(existsSync);
 assert.ok(executable,'installed '+target.name+' executable missing');
 edgeExecutable=executable;
 const log=openSync(join(evidence,'browser.log'),'a');
 try{
  child=spawn(executable,['--user-data-dir='+profileDir,'--remote-debugging-port=0','--no-first-run','--no-default-browser-check','--enable-logging=stderr','--vmodule=policy_loader_win=2,async_policy_loader=2','about:blank'],{stdio:['ignore',log,log]});
 }finally{closeSync(log);}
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
 assert.ok(port,target.name+' CDP did not become ready');
 browser=await chromium.connectOverCDP('http://127.0.0.1:'+port,{noDefaults:true});
 console.log('Desktop '+target.name+' version',browser.version(),'PID',browserProcessId());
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
// Keep the policy-page reader aligned with Orna's native acceptance (#174).
function readPolicyRows(doc=globalThis.document){
 const names=new Set(['ExtensionInstallSources','ExtensionInstallAllowlist']);
 const rows=[];
 function parse(value){
  if(typeof value==='string'){try{value=JSON.parse(value);}catch{return null;}}
  return Array.isArray(value)&&value.every(v=>typeof v==='string')?Array.from(value):null;
 }
 function visit(root){
  for(const row of root.querySelectorAll('policy-row, .policy-data')){
   const content=row.shadowRoot||row;
   const summary=content.querySelector('.policy.row')||content.querySelector('.policy')||content;
   const label=summary.querySelector('#name')||summary.querySelector('.name');
   const model=row.policy||row.policy_;
   const name=label?.textContent.trim()||model?.name;
   if(!names.has(name))continue;
   const field=selector=>summary.querySelector(selector)?.textContent.trim()||'';
   let value=model?.name===name?parse(model.value):null;
   if(!value){
    const detail=content.querySelector('.value.row > .value')||content.querySelector('.expanded .value');
    value=parse(detail?.textContent.trim());
   }
   // The short summary is usable only if it is itself complete JSON.
   if(!value)value=parse(field('.value'));
   if(!value){
    const toggle=summary.querySelector('.toggle')||summary.querySelector('button[aria-expanded="false"]')||summary.querySelector('[aria-label="Show More"]')||summary.querySelector('[aria-label="Show more"]')||summary.querySelector('.show-more');
    if(toggle&&row.expanded!==true&&row.getAttribute('expanded')===null)toggle.click();
   }
   rows.push({name,value,source:field('.source'),scope:field('.scope'),level:field('.level'),status:field('.messages')||field('.status')});
  }
  // Edge 158 uses a React-rendered ARIA table rather than policy-row.
  // Match the real browser's row headers and columns; the title and summary
  // are both truncated. Expanded details must belong to this exact row.
  for(const row of root.querySelectorAll('#chrome-table [role="row"]')){
   const header=row.querySelector(':scope > [role="rowheader"]');
   const name=header?.textContent.trim();
   if(!names.has(name))continue;
   const cells=Array.from(row.querySelectorAll(':scope > [role="cell"]'));
   if(cells.length<6)continue;
   const summary=cells[0].textContent.trim();
   let value=parse(summary);
   if(!value){
    const prefix=summary.endsWith('…')?summary.slice(0,-1):null;
    const candidate=el=>{
     if(!el||!prefix)return null;
     for(const node of [el,...el.querySelectorAll('*')]){
      const parsed=parse(node.textContent.trim());
      if(parsed&&JSON.stringify(parsed).startsWith(prefix))return parsed;
     }
     return null;
    };
    // Scan this row and its expanded siblings, stopping at the next
    // policy row. A value from an unrelated policy is never accepted.
    value=candidate(row);
    for(let detail=row.nextElementSibling;!value&&detail;detail=detail.nextElementSibling){
     if(detail.matches('.entry')||detail.querySelector('[role="rowheader"] a[title^="ExtensionInstall"]'))break;
     if(detail.matches('[role="row"]')&&names.has(detail.querySelector('[role="rowheader"]')?.textContent.trim()))break;
     value=candidate(detail);
    }
    if(!value){
     const toggle=cells[5].querySelector('button[aria-label="Show more for '+name+'"]');
     if(toggle)toggle.click();
    }
   }
   rows.push({name,value,source:cells[1].textContent.trim(),scope:cells[2].textContent.trim(),level:cells[3].textContent.trim(),status:cells[4].textContent.trim()});
  }
  for(const el of root.querySelectorAll('*'))if(el.shadowRoot)visit(el.shadowRoot);
 }
 visit(doc);
 return rows;
}
async function effectiveRows(page){return page.evaluate(readPolicyRows);}
function matchesPolicy(rows,name,expected){
 const selected=rows.filter(row=>row.name===name);
 if(selected.length!==1)return false;
 const row=selected[0];
 return row.source==='Platform'&&row.scope==='Current user'&&row.level==='Mandatory'&&row.status==='OK'&&Array.isArray(row.value)&&row.value.length===expected.length&&expected.every(x=>row.value.includes(x));
}
const ready=rows=>matchesPolicy(rows,'ExtensionInstallSources',expectedSources)&&matchesPolicy(rows,'ExtensionInstallAllowlist',[id]);
async function snapshot(page,name){
 const rows=await effectiveRows(page);
 await writeFile(join(evidence,name+'.json'),JSON.stringify(rows,null,2));
 await writeFile(join(evidence,name+'.html'),await page.content());
 await page.screenshot({path:join(evidence,name+'.png')}).catch(()=>{});
 return rows;
}
async function waitPolicy(page){
 const deadline=Date.now()+3000;
 let rows;
 do{
  rows=await effectiveRows(page);
  if(ready(rows))return rows;
  await sleep(500);
 }while(Date.now()<deadline);
 // Keep the actual acceptance strict. A later diagnostic cannot pass it.
 await snapshot(page,'at-deadline');
 throw Error('Live '+target.name+' policy refresh not confirmed at authorization completion: '+JSON.stringify(rows));
}
async function diagnose(page){
 // Never turn a failed production-script execution into a successful check.
 try{
  await snapshot(page,'original-after-failure');
  let index=0;
  for(const p of context.pages())if(p!==page&&p.url().startsWith(policyUrl)){
   await snapshot(p,'temporary-policy-after-failure-'+(++index));
  }
  const fresh=await context.newPage();
  try{
   await fresh.goto(policyUrl+'/');
   await fresh.getByRole('button',{name:/reload policies/i}).waitFor({timeout:10000});
   console.log('Fresh policy view (no manual refresh):',JSON.stringify(await snapshot(fresh,'fresh-policy-view')));
  }finally{await fresh.close();}
 }catch(error){console.log('Diagnostic snapshot failed:',error.message);}
}
async function download(route,name){
 const r=await crxInstallRelease(new Request('https://swordlab.dev/api/products/orna/install/crx'+(kind==='chrome'?'/chrome':'')+'/windows/'+route),env,{initialDownload:kind==='chrome'});
 assert.equal(r.status,200);
 await writeFile(join(dir,name),await r.text());
}
async function run(name,expected){
 const r=await runAuthorizationProcess('cmd.exe',['/d','/c',name],{cwd:dir,timeout:90000});
 console.log(r.stdout,r.stderr);
 await writeFile(join(evidence,name+'-'+expected+'.txt'),String(r.stdout??'')+'\n'+String(r.stderr??''));
 assert.ifError(r.error);
 assert.equal(r.status,expected);
 assert.doesNotMatch(String(r.stdout)+String(r.stderr),/Press any key|FullyQualifiedErrorId|CategoryInfo\s*:/i,'no blocking pause or raw PowerShell stack');
 return r.stdout;
}
// Research only: the published authorization command is unchanged. Use
// the exact registry writer without its UI refresh, and observe a policy tab
// opened by CI BEFORE the experiment. Never click Reload Policies.
const probe=process.env.ORNA_SILENT_REFRESH_PROBE;
const probeModes=['registry-only','gpupdate','refresh-policy-ex','native-switch','native-switch-no-window','registry-existing-parent'];
async function silentRefreshProbe(mode){
 assert.ok(probeModes.includes(mode),'unknown silent refresh probe');
 const rootExisted=!missing(root);
 if(mode==='registry-existing-parent'&& !rootExisted)assert.equal(reg('add',root,'/f').status,0);
 const parentAtStartup=!missing(root);
 try{
  await launchEdge();
  const policy=await context.newPage();
  await policy.goto(policyUrl+'/');
  await policy.getByRole('button',{name:/reload policies/i}).waitFor({timeout:15000});
  const before=await snapshot(policy,'probe-before');
  assert.ok(!before.some(row=>['ExtensionInstallSources','ExtensionInstallAllowlist'].includes(row.name)));
  // Keep the normal installation tab active, with the observer in background.
  const install=await context.newPage();
  await install.goto('about:blank');
  await install.bringToFront();
  const originalPid=browserProcessId(), originalPages=new Set(context.pages());
  const created=[],newTargets=[];
  const observer=await browser.newBrowserCDPSession();
  await observer.send('Target.setDiscoverTargets',{discover:true});
  const initialTargets=new Set((await observer.send('Target.getTargets')).targetInfos.map(t=>t.targetId));
  const started=Date.now();
  observer.on('Target.targetCreated',({targetInfo:t})=>{
   if(t.type==='page'&&!initialTargets.has(t.targetId))newTargets.push({id:t.targetId,url:t.url,elapsedMs:Date.now()-started});
  });
  context.on('page',page=>{const record={url:page.url(),elapsedMs:Date.now()-started};created.push(record);page.on('framenavigated',frame=>{if(frame===page.mainFrame())record.url=frame.url();});});
  const writer=windowsAuthorizationCommands({id,account,browser:kind}).apply;
  const write=await runAuthorizationProcess('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-Command',writer],{timeout:20000});
  assert.ifError(write.error);assert.equal(write.status,0,write.stderr);
  assert.ok(!missing(sources)&&!missing(allow));
  // Capture the state immediately after writing, before the candidate.
  const afterWrite=await effectiveRows(policy);
  let invocation=null;
  if(mode==='gpupdate'){
   invocation=await runAuthorizationProcess('gpupdate.exe',['/target:user','/force','/wait:30'],{timeout:40000});
  }else if(mode==='refresh-policy-ex'){
   const cmd=`Add-Type -TypeDefinition 'using System.Runtime.InteropServices; public static class OrnaPolicy { [DllImport("userenv.dll", SetLastError=true)] public static extern bool RefreshPolicyEx(bool machine, uint options); }'; if(-not [OrnaPolicy]::RefreshPolicyEx($false,1)){throw [ComponentModel.Win32Exception]::new([Runtime.InteropServices.Marshal]::GetLastWin32Error())}; Write-Output 'RefreshPolicyEx returned true'`;
   invocation=await runAuthorizationProcess('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-Command',cmd],{timeout:30000});
  }else if(mode.startsWith('native-switch')){
   // Direct argv, exact profile directory, no PowerShell quoting or shell.
   const args=['--user-data-dir='+profileDir,'--refresh-platform-policy'];
   if(mode==='native-switch-no-window')args.push('--no-startup-window');
   invocation=await runAuthorizationProcess(edgeExecutable,args,{timeout:25000});
  }
  const deadline=Date.now()+30000;
  let rows,policyReadyAt=null;
  do{
   rows=await effectiveRows(policy);
   if(ready(rows)){policyReadyAt=Date.now()-started;break;}
   await sleep(500);
  }while(Date.now()<deadline);
  // Observe late unwanted tabs as well. No production command ever uses CDP.
  await sleep(2000);
  const finalRows=await snapshot(policy,'probe-after');
  const unchanged=browserProcessId()===originalPid&&context.pages().length===originalPages.size&&[...originalPages].every(p=>!p.isClosed());
  const verdict=qualifySilentRefresh({policyReady:ready(finalRows),sameProcessAndTabs:unchanged,newPages:created,newTargets,invocation,alreadyReady:ready(afterWrite)});
  const {qualified}=verdict;
  const result={mode,edgeVersion:browser.version(),parentAtStartup,afterWrite,invocation:invocation&&{status:invocation.status,stdout:invocation.stdout,stderr:invocation.stderr,error:invocation.error?.message},policyReadyAt,rows:finalRows,newPages:created,newTargets,sameProcessAndTabs:unchanged,...verdict};
  await observer.detach();
  await writeFile(join(evidence,'probe-result.json'),JSON.stringify(result,null,2));
  console.log('SILENT_REFRESH_RESULT',JSON.stringify(result));
  if(process.env.GITHUB_STEP_SUMMARY)await appendFile(process.env.GITHUB_STEP_SUMMARY,'### '+mode+'\n\n'+(qualified?'Candidate qualifies':'Candidate does NOT qualify')+'\n\n- Parent existed at startup: '+parentAtStartup+'\n- Policy ready in ms: '+(policyReadyAt??'not observed')+'\n- Newly created pages: '+created.length+'\n- Original process and tabs preserved: '+unchanged+'\n\n');
  // A completed negative experiment is evidence, not a production approval.
 }finally{
  if(child)await stopEdge();
  for(const k of [sources,allow])if(!missing(k))execFileSync('reg.exe',['delete',k,'/f'],{stdio:'ignore'});
  // Only remove the empty parent we created on this disposable runner.
  if(!rootExisted&&!missing(root)){
   const r=reg('query',root);
   if(r.status===0&&r.stdout.trim()=== root.replace(/^HKCU/,'HKEY_CURRENT_USER'))reg('delete',root,'/f');
  }
  await rm(dir,{recursive:true,force:true});
 }
}
if(probe){
 await silentRefreshProbe(probe);
}else{
try{
 await download('authorize.cmd','authorize.cmd');await download('remove.cmd','remove.cmd');
 // A real branded Edge instance must be running before the registry changes.
 await launchEdge();
 const policy=await context.newPage();
 await policy.goto(policyUrl+'/');
 const reload=policy.getByRole('button',{name:/reload policies/i});
 await reload.waitFor({timeout:15000});
 const before=await snapshot(policy,'before-authorization');
 assert.ok(!matchesPolicy(before,'ExtensionInstallAllowlist',[id]),'authorization must start absent');
 console.log('Before authorization',JSON.stringify(before));
 const originalPid=browserProcessId();
 // The original policy tab is a read-only CI observer. The installation
 // tab remains active; the authorization script may not open any page.
 const install=await context.newPage();
 await install.route('https://swordlab.dev/products/orna/download/',r=>r.fulfill({contentType:'text/html',body:'<!doctype html><title>Install Orna</title><h1>Install Orna</h1>'}));
 await install.goto('https://swordlab.dev/products/orna/download/');
 await install.bringToFront();
 const beforePages=context.pages().length;
 const originalPages=new Set(context.pages());
 const observer=await browser.newBrowserCDPSession();
 await observer.send('Target.setDiscoverTargets',{discover:true});
 const initialTargets=new Set((await observer.send('Target.getTargets')).targetInfos.map(t=>t.targetId));
 const newTargets=[],newPages=[];
 observer.on('Target.targetCreated',({targetInfo:t})=>{if(t.type==='page'&&!initialTargets.has(t.targetId))newTargets.push({id:t.targetId,url:t.url});});
 context.on('page',p=>newPages.push(p.url()));
 const started=Date.now();
 let output;
 try{output=await run('authorize.cmd',0);}catch(error){await diagnose(policy);throw error;}
 console.log('Authorization script elapsed ms',Date.now()-started);
 await writeFile(join(evidence,'authorization-output.txt'),output);
 assert.match(output,/Refreshing browser authorization/);
 if(!new RegExp(target.name+' silent refresh requested').test(output)||/Automatic browser refresh was not confirmed/.test(output)){
  const state=await runAuthorizationProcess('powershell.exe',['-NoLogo','-NoProfile','-NonInteractive','-Command',"Get-CimInstance Win32_Process | Where-Object {$_.Name -eq '"+target.application.at(-1)+"' -and $_.ProcessId -eq "+originalPid+"} | Select-Object ProcessId,SessionId,ExecutablePath,CommandLine | ConvertTo-Json -Compress"],{timeout:15000});
  await writeFile(join(evidence,'existing-edge.json'),state.stdout+'\n'+state.stderr);
  const beforeControl=await snapshot(policy,'before-direct-control');
  const direct=await runAuthorizationProcess(edgeExecutable,['--user-data-dir='+profileDir,'--refresh-platform-policy','--no-startup-window'],{timeout:25000});
  await sleep(3000);
  const afterControl=await snapshot(policy,'after-direct-control');
  const control={profileDir,status:direct.status,stdout:direct.stdout,stderr:direct.stderr,beforeControl,afterControl,newTargets,newPages};
  await writeFile(join(evidence,'direct-control.json'),JSON.stringify(control,null,2));
  console.log('Same-run direct argv control (diagnostic only):',JSON.stringify(control));
 }
 assert.match(output,new RegExp(target.name+' silent refresh requested'));
 assert.doesNotMatch(output,/Automatic browser refresh was not confirmed/);
 assert.match(output,/Orna authorization complete/);
 const s=reg('query',sources),a=reg('query',allow);
 assert.equal(s.status,0);assert.equal(a.status,0);
 for(const source of ['https://swordlab.dev/products/orna/download/*','https://assets.swordlab.dev/orna/crx/releases/*','https://'+account+'.r2.cloudflarestorage.com/swordlab-downloads/orna/crx/releases/*'])assert.ok(s.stdout.includes(source));
 assert.ok(a.stdout.includes(id));
 await writeFile(join(evidence,'registry.json'),JSON.stringify({sources:s.stdout,allowlist:a.stdout},null,2));
 // The observer never clicks Reload policies or restarts the browser.
 let effective;
 try{effective=await waitPolicy(policy);}catch(error){await diagnose(policy);throw error;}
 await snapshot(policy,'effective-policy');
 assert.ok(!policy.isClosed());
 assert.equal(browserProcessId(),originalPid,'authorization must not restart or replace '+target.name);
 assert.equal(context.pages().length,beforePages,'refresh must not open additional browser tabs');
 assert.deepEqual(newTargets,[],'no transient page targets');
 assert.deepEqual(newPages,[],'no transient pages');
 for(const p of originalPages)assert.ok(!p.isClosed());
 assert.match(await run('authorize.cmd',0),new RegExp(target.name+' silent refresh requested'));
 assert.deepEqual(newTargets,[],'repeat authorization must not open any page');
 assert.deepEqual(newPages,[]);
 assert.equal(browserProcessId(),originalPid);
 assert.ok(ready(await effectiveRows(policy)));
 await writeFile(join(evidence,'silent-acceptance.json'),JSON.stringify({pid:originalPid,rows:effective,newTargets,newPages,repeat:true},null,2));
 console.log('Live '+target.name+' policy refresh confirmed without restart:',JSON.stringify(effective));
 // Fault injection: reproduce a native refresh refusal at the exact
 // refresh boundary. The full, unmodified download must already have passed
 // live Edge acceptance above. This exercises CMD's real recovery/exit path.
 const original=await readFile(join(dir,'authorize.cmd'),'utf8');
 const refresh=windowsAuthorizationCommands({id,account,browser:kind}).refresh;
 assert.ok(original.includes(refresh));
 await writeFile(join(dir,'authorize-refresh-denied.cmd'),original.replace(refresh,"& { [Console]::Error.WriteLine('Injected native refresh refusal.'); exit 1 }"));
 const fallback=await run('authorize-refresh-denied.cmd',0);
 assert.match(fallback,/Authorization saved. Automatic browser refresh was not confirmed/);
 assert.match(fallback,/If installation fails, select Try again/);
 assert.doesNotMatch(fallback,/Orna authorization complete/);
 assert.equal(reg('query',sources).stdout,s.stdout);
 assert.equal(reg('query',allow).stdout,a.stdout);
 assert.equal(browserProcessId(),originalPid);
 assert.equal(context.pages().length,beforePages);
 console.log('Native refresh refusal recovery exits without input, preserves authorization, and does not report refresh success.');
 await observer.detach();
 await stopEdge();
 assert.match(await run('authorize.cmd',0),new RegExp('No running '+target.name+' instance')); // Idempotent, no browser launch.
 assert.equal(reg('query',sources).stdout,s.stdout);
 assert.equal(reg('query',allow).stdout,a.stdout);
 assert.match(await run('remove.cmd',0),/Orna authorization removed/);
 assert.ok(missing(sources)&&missing(allow));
 // A foreign value must stop the entire operation before any writes.
 assert.equal(reg('add',allow,'/v','1','/t','REG_SZ','/d','foreign-policy','/f').status,0);
 await run('authorize.cmd',1);
 assert.ok(missing(sources));
 assert.match(reg('query',allow).stdout,/foreign-policy/);
 await run('remove.cmd',1);
 assert.match(reg('query',allow).stdout,/foreign-policy/);
 assert.equal(reg('delete',allow,'/f').status,0);
 console.log('Actual generated authorization files passed Windows execution, repeat, conflict protection, and removal.');
}finally{
 if(child)await stopEdge().catch(()=>{});
 // Keys were verified absent on this disposable runner before this test.
 for(const k of [sources,allow])if(!missing(k))execFileSync('reg.exe',['delete',k,'/f'],{stdio:'ignore'});
 await rm(dir,{recursive:true,force:true});
}

}
