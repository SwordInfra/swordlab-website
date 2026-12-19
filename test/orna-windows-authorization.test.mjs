import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {detectCrxPlatform,detectCrxBrowser,windowsAuthorizationCommands,windowsAuthorizationFile,readWindowsAuthorization} from '../public/assets/orna-crx-install.js';
import {crxInstallRelease} from '../src/products/orna/crx-install.mjs';
import {downloadEnv,downloadObject} from './fixtures/download-signing.mjs';
const id='a'.repeat(32),account='b'.repeat(32),version='0.0.58',url='https://assets.swordlab.dev/orna/crx/releases/'+'c'.repeat(64)+'/Orna-'+version+'.crx';
const xml='<?xml version="1.0" encoding="UTF-8"?><gupdate xmlns="http://www.google.com/update2/response" protocol="2.0"><app appid="'+id+'"><updatecheck codebase="'+url+'" version="'+version+'"/></app></gupdate>';
test('desktop OS detection rejects mobile, Linux and unknown devices',()=>{
 for(const [ua,platform,browser] of [
  ['Mozilla (Windows NT 10.0; Win64; x64) Edg/158','windows','edge'],
  ['Mozilla (Macintosh; Intel Mac OS X) Edg/158','macos','edge'],
  ['Mozilla (Windows NT 10.0) Chrome/158','windows','chrome'],
  ['Mozilla (X11; Linux x86_64) Edg/158',null,null],
  ['Mozilla (Linux; Android 15) EdgA/158',null,null],
  ['Mozilla (Macintosh) Mobile EdgiOS/158',null,null],
  ['unknown Edg/158',null,null]
 ]){assert.equal(detectCrxPlatform(ua),platform,ua);assert.equal(detectCrxBrowser(ua),browser,ua);}
 assert.equal(detectCrxPlatform('Mozilla (Macintosh) Edg/158',{maxTouchPoints:5}),null);
 assert.equal(detectCrxPlatform('Mozilla (Windows NT 10.0) Edg/158',{userAgentData:{platform:'Android',mobile:true}}),null);
});
test('Windows authorization only constructs narrow current-user policy commands from pinned metadata',()=>{
 const commands=windowsAuthorizationCommands({id,account});
 for(const value of [commands.apply,commands.remove]){
  assert.equal(value.includes('\n'),false,'pasteable single command');
  assert.match(value,/CurrentUser/);
  assert.match(value,/ExtensionInstallSources/);
  assert.match(value,/ExtensionInstallAllowlist/);
  assert.ok(value.includes(id));
  for(const source of ['https://swordlab.dev/products/orna/download/*','https://assets.swordlab.dev/orna/crx/releases/*','https://'+account+'.r2.cloudflarestorage.com/swordlab-downloads/orna/crx/releases/*'])assert.ok(value.includes(source));
  assert.doesNotMatch(value,/Set-ExecutionPolicy|ExecutionPolicy Bypass|ExtensionInstallForcelist[^']*=[^;]|Invoke-WebRequest|Invoke-Expression/);
 }
 assert.match(commands.apply,/conflicting/i);assert.match(commands.remove,/DeleteSubKey/);
 for(const bad of [{id:'evil;echo hi',account},{id,account:"a';whoami"},{id,account:'wrong'}])assert.throws(()=>windowsAuthorizationCommands(bad));
});
test('Windows release authorization does not depend on macOS profile and returns pinned public fields',async()=>{
 const seen=[];
 const env={...downloadEnv,ORNA_DOWNLOADS_R2_ACCOUNT_ID:account,ORNA_CRX_EXTENSION_ID:id,DOWNLOADS:{
  get:async key=>{assert.equal(key,'orna/crx/update.xml');return {size:xml.length,text:async()=>xml};},
  head:async key=>{seen.push(key);return key.endsWith('.mobileconfig')?null:downloadObject(key);}
 }};
 const base='https://swordlab.dev/api/products/orna/install/crx';
 const res=await crxInstallRelease(new Request(base+'/windows'),env);
 assert.equal(res.status,200);assert.deepEqual(await res.json(),{id,version,url,account});
 assert.equal(res.headers.get('cache-control'),'no-store');
 assert.deepEqual(seen,[url.slice('https://assets.swordlab.dev/'.length)]);
 assert.equal((await crxInstallRelease(new Request(base),env)).status,503);
 assert.equal((await crxInstallRelease(new Request(base+'/windows'),{...env,ORNA_DOWNLOADS_R2_ACCOUNT_ID:'bad'})).status,503);
 assert.equal((await crxInstallRelease(new Request(base+'/windows',{method:'POST'}),env)).status,405);
});

test('Windows attachment routes serve only generated authorization files',async()=>{
 const env={...downloadEnv,ORNA_DOWNLOADS_R2_ACCOUNT_ID:account,ORNA_CRX_EXTENSION_ID:id,DOWNLOADS:{
  get:async()=>({size:xml.length,text:async()=>xml}),head:async key=>downloadObject(key)
 }};
 const base='https://swordlab.dev/api/products/orna/install/crx/windows/';
 for(const [route,name,action] of [['authorize.cmd','Orna-authorize.cmd','apply'],['remove.cmd','Orna-remove-authorization.cmd','remove']]){
  const res=await crxInstallRelease(new Request(base+route),env);
  assert.equal(res.status,200);assert.equal(res.headers.get('content-disposition'),'attachment; filename="'+name+'"');
  assert.equal(res.headers.get('content-type'),'application/octet-stream');
  const body=await res.text();assert.ok(body.includes(windowsAuthorizationCommands({id,account})[action]));
  assert.match(body,/powershell\.exe"? -NoLogo -NoProfile -NonInteractive -Command/);
  assert.doesNotMatch(body,/ExecutionPolicy Bypass|EncodedCommand|Invoke-WebRequest|https?:\/\/[^\s]+\.exe/);
  assert.ok(body.split('\r\n').every(line=>line.length<8191),'CMD per-line command length limit');
  assert.equal((await crxInstallRelease(new Request(base+route,{method:'POST'}),env)).status,405);
 }
 assert.equal((await crxInstallRelease(new Request(base+'unrecognized.cmd'),env)).status,404);
});


test('Windows authorization download rejects HTTP errors, HTML, wrong filename and altered script',async()=>{
 const metadata={id,account};
 const body=windowsAuthorizationFile(metadata,'apply');
 const headers={'Content-Type':'application/octet-stream','Content-Disposition':'attachment; filename="Orna-authorize.cmd"'};
 assert.equal(await readWindowsAuthorization(new Response(body,{headers}),metadata,'apply'),body);
 for(const response of [
  new Response(body,{headers,status:503}),
  new Response(body,{headers:{...headers,'Content-Type':'text/html'}}),
  new Response(body,{headers:{...headers,'Content-Disposition':'attachment; filename="wrong.cmd"'}}),
  new Response('<html>Not found</html>',{headers}),
  new Response(body+'echo unexpected\r\n',{headers}),
  new Response(windowsAuthorizationFile({id:'d'.repeat(32),account},'apply'),{headers})
 ])await assert.rejects(()=>readWindowsAuthorization(response,metadata,'apply'));
});


test('Windows authorization sends a native silent refresh to current-user Edge instances',()=>{
 const {apply,verify,refresh}=windowsAuthorizationCommands({id,account});
 const body=windowsAuthorizationFile({id,account},'apply');
 const lines=body.split('\r\n');
 assert.ok(lines.findIndex(line=>line.includes(apply))<lines.findIndex(line=>line.includes(refresh)));
 assert.ok(lines.findIndex(line=>line.includes(refresh))<lines.findIndex(line=>line.includes(verify)));
 assert.ok(/^[\x00-\x7f]*$/.test(body));
 assert.match(refresh,/Get-CimInstance Win32_Process/);
 assert.match(refresh,/GetOwnerSid/);
 assert.match(refresh,/CommandLineToArgvW/);
 assert.match(refresh,/--refresh-platform-policy/);
 assert.match(refresh,/--no-startup-window/);
 assert.match(refresh,/--user-data-dir/);
 assert.match(refresh,/UseShellExecute=\$false/);
 assert.match(refresh,/CreateNoWindow=\$false/);
 assert.match(refresh,/WaitForExit\(20000\)/);
 assert.match(refresh,/Start-Sleep -Seconds 6/);
 assert.match(verify,/Exact.*policy/);
 assert.doesNotMatch(body,/UIAutomation|SendKeys|AppActivate|GetForegroundWindow|InvokePattern|WindowPattern|edge:\/\/policy|gpupdate|Stop-Process|Restart-Computer|--remote-debugging|ExecutionPolicy Bypass/);
 assert.doesNotMatch(windowsAuthorizationFile({id,account},'remove'),/--refresh-platform-policy/);
});
test('native refresh acceptance uses a normally launched desktop Edge and preserves process identity',()=>{
 const harness=readFileSync(new URL('../scripts/windows-authorization-test.mjs',import.meta.url),'utf8');
 assert.match(harness,/child=spawn\(executable,/);
 assert.match(harness,/chromium.connectOverCDP/);
 assert.match(harness,/const originalPid=browserProcessId\(\)/);
 assert.match(harness,/assert.equal\(browserProcessId\(\),originalPid/);
 assert.doesNotMatch(harness,/launchPersistentContext|await reload.click\(/);
});

test('Windows authorization execution never blocks the live CDP event loop',async()=>{
 const {runAuthorizationProcess}=await import('../scripts/authorization-process.mjs');
 const started=Date.now();
 let ticked=false;
 const timer=setTimeout(()=>{ticked=true;},20);
 try{
  const result=await runAuthorizationProcess(process.execPath,['-e',"setTimeout(()=>console.log('done'),150)"],{timeout:3000});
  assert.equal(result.status,0);
  assert.match(result.stdout,/done/);
  assert.ok(ticked,'browser event loop must run while the subprocess is active');
  assert.ok(Date.now()-started>=100);
 }finally{clearTimeout(timer);}
 const harness=readFileSync(new URL('../scripts/windows-authorization-test.mjs',import.meta.url),'utf8');
 assert.match(harness,/await runAuthorizationProcess\('cmd\.exe'/);
 assert.doesNotMatch(harness,/spawnSync\('cmd\.exe'/);
});

test('authorization and removal never wait indefinitely for console input',()=>{
 for(const action of ['apply','remove']){
  const body=windowsAuthorizationFile({id,account},action);
  assert.doesNotMatch(body,/^\s*pause\b/im);
  assert.match(body,/exit \/b 1/);
  assert.match(body,/exit \/b 0/);
  assert.match(body,/catch \{ \[Console\]::Error.WriteLine\(\$_.Exception.Message\); exit 1 \}/);
 }
 const apply=windowsAuthorizationFile({id,account},'apply');
 assert.match(apply,/Authorization saved. Automatic browser refresh was not confirmed/);
 assert.match(apply,/If installation fails, select Try again/);
 assert.match(apply,/if errorlevel 1 goto refresh_unconfirmed/);
 const fallback=apply.split(':refresh_unconfirmed\r\n')[1];
 assert.ok(fallback.includes(windowsAuthorizationCommands({id,account}).verify));
 assert.match(fallback,/exit \/b 0/);
 assert.doesNotMatch(fallback,/echo Orna authorization complete/);
});
test('silent refresh never launches a browser when none is running and handles failure without false confirmation',()=>{
 const {refresh}=windowsAuthorizationCommands({id,account});
 assert.match(refresh,/if\(\$instances.Count -eq 0\).*return/);
 assert.match(refresh,/Get-Process -Id/);
 assert.match(refresh,/ExitCode -notin @\(0,24\)/);
 assert.doesNotMatch(refresh,/Edge authorization values confirmed/);
});

test('native handoff preserves the exact data-directory spelling used by the running browser',()=>{
 const {refresh}=windowsAuthorizationCommands({id,account});
 assert.doesNotMatch(refresh,/GetFullPath|GetLongPathName|Resolve-Path/);
 assert.match(refresh,/\$dir=\$dirs\[0\]\.Substring\(16\)/);
 assert.match(refresh,/\$info\.Arguments=\$q\+'--user-data-dir='/);
 assert.match(refresh,/CreateNoWindow=\$false/);
 assert.match(refresh,/Edge refresh handoff PID/);
});

test('default-profile acceptance prepares policy observers after startup and ignores web-page tab controls',()=>{
 const harness=readFileSync(new URL('../scripts/windows-default-profile-test.mjs',import.meta.url),'utf8');
 assert.match(harness,/function IsBrowserTab/);
 assert.match(harness,/RawViewWalker/);
 assert.match(harness,/ControlType -eq \$ct::Document/);
 assert.match(harness,/await preparePolicyObserver/);
 assert.match(harness,/--profile-directory=Default/);
 assert.match(harness,/--profile-directory=Profile 1/);
 assert.doesNotMatch(harness,/--remote-debugging-port|--user-data-dir=/);
});

test('default profile test navigates explicitly before authorization without invoking policy reload',()=>{
 const harness=readFileSync(new URL('../scripts/windows-default-profile-test.mjs',import.meta.url),'utf8');
 assert.match(harness,/async function navigateObserver/);
 assert.match(harness,/GetForegroundWindow/);
 assert.match(harness,/SendKeys\('edge:\/\/policy\/'\)/);
 assert.match(harness,/await navigateObserver\(/);
 assert.doesNotMatch(harness,/InvokePattern|reload\.click|--refresh-platform-policy/);
 const {refresh}=windowsAuthorizationCommands({id,account});
 assert.doesNotMatch(refresh,/SendKeys|UIAutomation|GetForegroundWindow/);
});

test('Chrome authorization is restricted to its own policy and executable, with exact removal and no arbitrary browser',()=>{
 const meta={id,account,browser:'chrome'},commands=windowsAuthorizationCommands(meta);
 for(const command of [commands.apply,commands.remove,commands.verify]){
  assert.ok(command.includes('SOFTWARE\\Policies\\Google\\Chrome'));
  assert.doesNotMatch(command,/Microsoft\\Edge/);
 }
 assert.ok(commands.refresh.includes('Google\\Chrome\\Application\\chrome.exe'));
 assert.match(commands.refresh,/'chrome.exe'/);
 assert.doesNotMatch(commands.refresh,/msedge.exe/);
 assert.match(commands.refresh,/--refresh-platform-policy/);
 assert.ok(windowsAuthorizationFile(meta,'apply').split('\r\n').every(line=>line.length<8191));
 assert.throws(()=>windowsAuthorizationCommands({...meta,browser:"other';echo"}));
});

test('Chrome Windows authorization shares the release identity but never requires a macOS profile',async()=>{
 const env={...downloadEnv,ORNA_DOWNLOADS_R2_ACCOUNT_ID:account,ORNA_CRX_EXTENSION_ID:id,DOWNLOADS:{
  get:async()=>({size:xml.length,text:async()=>xml}),head:async key=>key.endsWith('.mobileconfig')?null:downloadObject(key)
 }};
 const base='https://swordlab.dev/api/products/orna/install/crx/chrome/windows';
 const metadata=await crxInstallRelease(new Request(base),env,{initialDownload:true});
 assert.equal(metadata.status,200);
 const release=await metadata.json();
 assert.deepEqual(release,{id,version,url,account,browser:'chrome',install_url:'/products/orna/download/chrome/package.crx'});
 const response=await crxInstallRelease(new Request(base+'/authorize.cmd'),env,{initialDownload:true});
 assert.equal(response.status,200);
 assert.equal(await readWindowsAuthorization(response,release,'apply'),windowsAuthorizationFile(release,'apply'));
 const remove=await crxInstallRelease(new Request(base+'/remove.cmd'),env);
 assert.equal(remove.status,200);
 assert.ok((await remove.text()).includes(windowsAuthorizationCommands(release).remove));
});

test('Windows CI executes the actual website authorization files in both branded browsers',()=>{
 const workflow=readFileSync(new URL('../.github/workflows/windows-authorization.yml',import.meta.url),'utf8');
 const harness=readFileSync(new URL('../scripts/windows-authorization-test.mjs',import.meta.url),'utf8');
 assert.match(workflow,/browser: \[edge, chrome\]/);
 assert.match(workflow,/ORNA_AUTH_BROWSER: \$\{\{ matrix.browser \}\}/);
 assert.match(harness,/process.env.ORNA_AUTH_BROWSER/);
 assert.match(harness,/Google.*Chrome.*chrome.exe/);
 assert.match(harness,/kind==='chrome'\?'\/chrome':''/);
});
