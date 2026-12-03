import {setCopy} from './site-copy.mjs';
const BASE='https://assets.swordlab.dev/orna/crx/';
const RELEASE_ENDPOINT='/api/products/orna/install/crx';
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
 return /\bEdg\//.test(ua)?'edge':null;
}
export function validProfileDownload(url,browser){
 if(typeof url!=='string'||browser!=='edge')return false;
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
export function windowsAuthorizationCommands({id,account}){
 if(!validId(id)||typeof account!=='string'||! /^[a-f0-9]{32}$/.test(account))throw Error('Invalid authorization metadata');
 const common=[
  "$ErrorActionPreference='Stop'",
  "$base='SOFTWARE\\Policies\\Microsoft\\Edge'",
  "$cu=[Microsoft.Win32.Registry]::CurrentUser",
  "$lm=[Microsoft.Win32.Registry]::LocalMachine",
  "$policy=@{ExtensionInstallSources=@('https://swordlab.dev/products/orna/download/*','https://assets.swordlab.dev/orna/crx/releases/*','https://"+account+".r2.cloudflarestorage.com/swordlab-downloads/orna/crx/releases/*');ExtensionInstallAllowlist=@('"+id+"')}",
  "function Exact($key,$values){if($null -eq $key){return $false};if($key.SubKeyCount -ne 0 -or $key.ValueCount -ne $values.Count){return $false};for($i=0;$i -lt $values.Count;$i++){ $n=[string]($i+1);if($key.GetValue($n) -cne $values[$i] -or $key.GetValueKind($n) -ne [Microsoft.Win32.RegistryValueKind]::String){return $false} };return $true}",
 ];
 const apply=[
  "$pending=@()",
  "foreach($hive in @($lm,$cu)){foreach($name in @('ExtensionSettings','ExtensionInstallBlocklist','ExtensionInstallForcelist')){$key=$hive.OpenSubKey($base+'\\'+$name);if($key){$key.Close();throw 'Existing managed extension policy. Ask your administrator.'};$parent=$hive.OpenSubKey($base);if($parent){$direct=$parent.GetValueNames() -contains $name;$parent.Close();if($direct){throw 'Existing managed extension policy. Ask your administrator.'}}}}",

  "foreach($name in @('ExtensionInstallSources','ExtensionInstallAllowlist')){$path=$base+'\\'+$name;$machine=$lm.OpenSubKey($path);if($machine){$machine.Close();throw 'Existing machine policy. Ask your administrator.'};$parent=$lm.OpenSubKey($base);if($parent){$direct=$parent.GetValueNames() -contains $name;$parent.Close();if($direct){throw 'Conflicting machine policy.'}};$parent=$cu.OpenSubKey($base);if($parent){$direct=$parent.GetValueNames() -contains $name;$parent.Close();if($direct){throw 'Conflicting user policy.'}};$key=$cu.OpenSubKey($path);if($key){try{if(-not (Exact $key $policy[$name])){throw 'Conflicting existing Edge policy. No changes made.'}}finally{$key.Close()}}else{$pending+=$name}}",
  "$created=@()",
  "try{foreach($name in $pending){$path=$base+'\\'+$name;$existing=$cu.OpenSubKey($path);if($existing){$existing.Close();throw 'Policy changed during authorization.'};$key=$cu.CreateSubKey($path);$created+=$name;try{if($key.ValueCount -ne 0 -or $key.SubKeyCount -ne 0){throw 'Policy changed during authorization.'};for($i=0;$i -lt $policy[$name].Count;$i++){$key.SetValue([string]($i+1),$policy[$name][$i],[Microsoft.Win32.RegistryValueKind]::String)}}finally{$key.Close()}}}catch{foreach($name in $created){$path=$base+'\\'+$name;$key=$cu.OpenSubKey($path);if($key){$safe=$key.SubKeyCount -eq 0;foreach($n in $key.GetValueNames()){$i=0;if(-not [int]::TryParse($n,[ref]$i) -or $i -lt 1 -or $i -gt $policy[$name].Count -or $key.GetValue($n) -cne $policy[$name][$i-1]){$safe=$false}};$key.Close();if($safe){$cu.DeleteSubKey($path,$false)}}};throw}",
 ];
 // Run the browser's actual Reload Policies action. Windows group policy
 // refresh alone is not reliable in a live Edge instance. Use only the
 // current desktop session and a uniquely identified temporary Edge window.
 // No elevation, browser restart, external executable, or debug interface.
 const refresh=[
  "Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes",
  "Add-Type -TypeDefinition ('using System; using System.Runtime.InteropServices; public static class OrnaWindow { [DllImport('+[char]34+'user32.dll'+[char]34+')] public static extern IntPtr GetForegroundWindow(); }')",
  "$root=[System.Windows.Automation.AutomationElement]::RootElement",
  "$children=[System.Windows.Automation.TreeScope]::Children",
  "$desc=[System.Windows.Automation.TreeScope]::Descendants",
  "$processProperty=[System.Windows.Automation.AutomationElement]::ProcessIdProperty",
  "$invoke=[System.Windows.Automation.InvokePattern]::Pattern",
  "$value=[System.Windows.Automation.ValuePattern]::Pattern",
  "$windowPattern=[System.Windows.Automation.WindowPattern]::Pattern",
  "function EdgeWindows($browserPid){$condition=[System.Windows.Automation.PropertyCondition]::new($processProperty,[int]$browserPid);@($root.FindAll($children,$condition) | Where-Object {$_.Current.NativeWindowHandle -gt 0 -and $_.Current.ClassName -eq 'Chrome_WidgetWin_1'})}",
  "function ForegroundHandle(){[OrnaWindow]::GetForegroundWindow().ToInt64()}",
  "function RequireForeground($handle){if((ForegroundHandle) -ne $handle){throw 'Edge lost focus. Reload policies manually.'}}",
  "function ControlTree{$w=[System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$handle);@($w.FindAll($desc,[System.Windows.Automation.Condition]::TrueCondition))}",
  "function IsPolicyAddress($address){try{return $address.GetCurrentPattern($value).Current.Value -match '^edge://policy/?$'}catch{return $false}}",
  "function PolicyAddress($controls){foreach($control in $controls){if($control.Current.ControlType -eq [System.Windows.Automation.ControlType]::Edit -and $control.Current.ProcessId -eq $browserPid -and (IsPolicyAddress $control)){return $true}};return $false}",
  "function PolicyDocument($controls){@($controls | Where-Object {$_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Document -and $_.Current.AutomationId -eq 'RootWebArea' -and -not $_.Current.IsOffscreen})}",
  "function PolicyButton($controls,$elementId,$names){$matches=@($controls | Where-Object {$_.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and $_.Current.IsEnabled -and ($_.Current.AutomationId -eq $elementId -or $_.Current.Name -in $names)});if($matches.Count -eq 1){return $matches[0]};return $null}",
  "function ControlNames($controls){@($controls | ForEach-Object {$_.Current.Name} | Where-Object {$_})}",
  "$session=(Get-Process -Id $PID).SessionId",
  "$paths=@([Environment]::GetFolderPath('ProgramFilesX86'),[Environment]::GetFolderPath('ProgramFiles'),[Environment]::GetFolderPath('LocalApplicationData')) | Where-Object {$_} | ForEach-Object {Join-Path $_ 'Microsoft\\Edge\\Application\\msedge.exe'}",
  "$browsers=@(Get-Process -Name msedge -ErrorAction SilentlyContinue | Where-Object {$_.SessionId -eq $session -and $_.MainWindowHandle -ne 0 -and $_.Path -in $paths})",
  "if($browsers.Count -eq 0){Write-Host 'No open Edge window; policies will be read on browser startup.';return}",
  "if($browsers.Count -ne 1){throw 'Multiple Edge instances. Reload policies manually.'}",
  "$browserPid=$browsers[0].Id",
  "$before=@(EdgeWindows $browserPid | ForEach-Object {$_.Current.NativeWindowHandle})",
  "if($before.Count -eq 0){throw 'Cannot identify Edge windows. Reload policies manually.'}",
  "$shell=New-Object -ComObject WScript.Shell",
  "$null=$shell.AppActivate([int]$browserPid)",
  "if($before -notcontains (ForegroundHandle)){Write-Host 'Switch back to Edge to finish authorization.';$deadline=[DateTime]::UtcNow.AddSeconds(8);while(($before -notcontains (ForegroundHandle)) -and [DateTime]::UtcNow -lt $deadline){Start-Sleep -Milliseconds 200}}",
  "if($before -notcontains (ForegroundHandle)){throw 'Edge is not foreground. Reload policies manually.'}",
  "$shell.SendKeys('^n')",
  "$deadline=[DateTime]::UtcNow.AddSeconds(12)",
  "$temporary=$null",
  "do{$new=@(EdgeWindows $browserPid | Where-Object {$before -notcontains $_.Current.NativeWindowHandle});if($new.Count -gt 1){throw 'Ambiguous temporary Edge window.'};if($new.Count -eq 1){$temporary=$new[0];break};Start-Sleep -Milliseconds 250}while([DateTime]::UtcNow -lt $deadline)",
  "if(-not $temporary){throw 'Unable to open temporary Edge policy window.'}",
  "$handle=$temporary.Current.NativeWindowHandle",
  "Write-Host 'Temporary Edge policy window opened.'",
  "RequireForeground $handle",
  "$shell.SendKeys('^l')",
  "Start-Sleep -Milliseconds 200",
  "RequireForeground $handle",
  "$address=[System.Windows.Automation.AutomationElement]::FocusedElement",
  "if($address.Current.ControlType -ne [System.Windows.Automation.ControlType]::Edit -or $address.Current.ProcessId -ne $browserPid){throw 'Invalid address bar.'}",
  "$shell.SendKeys('^a')",
  "$shell.SendKeys('edge://policy/')",
  "Start-Sleep -Milliseconds 300",
  "RequireForeground $handle",
  "$focused=[System.Windows.Automation.AutomationElement]::FocusedElement",
  "if($focused.Current.ControlType -ne [System.Windows.Automation.ControlType]::Edit -or $focused.Current.ProcessId -ne $browserPid -or -not (IsPolicyAddress $focused)){throw 'Edge policy URL was not entered in the address bar.'}",
  "$shell.SendKeys('{ENTER}')",
  "Start-Sleep -Milliseconds 700",
  "RequireForeground $handle",
  "$shell.SendKeys('{F6}')",
  "Start-Sleep -Milliseconds 300",
  "$deadline=[DateTime]::UtcNow.AddSeconds(15)",
  "$button=$null",
  "$reloadNames=@('Reload Policies',(-join [char[]]@(37325,26032,21152,36733,31574,30053)),(-join [char[]]@(37325,26032,36617,20837,21407,21063)),(-join [char[]]@(37325,26032,25972,29702,21407,21063)),(-join [char[]]@(12509,12522,12471,12540,12398,20877,35501,12415,36796,12415)))",
  "do{RequireForeground $handle;$controls=@(ControlTree);$doc=@(PolicyDocument $controls);if($doc.Count -eq 1){$content=@($doc[0].FindAll($desc,[System.Windows.Automation.Condition]::TrueCondition));$button=PolicyButton $content 'reload-policies' $reloadNames;$export=PolicyButton $content 'export-policies' @('Export to JSON')}else{$button=$null};if($button -and (PolicyAddress $controls) -and ($export -or $button.Current.AutomationId -eq 'reload-policies')){break};$button=$null;Start-Sleep -Milliseconds 300}while([DateTime]::UtcNow -lt $deadline)",
  "if(-not $button){Write-Host 'Policy UIA controls: unavailable';throw 'Cannot locate Edge Reload Policies.'}",
  "$button.GetCurrentPattern($invoke).Invoke()",
  "Write-Host 'Edge Reload Policies invoked.'",
  "$deadline=[DateTime]::UtcNow.AddSeconds(15)",
  "$ready=$false",
  "do{RequireForeground $handle;$controls=@(ControlTree);if(-not (PolicyAddress $controls)){throw 'Edge policy page changed.'};$names=ControlNames $controls;$ready=$true;foreach($name in @('ExtensionInstallSources','ExtensionInstallAllowlist')){$expected=ConvertTo-Json -InputObject @($policy[$name]) -Compress;if($names -notcontains $name -or $names -notcontains $expected){$ready=$false;break}};if($ready){break};Start-Sleep -Milliseconds 300}while([DateTime]::UtcNow -lt $deadline)",
  "if(-not $ready){throw 'Edge authorization not confirmed. Check edge://policy.'}",
  "Write-Host 'Edge authorization values confirmed.'",
  // Only the new window we created can be closed. If the user added other
  // tabs or navigated elsewhere, leave the window alone.
  "$tabCondition=[System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::TabItem)",
  "$tabs=@($temporary.FindAll($desc,$tabCondition))",
  "if($tabs.Count -eq 1 -and (PolicyAddress @(ControlTree)) -and (ForegroundHandle) -eq $handle){$temporary.GetCurrentPattern($windowPattern).Close()}",
 ];
 const verify=[
  // Confirm registry values still match after the browser's native refresh.
  "foreach($name in @('ExtensionInstallSources','ExtensionInstallAllowlist')){$key=$cu.OpenSubKey($base+'\\'+$name);try{if(-not (Exact $key $policy[$name])){throw 'Authorization changed during policy refresh. Ask your administrator.'}}finally{if($key){$key.Close()}}}",
 ];
 const remove=[
  "foreach($name in @('ExtensionInstallSources','ExtensionInstallAllowlist')){$path=$base+'\\'+$name;$key=$cu.OpenSubKey($path);if($key){try{if(-not (Exact $key $policy[$name])){throw 'Conflicting or changed Edge policy. No changes made.'}}finally{$key.Close()}}}",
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
 const ps=(command,mta=false)=>{
  if(/["%\r\n]/.test(command)||command.length>7900)throw Error('Invalid authorization command');
  return '"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" '+(mta?'-Mta ':'')+'-NoLogo -NoProfile -NonInteractive -Command "'+command+'"';
 };
 const failed=['if errorlevel 1 (','  echo.','  echo Authorization could not be completed. No conflicting policies should be overwritten.','  timeout /t 5 /nobreak >nul 2>nul','  exit /b 1',')'];
 const lines=['@echo off','title Orna authorization - SwordLab','echo SwordLab - Orna','echo.',ps(commands[action]),...failed];
 if(action==='apply')lines.push(
  'echo Refreshing browser authorization...',
  ps(commands.refresh,true),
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
  if(browser!=='edge'||!validId(id)||!api?.runtime?.sendMessage)return resolve({status:'missing'});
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
export async function fetchCrxRelease(fetcher,isWindows,{timeout=5000}={}){
 const controller=new AbortController();let timer;
 try{
  return await Promise.race([
   new Promise(resolve=>{timer=setTimeout(()=>{controller.abort();resolve(null);},timeout);}),
   (async()=>{
    const response=await fetcher(RELEASE_ENDPOINT+(isWindows?'/windows':''),{cache:'no-store',signal:controller.signal});
    if(!response.ok)return null;
    const release=await response.json();
    if(!validCrxRelease(release)||release.id!==ORNA_CRX_ID)return null;
    if(isWindows)windowsAuthorizationCommands(release);
    return release;
   })().catch(()=>null),
  ]);
 }finally{clearTimeout(timer);}
}
export function openCrxLibrary(api,browser,id,{timeout=5000,update=false}={}){
 return new Promise(resolve=>{
  if(browser!=='edge'||!validId(id)||!api?.runtime?.sendMessage)return resolve(false);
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
 const browserName=brand==='edge'?'Microsoft Edge':'Your browser';
 const os=platform==='macos'?'macOS':platform==='windows'?'Windows':/Android/i.test(ua)?'Android':/iPhone|iPad|iPod/i.test(ua)||/Macintosh/.test(ua)&&win.navigator.maxTouchPoints>=2?'iOS / iPadOS':/Linux/i.test(ua)?'Linux':'This device';
 const key='orna-crx-install-v1';
 const isWindows=platform==='windows';

 root.dataset.platform=platform||'unsupported';
 let release=null,installedVersion=null,state='loading',generation=0,profileBusy=false,authorizationFrom='download',installReturn='policy';
 setCopy(by('crx-browser-name'),browserName);
 setCopy(by('crx-platform'),os==='macOS'?'macOS · Apple silicon & Intel':os);
 by('crx-detected').hidden=!browser;
 if(brand){by('crx-browser-logo').src='/assets/browser-'+brand+'.svg';by('crx-browser-logo').hidden=false;}else by('crx-generic-browser').hidden=false;
 for(const el of root.querySelectorAll('[data-browser-name]'))setCopy(el,browserName);
 by('crx-profile-name').textContent=isWindows?'Orna-authorize.cmd':'Orna-edge.mobileconfig';
 setCopy(by('crx-detected'),'✓ Detected');
 const persist=()=>{try{
  if(release&&['approve','policy','install','verify'].includes(state))win.sessionStorage.setItem(key,JSON.stringify({state,browser,platform,id:release.id,version:release.version,authorizationFrom,installReturn,policyConfirmed:state==='install'||state==='verify'}));
  else win.sessionStorage.removeItem(key);
 }catch{}};
 function show(next,{focus=true}={}){
  // Windows uses the authorization command's automatic refresh on the normal
  // route; the manual policy page remains a recovery route on both platforms.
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
  if(state==='install'&&release)link.href=release.url;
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
  const statusCopy=legacy?'Installed: {0} · Available: {1}. Edge manages updates for this version.':outdated?'Installed: {0} · Available: {1}. Open Orna and go to Settings → Software Update.':canOpen(result.version)?'Installed: {0} · Available: {1}. Keep your installed version.':'Installed: {0} · Available: {1}. Keep your installed version and open Orna from the browser toolbar.';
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
    const response=await win.fetch(RELEASE_ENDPOINT+'/windows/authorize.cmd',{cache:'no-store',redirect:'error',signal:AbortSignal.timeout(10000)});
    const body=await readWindowsAuthorization(response,release,'apply');
    if(token!==generation)return;
    const url=win.URL.createObjectURL(new win.Blob([body],{type:'application/octet-stream'}));
    try{
     const a=doc.createElement('a');a.href=url;a.download='Orna-authorize.cmd';doc.body.append(a);a.click();a.remove();
    }finally{win.setTimeout(()=>win.URL.revokeObjectURL(url),1000);}
    show('approve');return;
   }
   const response=await win.fetch(RELEASE_ENDPOINT+'/profile/'+browser,{cache:'no-store',signal:AbortSignal.timeout(10000)});
   if(!response.ok)throw Error('Profile authorization failed');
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
   await win.navigator.clipboard.writeText('edge://policy');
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
  setCopy(by('crx-unsupported-title'),platform?'Open this page in Microsoft Edge':'This device isn’t supported yet');
  setCopy(by('crx-unsupported-text'),platform?'Use Microsoft Edge on this device to install Orna.':'Orna is currently available on Microsoft Edge for macOS and Windows.');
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
  const latest=fetchCrxRelease(win.fetch.bind(win),isWindows);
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
  if(!release){show('unavailable',{focus:false});return;}
  by('crx-release-version').textContent='v'+release.version;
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
