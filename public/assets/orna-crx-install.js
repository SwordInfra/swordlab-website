import {setCopy} from './site-copy.mjs';
const BASE='https://assets.swordlab.dev/orna/crx/';
const RELEASE_ENDPOINT='/api/products/orna/install/crx';
const INITIAL_PACKAGE='/products/orna/download/package.crx';
const installSignIn='/account/?product=orna&view=install';
const activationPage='/products/orna/activate/';
async function installDenial(response){
 if(response.status===401)return installSignIn;
 if(response.status===403){
  try{const data=await response.json();if(data?.error==='orna_activation_required'&&data.schema_version===1)return activationPage;if(data?.error==='reader_not_entitled')return '/console/orna/subscription/';}catch{}
 }
 return null;
}
// Public, stable signing identity; checked against the Worker configuration in CI.
export const ORNA_CRX_ID='hmbfclcffagnfncehlkdmfmiocdnkkge';
const ID=/^[a-p]{32}$/;
const VERSION=/^(0|[1-9]\d{0,4})(\.(0|[1-9]\d{0,4})){2}$/;
const validVersion=v=>typeof v==='string'&&VERSION.test(v)&&v.split('.').every(n=>Number(n)<=65535);
const validId=id=>typeof id==='string'&&ID.test(id);
export function validCrxRelease(r){
 if(!r||!validId(r.id)||!validVersion(r.version)||typeof r.url!=='string')return false;
 const prefix=BASE+'releases/';
 return r.url.startsWith(prefix)&&/^[a-f0-9]{64}$/.test(r.url.slice(prefix.length,prefix.length+64))&&r.url.slice(prefix.length+64)==='/Orna-'+r.version+'.crx';
}
export function parseCrxUpdate(xml,pinnedId){
 if(typeof xml!=='string'||xml.length>4096||!validId(pinnedId))return null;
 const match=/^<\?xml version="1\.0" encoding="UTF-8"\?>\s*<gupdate xmlns="http:\/\/www\.google\.com\/update2\/response" protocol="2\.0"><app appid="([a-p]{32})"><updatecheck codebase="([^"]+)" version="([0-9.]+)"\/><\/app><\/gupdate>\s*$/.exec(xml);
 if(!match||match[1]!==pinnedId)return null;
 const release={id:match[1],url:match[2],version:match[3]};
 return validCrxRelease(release)?release:null;
}
function browserFromUA(ua){
 if(/\b(?:OPR|Vivaldi|YaBrowser|EdgA|EdgiOS|CriOS|SamsungBrowser)\//.test(ua))return null;
 return /\bEdg\//.test(ua)?'edge':/\bChrome\//.test(ua)?'chrome':null;
}
export function validProfileDownload(url,browser){
 if(typeof url!=='string'||!['edge','chrome'].includes(browser))return false;
 try{
  const parsed=new URL(url);
  return parsed.protocol==='https:'&&!parsed.port&&!parsed.username&&!parsed.password&&!parsed.hash&&/^[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/.test(parsed.hostname)&&parsed.pathname==='/swordlab-downloads/orna/crx/profiles/Orna-'+browser+'.mobileconfig'&&/^[a-f0-9]{64}$/.test(parsed.searchParams.get('X-Amz-Signature')||'')&&parsed.searchParams.get('X-Amz-Expires')==='600';
 }catch{return false;}
}
export function detectCrxPlatform(ua,{userAgentData,maxTouchPoints=0}={}){
 if(typeof ua!=='string'||userAgentData?.mobile||/Mobile|Android|iPhone|iPad|iPod|EdgA\/|EdgiOS\//i.test(ua))return null;
 const hinted=userAgentData?.platform;
 if(hinted&&hinted!=='Windows'&&hinted!=='macOS')return null;
 if(/Windows NT/.test(ua)&&(!hinted||hinted==='Windows'))return 'windows';
 if(/Macintosh/.test(ua)&&maxTouchPoints<2&&(!hinted||hinted==='macOS'))return 'macos';
 return null;
}
export function detectCrxBrowser(ua,nav){return detectCrxPlatform(ua,nav)?browserFromUA(ua):null;}
// Generated locally from validated public release data, never arbitrary script text.
// Exact policy values only; no domain enrollment, elevation or execution-policy changes.
export function windowsAuthorizationCommands({id,account,browser='edge'}){
 if(!['edge','chrome'].includes(browser))throw Error('Invalid authorization browser');
 if(!validId(id)||typeof account!=='string'||! /^[a-f0-9]{32}$/.test(account))throw Error('Invalid authorization metadata');
 const target=browser==='chrome'
  ?{registry:'SOFTWARE\\Policies\\Google\\Chrome',exe:'chrome.exe',application:'Google\\Chrome\\Application\\chrome.exe',name:'Chrome'}
  :{registry:'SOFTWARE\\Policies\\Microsoft\\Edge',exe:'msedge.exe',application:'Microsoft\\Edge\\Application\\msedge.exe',name:'Edge'};
 const common=[
  "$ErrorActionPreference='Stop'",
  "$base='"+target.registry+"'",
  "$cu=[Microsoft.Win32.Registry]::CurrentUser",
  "$lm=[Microsoft.Win32.Registry]::LocalMachine",
  "$policy=@{ExtensionInstallSources=@('https://swordlab.dev/products/orna/download/*','https://assets.swordlab.dev/orna/crx/releases/*','https://"+account+".r2.cloudflarestorage.com/swordlab-downloads/orna/crx/releases/*');ExtensionInstallAllowlist=@('"+id+"')}",
  "function Exact($key,$values){if($null -eq $key){return $false};if($key.SubKeyCount -ne 0 -or $key.ValueCount -ne $values.Count){return $false};for($i=0;$i -lt $values.Count;$i++){ $n=[string]($i+1);if($key.GetValue($n) -cne $values[$i] -or $key.GetValueKind($n) -ne [Microsoft.Win32.RegistryValueKind]::String){return $false} };return $true}",
 ];
 const apply=[
  "$pending=@()",
  "foreach($hive in @($lm,$cu)){foreach($name in @('ExtensionSettings','ExtensionInstallBlocklist','ExtensionInstallForcelist')){$key=$hive.OpenSubKey($base+'\\'+$name);if($key){$key.Close();throw 'Existing managed extension policy. Ask your administrator.'};$parent=$hive.OpenSubKey($base);if($parent){$direct=$parent.GetValueNames() -contains $name;$parent.Close();if($direct){throw 'Existing managed extension policy. Ask your administrator.'}}}}",

  "foreach($name in @('ExtensionInstallSources','ExtensionInstallAllowlist')){$path=$base+'\\'+$name;$machine=$lm.OpenSubKey($path);if($machine){$machine.Close();throw 'Existing machine policy. Ask your administrator.'};$parent=$lm.OpenSubKey($base);if($parent){$direct=$parent.GetValueNames() -contains $name;$parent.Close();if($direct){throw 'Conflicting machine policy.'}};$parent=$cu.OpenSubKey($base);if($parent){$direct=$parent.GetValueNames() -contains $name;$parent.Close();if($direct){throw 'Conflicting user policy.'}};$key=$cu.OpenSubKey($path);if($key){try{if(-not (Exact $key $policy[$name])){throw 'Conflicting existing "+target.name+" policy. No changes made.'}}finally{$key.Close()}}else{$pending+=$name}}",
  "$created=@()",
  "try{foreach($name in $pending){$path=$base+'\\'+$name;$existing=$cu.OpenSubKey($path);if($existing){$existing.Close();throw 'Policy changed during authorization.'};$key=$cu.CreateSubKey($path);$created+=$name;try{if($key.ValueCount -ne 0 -or $key.SubKeyCount -ne 0){throw 'Policy changed during authorization.'};for($i=0;$i -lt $policy[$name].Count;$i++){$key.SetValue([string]($i+1),$policy[$name][$i],[Microsoft.Win32.RegistryValueKind]::String)}}finally{$key.Close()}}}catch{foreach($name in $created){$path=$base+'\\'+$name;$key=$cu.OpenSubKey($path);if($key){$safe=$key.SubKeyCount -eq 0;foreach($n in $key.GetValueNames()){$i=0;if(-not [int]::TryParse($n,[ref]$i) -or $i -lt 1 -or $i -gt $policy[$name].Count -or $key.GetValue($n) -cne $policy[$name][$i-1]){$safe=$false}};$key.Close();if($safe){$cu.DeleteSubKey($path,$false)}}};throw}",
 ];
 // Send only the tested Chromium refresh command to the current user's
 // existing Edge browser roots. Never replay arbitrary process arguments.
 // Native argv parsing handles spaces, Unicode and quoted profile paths.
 const refresh=[
  "$q=[string][char]34",
  "$native='using System; using System.Runtime.InteropServices; public static class OrnaArgv { [DllImport(Qshell32.dllQ, CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)] static extern IntPtr CommandLineToArgvW(string s,out int n); [DllImport(Qkernel32.dllQ)] static extern IntPtr LocalFree(IntPtr p); public static string[] Parse(string s){int n; IntPtr p=CommandLineToArgvW(s,out n); if(p==IntPtr.Zero) throw new InvalidOperationException(); try{var a=new string[n]; for(int i=0;i<n;i++)a[i]=Marshal.PtrToStringUni(Marshal.ReadIntPtr(p,i*IntPtr.Size)); return a;}finally{LocalFree(p);}} }'",
  "Add-Type -TypeDefinition ($native.Replace('Q',[string]$q))",
  "$session=(Get-Process -Id $PID).SessionId",
  "$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
  "$paths=@([Environment]::GetFolderPath('ProgramFilesX86'),[Environment]::GetFolderPath('ProgramFiles'),[Environment]::GetFolderPath('LocalApplicationData')) | Where-Object {$_} | ForEach-Object {Join-Path $_ '"+target.application+"'}",
  "$instances=@()",
  "$seen=@{}",
  "foreach($browser in @(Get-CimInstance Win32_Process | Where-Object {$_.Name -eq '"+target.exe+"' -and $_.SessionId -eq $session -and $_.ExecutablePath -in $paths})){if(-not $browser.CommandLine){continue};$argv=[OrnaArgv]::Parse($browser.CommandLine);if(@($argv | Where-Object {$_ -match '^--type(?:=|$)'}).Count){continue};$owner=Invoke-CimMethod -InputObject $browser -MethodName GetOwnerSid;if($owner.ReturnValue -ne 0 -or $owner.Sid -ne $sid){continue};$dirs=@($argv | Where-Object {$_ -match '^--user-data-dir(?:=|$)'});if($dirs.Count -gt 1 -or ($dirs.Count -eq 1 -and $dirs[0] -notmatch '^--user-data-dir=')){throw 'Cannot identify "+target.name+" data directory.'};$dir=$null;if($dirs.Count){$dir=$dirs[0].Substring(16);if($dir -notmatch '^[A-Za-z]:\\\\' -or -not [IO.Directory]::Exists($dir)){throw 'Unsupported "+target.name+" data directory.'};if($dir.EndsWith('\\')){throw 'Unsupported "+target.name+" data directory.'}};$key=$browser.ExecutablePath+'|'+$dir;if(-not $seen.ContainsKey($key)){$seen[$key]=$true;$instances+=@{Pid=$browser.ProcessId;Exe=$browser.ExecutablePath;Dir=$dir}}}",
  "if($instances.Count -eq 0){Write-Host 'No running "+target.name+" instance; policies load at startup.';return}",
  "foreach($instance in $instances){if(-not (Get-Process -Id $instance.Pid -ErrorAction SilentlyContinue)){continue};$info=New-Object System.Diagnostics.ProcessStartInfo;$info.FileName=$instance.Exe;$info.Arguments='--refresh-platform-policy --no-startup-window';if($instance.Dir){$info.Arguments=$q+'--user-data-dir='+$instance.Dir+$q+' '+$info.Arguments};$info.UseShellExecute=$false;$info.CreateNoWindow=$false;$info.RedirectStandardOutput=$true;$info.RedirectStandardError=$true;Write-Host ('"+target.name+" refresh handoff PID '+$instance.Pid+'; explicit data directory: '+[bool]$instance.Dir);$process=[Diagnostics.Process]::Start($info);try{ $stdout=$process.StandardOutput.ReadToEndAsync();$stderr=$process.StandardError.ReadToEndAsync();if(-not $process.WaitForExit(20000)){throw '"+target.name+" refresh command timed out.'};if($process.ExitCode -notin @(0,24)){throw ('"+target.name+" refresh command exit '+$process.ExitCode)};Write-Host ('"+target.name+" silent refresh requested: '+$instance.Pid)}finally{$process.Dispose()}}",
  // The command acknowledges handoff, not policy application. Allow the
  // observed propagation interval; actual installation remains web-verified.
  "Start-Sleep -Seconds 6",
 ];
 const verify=[
  // Confirm registry values still match after the browser's native refresh.
  "foreach($name in @('ExtensionInstallSources','ExtensionInstallAllowlist')){$key=$cu.OpenSubKey($base+'\\'+$name);try{if(-not (Exact $key $policy[$name])){throw 'Authorization changed during policy refresh. Ask your administrator.'}}finally{if($key){$key.Close()}}}",
 ];
 const remove=[
  "foreach($name in @('ExtensionInstallSources','ExtensionInstallAllowlist')){$path=$base+'\\'+$name;$key=$cu.OpenSubKey($path);if($key){try{if(-not (Exact $key $policy[$name])){throw 'Conflicting or changed "+target.name+" policy. No changes made.'}}finally{$key.Close()}}}",
  "foreach($name in @('ExtensionInstallSources','ExtensionInstallAllowlist')){$path=$base+'\\'+$name;$key=$cu.OpenSubKey($path);if($key){$same=Exact $key $policy[$name];$key.Close();if(-not $same){throw 'Policy changed during removal.'};$cu.DeleteSubKey($path,$false)}}",
  "Write-Host 'Orna authorization removed.'",
 ];
 const wrap=parts=>'& { try { '+parts.join('; ')+' } catch { [Console]::Error.WriteLine($_.Exception.Message); exit 1 } }';
 const command=parts=>wrap([...common,...parts]);
 return {apply:command(apply),refresh:wrap([common[0],common[4],...refresh]),verify:command(verify),remove:command(remove)};
}
export function windowsAuthorizationFile(metadata,action){
 if(action!=='apply'&&action!=='remove')throw Error('Invalid authorization action');
 const commands=windowsAuthorizationCommands(metadata);
 const ps=command=>{
  if(/["%\r\n]/.test(command)||command.length>7900)throw Error('Invalid authorization command');
  return '"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoLogo -NoProfile -NonInteractive -Command "'+command+'"';
 };
 const failed=['if errorlevel 1 (','  echo.','  echo Authorization could not be completed. No conflicting policies should be overwritten.','  timeout /t 5 /nobreak >nul 2>nul','  exit /b 1',')'];
 const lines=['@echo off','title Orna authorization - SwordLab','echo SwordLab - Orna','echo.',ps(commands[action]),...failed];
 if(action==='apply')lines.push(
  'echo Refreshing browser authorization...',
  ps(commands.refresh),
  'if errorlevel 1 goto refresh_unconfirmed',
  ps(commands.verify),...failed,
  'echo Orna authorization complete.'
 );
 lines.push('echo.','echo Return to the Orna installation page.','timeout /t 3 /nobreak >nul 2>nul','exit /b 0');
 if(action==='apply')lines.push(
  ':refresh_unconfirmed',
  ps(commands.verify),...failed,
  'echo Authorization saved. Automatic browser refresh was not confirmed.',
  'echo Return to the installation page. If installation fails, select Try again.',
  'timeout /t 5 /nobreak >nul 2>nul','exit /b 0'
 );
 return [...lines,''].join('\r\n');
}
export async function readWindowsAuthorization(response,metadata,action){
 const filename=action==='remove'?'Orna-remove-authorization.cmd':'Orna-authorize.cmd';
 if(!response.ok||response.headers.get('content-type')!=='application/octet-stream'||response.headers.get('content-disposition')!=='attachment; filename="'+filename+'"')throw Error('Authorization download failed');
 const body=await response.text();
 if(body!==windowsAuthorizationFile(metadata,action))throw Error('Unexpected authorization file');
 return body;
}
// The external open message shipped in 0.0.59, Software Update in 0.0.60.
const canOpen=v=>validVersion(v)&&cmp(v,'0.0.59')>=0;
const canUpdate=v=>validVersion(v)&&cmp(v,'0.0.60')>=0;
const canOpenUpdate=v=>validVersion(v)&&cmp(v,'0.0.63')>=0;
const cmp=(a,b)=>{const x=a.split('.').map(Number),y=b.split('.').map(Number);for(let i=0;i<3;i++){if(x[i]!==y[i])return x[i]-y[i];}return 0;};
export function probeInstalledCrx(api,browser,id,{timeout=2500}={}){
 return new Promise(resolve=>{
  if(!['edge','chrome'].includes(browser)||!validId(id)||!api?.runtime?.sendMessage)return resolve({status:'missing'});
  const timer=setTimeout(()=>resolve({status:'missing'}),timeout);
  const finish=result=>{clearTimeout(timer);resolve(result);};
  try{api.runtime.sendMessage(id,{type:'orna-crx-install-status'},reply=>{
   if(api.runtime.lastError||reply?.ready!==true||reply.id!==id||reply.channel!=='crx'||reply.browser!==browser||!validVersion(reply.version))return finish({status:'missing'});
   finish({status:'installed',version:reply.version});
  });}catch{finish({status:'missing'});}
 });
}
function compareInstalled(result,release){
 if(result.status!=='installed')return result;
 const order=cmp(result.version,release.version);
 return {status:order===0?'verified':order<0?'outdated':'newer',version:result.version};
}
export async function probeCrx(api,browser,release,options){
 if(!validCrxRelease(release))return {status:'missing'};
 return compareInstalled(await probeInstalledCrx(api,browser,release.id,options),release);
}
// Bound the entire request, including body parsing, even if the fetch stalls.
export async function fetchCrxRelease(fetcher,isWindows,{timeout=5000,onDenied=()=>{},browser='edge'}={}){
 const controller=new AbortController();let timer;
 try{
  return await Promise.race([
   new Promise(resolve=>{timer=setTimeout(()=>{controller.abort();resolve(null);},timeout);}),
   (async()=>{
    const response=await fetcher(RELEASE_ENDPOINT+(browser==='chrome'?'/chrome':'')+(isWindows?'/windows':''),{cache:'no-store',signal:controller.signal});
    if(!response.ok){const destination=await installDenial(response);if(destination)onDenied(destination);return null;}
    const release=await response.json();
    if(!validCrxRelease(release)||release.id!==ORNA_CRX_ID||(browser==='chrome'?release.install_url!=='/products/orna/download/chrome/package.crx':release.install_url!==undefined&&release.install_url!==INITIAL_PACKAGE))return null;
    if(isWindows){if(browser==='chrome'?release.browser!=='chrome':release.browser!==undefined&&release.browser!=='edge')return null;windowsAuthorizationCommands(release);}
    return release;
   })().catch(()=>null),
  ]);
 }finally{clearTimeout(timer);}
}
export function openCrxLibrary(api,browser,id,{timeout=5000,update=false}={}){
 return new Promise(resolve=>{
  if(!['edge','chrome'].includes(browser)||!validId(id)||!api?.runtime?.sendMessage)return resolve(false);
  const timer=setTimeout(()=>resolve(false),timeout);
  const finish=result=>{clearTimeout(timer);resolve(result);};
  try{api.runtime.sendMessage(id,{type:update?'orna-crx-open-update':'orna-crx-open-library'},reply=>{
   finish(!api.runtime.lastError&&reply?.opened===true);
  });}catch{finish(false);}
 });
}
export async function verifyCrxUntil(probe,{attempts=20,pause=()=>new Promise(r=>setTimeout(r,1000)),active=()=>true}={}){
 let observed={status:'missing'};
 for(let n=0;n<attempts;n++){
  if(!active())return {status:'cancelled'};
  const result=await probe();
  if(!active())return {status:'cancelled'};
  if(result.status==='verified'||result.status==='newer')return result;
  if(result.status==='outdated')observed=result;
  if(n+1<attempts)await pause();
 }
 return observed;
}

export async function initCrxInstall(doc=document,win=window){
 const root=doc.querySelector('#crx-install');if(!root)return;
 const by=id=>doc.getElementById(id);
 const ua=win.navigator.userAgent,brand=browserFromUA(ua),platform=detectCrxPlatform(ua,win.navigator),browser=detectCrxBrowser(ua,win.navigator);
 const browserName=brand==='edge'?'Microsoft Edge':brand==='chrome'?'Google Chrome':'Your browser';
 const os=platform==='macos'?'macOS':platform==='windows'?'Windows':/Android/i.test(ua)?'Android':/iPhone|iPad|iPod/i.test(ua)||/Macintosh/.test(ua)&&win.navigator.maxTouchPoints>=2?'iOS / iPadOS':/Linux/i.test(ua)?'Linux':'This device';
 const key='orna-crx-install-v1';
 const isWindows=platform==='windows';
 // Preserve only the pending restart step across a complete browser exit.
 const restartKey='orna-crx-restart-v1',restartMaxAge=24*60*60*1000;
 const isMac=platform==='macos'&&!!browser;
 setCopy(by('crx-policy-continue-label'),isMac?'Continue after restart':'Policies are ready');

 root.dataset.platform=platform||'unsupported';
 let release=null,installedVersion=null,state='loading',generation=0,profileBusy=false,authorizationFrom='download',installReturn='policy';
 setCopy(by('crx-browser-name'),browserName);
 setCopy(by('crx-platform'),os==='macOS'?'macOS · Apple silicon & Intel':os);
 by('crx-detected').hidden=!browser;
 if(brand){by('crx-browser-logo').src='/assets/browser-'+brand+'.svg';by('crx-browser-logo').hidden=false;}else by('crx-generic-browser').hidden=false;
 for(const el of root.querySelectorAll('[data-browser-name]'))setCopy(el,browserName);
 by('crx-profile-name').textContent=isWindows?'Orna-authorize.cmd':'Orna-'+browser+'.mobileconfig';
 setCopy(by('crx-detected'),'✓ Detected');
 if(browser==='chrome'){
  for(const [id,copy] of [
   ['crx-authorize-copy','Allow Chrome to install Orna directly from SwordLab with a one-time authorization.'],
   ['crx-authorize-details','It adds the exact Orna extension ID and SwordLab download sources to Chrome’s current-user policies. It does not force-install extensions, disable browser security, or require device enrollment. Existing conflicting policies are not overwritten. Chrome may show a managed-policy notice.'],
   ['crx-mac-restart','Press Command + Q (⌘Q) to quit Google Chrome completely, then reopen the browser to apply the authorization.'],
   ['crx-windows-policy','Chrome must load the new authorization before installing Orna.'],
   ['crx-windows-policy-tab','Paste the address above into a new Chrome tab.'],
   ['crx-mac-error','Make sure the Orna profile is installed, then quit and reopen Chrome.'],
   ['crx-windows-error','Make sure the authorization file completed successfully and reload policies in Chrome.'],
   ['crx-update-legacy','Chrome updates Orna automatically. Do not uninstall Orna.']
  ])setCopy(by(id),copy);
  by('crx-instruction-profile').textContent='Orna-chrome.mobileconfig';
  by('crx-policy-address').textContent='chrome://policy';
 }
 const persist=()=>{
  const saved=release&&['approve','policy','install','verify'].includes(state)?{state,browser,platform,id:release.id,version:release.version,authorizationFrom,installReturn,policyConfirmed:state==='install'||state==='verify'}:null;
  try{
   if(saved)win.sessionStorage.setItem(key,JSON.stringify(saved));
   else win.sessionStorage.removeItem(key);
  }catch{}
  if(isMac)try{
   if(saved&&state==='policy')win.localStorage.setItem(restartKey,JSON.stringify({...saved,savedAt:Date.now()}));
   else if(state!=='unavailable')win.localStorage.removeItem(restartKey);
  }catch{}
 };
 function show(next,{focus=true}={}){
  // Windows uses the authorization command's automatic refresh on the normal
  // route; macOS restarts Edge to load the installed profile.
  if(next==='policy'&&(state==='download'||state==='approve')){
   authorizationFrom=state;
   if(isWindows)next='install';
  }
  if(next==='install'){
   if(state==='download'||state==='approve'){authorizationFrom=state;installReturn='authorization';}
   else if(state==='policy')installReturn='policy';
  }
  state=next;generation++;
  const link=by('crx-install-link');
  if(state==='install'&&release)link.href=release.install_url||release.url;
  // Keep the href until the native link's click default action has run.
  // The hidden verification view rejects further clicks by state.
  else if(state!=='verify')link.removeAttribute('href');
  root.dataset.state=state;
  for(const el of root.querySelectorAll('[data-crx-step]'))el.hidden=el.dataset.crxStep!==state;
  const step=state==='download'||state==='approve'||state==='policy'?1:state==='done'?3:2;
  for(const el of root.querySelectorAll('[data-crx-progress]')){
   const number=Number(el.dataset.crxProgress);el.classList.toggle('complete',number<step);
   el.querySelector('.crx-step-number').textContent=number<step?'✓':number;
   if(number===step)el.setAttribute('aria-current','step');else el.removeAttribute('aria-current');
  }
  by('crx-progress').hidden=['loading','unavailable','unsupported'].includes(state);
  persist();
  if(focus)root.querySelector('[data-crx-step="'+state+'"] h2')?.focus({preventScroll:true});
 }
 function verified(result,{alreadyInstalled=false}={}){
  installedVersion=result.version;
  setCopy(by('crx-installed-version'),'Version {0} · Verified',result.version);
  setCopy(by('crx-done-title'),alreadyInstalled?'Orna is installed':'You’re all set!');
  setCopy(by('crx-get-started-label'),alreadyInstalled?'Open Orna':'Get started');
  by('crx-done-description').hidden=alreadyInstalled;
  by('crx-get-started').hidden=!canOpen(result.version);
  by('crx-done-note').hidden=alreadyInstalled&&canOpen(result.version);
  setCopy(by('crx-done-note'),canOpen(result.version)?'Pin Orna to your toolbar and start reading.':'Open Orna from your browser toolbar.');
  by('crx-installed-update-status').hidden=true;
  show('done');
  if(alreadyInstalled)by('crx-progress').hidden=true;
 }
 function mismatch(result){
  installedVersion=result.version;
  const outdated=result.status==='outdated',legacy=outdated&&!canUpdate(result.version);
  setCopy(by('crx-mismatch-title'),outdated?'An update is available':'A newer version is installed');
  const statusCopy=legacy?(browser==='chrome'?'Installed: {0} · Available: {1}. Chrome manages updates for this version.':'Installed: {0} · Available: {1}. Edge manages updates for this version.'):outdated?'Installed: {0} · Available: {1}. Open Orna and go to Settings → Software Update.':canOpen(result.version)?'Installed: {0} · Available: {1}. Keep your installed version.':'Installed: {0} · Available: {1}. Keep your installed version and open Orna from the browser toolbar.';
  setCopy(by('crx-mismatch-text'),statusCopy,result.version,release.version);
  setCopy(by('crx-open-update-label'),outdated?'Open Orna to update':'Open Orna');
  by('crx-open-update').hidden=legacy||!canOpen(result.version);
  by('crx-update-legacy').hidden=!legacy;
  by('crx-update-open-error').hidden=true;
  show('mismatch');
  by('crx-progress').hidden=true;
 }
 async function verify(){
  show('verify');
  const token=generation;
  const result=await verifyCrxUntil(()=>probeCrx(win.chrome,browser,release),{active:()=>generation===token});
  if(generation!==token||result.status==='cancelled')return;
  if(result.status==='verified')verified(result);
  else if(result.status==='outdated'||result.status==='newer')mismatch(result);
  else show('error');
 }
 async function downloadProfile(){
  if(!release||profileBusy||state!=='download')return;
  profileBusy=true;
  const token=generation,button=by('crx-download-profile');
  button.disabled=true;
  by('crx-download-error').hidden=true;
  try{
   if(isWindows){
    // Only the small, same-origin authorization file is buffered. The signed
    // CRX and macOS profile still use their original native download paths.
    const response=await win.fetch(RELEASE_ENDPOINT+(browser==='chrome'?'/chrome':'')+'/windows/authorize.cmd',{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(10000)});
    if(!response.ok){const destination=await installDenial(response.clone());if(destination){win.location.replace(destination);return;}}
    const body=await readWindowsAuthorization(response,release,'apply');
    if(token!==generation)return;
    const url=win.URL.createObjectURL(new win.Blob([body],{type:'application/octet-stream'}));
    try{
     const a=doc.createElement('a');a.href=url;a.download='Orna-authorize.cmd';doc.body.append(a);a.click();a.remove();
    }finally{win.setTimeout(()=>win.URL.revokeObjectURL(url),1000);}
    show('approve');return;
   }
   const response=await win.fetch(RELEASE_ENDPOINT+'/profile/'+browser,{cache:'no-store',signal:AbortSignal.timeout(10000)});
   if(!response.ok){const destination=await installDenial(response);if(destination){win.location.replace(destination);return;}throw Error('Profile authorization failed');}
   const {url}=await response.json();
   if(!validProfileDownload(url,browser))throw Error('Invalid profile authorization');
   if(token!==generation)return;
   // Browser downloads the object directly from private R2. No Blob proxy,
   // CORS permission, or temporary URL persisted in session storage.
   const a=doc.createElement('a');
   a.href=url;a.referrerPolicy='no-referrer';doc.body.append(a);a.click();a.remove();
   show('approve');
  }catch{
   if(token===generation)by('crx-download-error').hidden=false;
  }finally{profileBusy=false;button.disabled=false;}
 }
 by('crx-download-profile').addEventListener('click',downloadProfile);
 by('crx-copy-policy').addEventListener('click',async()=>{
  try{
   await win.navigator.clipboard.writeText(browser+'://policy');
   setCopy(by('crx-copy-policy'),'Copied');
  }catch{setCopy(by('crx-copy-policy'),'Copy address');}
 });
 for(const el of root.querySelectorAll('[data-crx-go]'))el.addEventListener('click',()=>{
  if(!release)return;
  const next=el.dataset.crxGo;
  if(next==='authorization')show(authorizationFrom);
  else if(next==='install-back')show(installReturn==='authorization'?authorizationFrom:'policy');
  else show(next);
 });
 by('crx-install-link').addEventListener('click',event=>{
  if(!release||state!=='install'){event.preventDefault();return;}
  // Preserve only the approved official path in the cross-origin referrer.
  // Do not send arbitrary URL query strings or fragments to the asset origin.
  if(win.location.search||win.location.hash)win.history.replaceState(null,'',win.location.pathname);
  void verify();
 });
 function bindOpen(buttonId,errorId,expectedState){
  by(buttonId).addEventListener('click',async()=>{
   const button=by(buttonId),error=by(errorId);
   if(state!==expectedState||button.disabled||button.hidden||!canOpen(installedVersion))return;
   button.disabled=true;error.hidden=true;
   if(win.location.search||win.location.hash)win.history.replaceState(null,'',win.location.pathname);
   try{
    const update=expectedState==='mismatch'&&release&&cmp(installedVersion,release.version)<0&&canOpenUpdate(installedVersion);
    error.hidden=await openCrxLibrary(win.chrome,browser,ORNA_CRX_ID,{update});
   }
   finally{button.disabled=false;}
  });
 }
 bindOpen('crx-check-open','crx-check-open-error','loading');
 bindOpen('crx-get-started','crx-open-error','done');
 bindOpen('crx-open-update','crx-update-open-error','mismatch');
 by('crx-reload').addEventListener('click',()=>win.location.reload());
 if(!browser||win.navigator.brave){
  setCopy(by('crx-unsupported-title'),platform?'Open this page in Microsoft Edge or Google Chrome':'This device isn’t supported yet');
  setCopy(by('crx-unsupported-text'),platform?'Use Microsoft Edge or Google Chrome on this device to install Orna.':'Orna is available on Microsoft Edge and Google Chrome for macOS and Windows.');
  setCopy(by('crx-unsupported-device'),os==='This device'?'Unrecognized platform':os);
  by('crx-unsupported-device').hidden=!!platform;
  by('crx-get-edge').hidden=!platform;
  show('unsupported',{focus:false});return;
 }
 try{
  // Remove query/fragment before messaging: the extension accepts only the
  // exact official install URL. Start both independent checks in parallel.
  if(win.location.search||win.location.hash)win.history.replaceState(null,'',win.location.pathname);
  let saved;try{saved=JSON.parse(win.sessionStorage.getItem(key));}catch{}
  let denied=null;
  const latest=fetchCrxRelease(win.fetch.bind(win),isWindows,{browser,onDenied:destination=>{denied=destination;}});
  const installed=await probeInstalledCrx(win.chrome,browser,ORNA_CRX_ID);
  if(installed.status==='installed'){
   const completingInstall=saved?.state==='verify'&&saved.browser===browser&&saved.platform===platform&&saved.id===ORNA_CRX_ID&&saved.version===installed.version;
   installedVersion=installed.version;
   // The pending state is not an installation success. Keep the existing
   // loading card until the release decision is final, with an optional
   // non-blocking open action for versions that implement it.
   setCopy(by('crx-loading-title'),'Checking for updates…');
   setCopy(by('crx-loading-text'),'Installed: {0}',installed.version);
   by('crx-check-open').hidden=!canOpen(installed.version);
   release=await latest;
   if(browser==='chrome'&&denied){win.location.replace(denied);return;}
   if(release){
    const result=compareInstalled(installed,release);
    if(result.status==='outdated'||result.status==='newer'){mismatch(result);return;}
   }
   verified(installed,{alreadyInstalled:!completingInstall});
   if(!release){
    const note=by('crx-installed-update-status');
    setCopy(note,'Unable to check for updates. You can still open Orna.');
    note.hidden=false;
   }
   return;
  }
  release=await latest;
  if(!release){if(denied){win.location.replace(denied);return;}show('unavailable',{focus:false});return;}
  by('crx-release-version').textContent='v'+release.version;
  // A newly opened tab after quitting Edge has no sessionStorage.
  // The short-lived checkpoint must match the current release and device.
  if(isMac&&!saved)try{
   const pending=JSON.parse(win.localStorage.getItem(restartKey));
   const age=Date.now()-pending?.savedAt;
   if(pending?.state==='policy'&&pending.browser===browser&&pending.platform===platform&&pending.id===release.id&&pending.version===release.version&&Number.isFinite(age)&&age>=0&&age<=restartMaxAge){
    saved={...pending,policyConfirmed:false};
   }else win.localStorage.removeItem(restartKey);
  }catch{}
  if(saved?.browser===browser&&saved.platform===platform&&saved.id===release.id&&saved.version===release.version){
   // Older sessions do not identify the authorization route. Return to its start.
   authorizationFrom=saved.authorizationFrom==='approve'?'approve':'download';
   installReturn=isWindows&&saved.installReturn==='authorization'?'authorization':'policy';
   if(saved.state==='verify'&&saved.policyConfirmed===true){void verify();return;}
   if(saved.state==='install'&&saved.policyConfirmed===true){show('install');return;}
   if(['policy','install','verify'].includes(saved.state)){show('policy');return;}
   if(saved.state==='approve'){show('approve');return;}
  }
  show('download',{focus:false});
 }catch{release=null;show('unavailable',{focus:false});}
}
if(typeof document!=='undefined')void initCrxInstall();
