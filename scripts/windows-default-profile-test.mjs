// Disposable Windows CI only. Do not enable remote debugging for the default
// user data directory. UIA here is a read-only test observer, never production.
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {existsSync,openSync,closeSync} from 'node:fs';
import {mkdir,writeFile,mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {windowsAuthorizationFile} from '../public/assets/orna-crx-install.js';
import {runAuthorizationProcess} from './authorization-process.mjs';
assert.equal(process.platform,'win32');
assert.equal(process.env.GITHUB_ACTIONS,'true');
assert.equal(process.env.RUNNER_OS,'Windows');
const meta={id:'a'.repeat(32),account:'b'.repeat(32)};
const keys=['ExtensionInstallSources','ExtensionInstallAllowlist'];
const root='HKCU\\SOFTWARE\\Policies\\Microsoft\\Edge';
const expected=[JSON.stringify(['https://swordlab.dev/products/orna/download/*','https://assets.swordlab.dev/orna/crx/releases/*','https://'+meta.account+'.r2.cloudflarestorage.com/swordlab-downloads/orna/crx/releases/*']),JSON.stringify([meta.id])];
const dir=await mkdtemp(join(tmpdir(),'orna-default-profile-'));
const evidence=join(process.cwd(),'artifacts','windows-default-profile');
await mkdir(evidence,{recursive:true});
const ps=command=>runAuthorizationProcess('powershell.exe',['-Mta','-NoLogo','-NoProfile','-NonInteractive','-Command',command],{timeout:20000});
const registry=async(...args)=>runAuthorizationProcess('reg.exe',args,{timeout:10000});
for(const key of keys)assert.notEqual((await registry('query',root+'\\'+key)).status,0,'runner already has authorization');
const exe=[process.env['ProgramFiles(x86)'],process.env.ProgramFiles,process.env.LOCALAPPDATA].filter(Boolean).map(p=>join(p,'Microsoft','Edge','Application','msedge.exe')).find(existsSync);
assert.ok(exe);
const prior=await ps("$p=@(Get-Process -Name msedge -ErrorAction SilentlyContinue); Write-Output $p.Count");
assert.equal(prior.status,0,prior.stderr);
assert.equal(prior.stdout.trim(),'0','default-profile test requires a fresh disposable browser session');
const token=await ps("$p=[Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent()); $p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)");
console.log('CI authorization token elevated:',token.stdout.trim());
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let child, samples=0;
async function snapshot(){
 const command=`$ErrorActionPreference='Stop'; Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes;
 $ae=[System.Windows.Automation.AutomationElement]; $scope=[System.Windows.Automation.TreeScope]; $ct=[System.Windows.Automation.ControlType]; $all=[System.Windows.Automation.Condition]::TrueCondition;
 $walker=[System.Windows.Automation.TreeWalker]::RawViewWalker;
 function IsBrowserTab($item){if($item.Current.ControlType -ne $ct::TabItem){return $false};$parent=$walker.GetParent($item);while($null -ne $parent){if($parent.Current.ControlType -eq $ct::Document){return $false};if($parent.Current.ControlType -eq $ct::Window){return $true};$parent=$walker.GetParent($parent)};return $false}
 $cond=[System.Windows.Automation.PropertyCondition]::new($ae::ProcessIdProperty,[int]${child.pid});
 $windows=@($ae::RootElement.FindAll($scope::Children,$cond) | Where-Object {$_.Current.NativeWindowHandle -gt 0 -and $_.Current.ClassName -eq 'Chrome_WidgetWin_1'});
 $rows=@(foreach($w in $windows){$c=@($w.FindAll($scope::Descendants,$all)); [pscustomobject]@{handle=$w.Current.NativeWindowHandle; tabs=@($c | Where-Object {IsBrowserTab $_} | ForEach-Object {$_.GetRuntimeId() -join '-'}); profile=@($c | Where-Object {$_.Current.Name -match 'Profile,|Profile button|Profile settings'} | ForEach-Object {$_.Current.Name}); documents=@($c | Where-Object {$_.Current.ControlType -eq $ct::Document -and $_.Current.AutomationId -eq 'RootWebArea'} | ForEach-Object {$_.Current.Name}); names=@($c | ForEach-Object {$_.Current.Name} | Where-Object {$_})}}); ConvertTo-Json -InputObject $rows -Depth 5 -Compress`;
 const result=await ps(command);assert.ifError(result.error);assert.equal(result.status,0,result.stderr);
 const rows=JSON.parse(result.stdout.trim());
 await writeFile(join(evidence,'latest-snapshot.json'),JSON.stringify(rows,null,2));
 return rows;
}
const policyWindows=rows=>rows.filter(w=>w.documents.some(d=>d==='Policies') || w.names.some(n=>n==='Reload Policies'||n==='Reload policies'));
const ready=w=>keys.every(k=>w.names.includes(k))&&expected.every(v=>w.names.includes(v))&&['Platform','Current user','Mandatory','OK'].every(v=>w.names.includes(v));
const identities=rows=>rows.map(w=>[w.handle,[...w.tabs].sort()]).sort((a,b)=>a[0]-b[0]);
async function until(fn,message,ms=45000){
 const end=Date.now()+ms;let value;
 do{value=await fn();if(value)return value;await sleep(400);}while(Date.now()<end);
 throw Error(message);
}
// Only the test creates these observer pages, before recording the baseline.
// A first-run browser may discard the URL on its original launch command.
async function preparePolicyObserver(profile,previousCount){
 const result=await runAuthorizationProcess(exe,['--no-first-run','--no-default-browser-check',profile==='Default'?'--profile-directory=Default':'--profile-directory=Profile 1','--new-window','edge://policy/'],{timeout:20000});
 await writeFile(join(evidence,'observer-'+profile.replaceAll(' ','-')+'.txt'),result.stdout+'\n'+result.stderr);
 assert.ifError(result.error);assert.ok([0,24].includes(result.status),result.stderr);
 return until(async()=>{const rows=await snapshot();return policyWindows(rows).length===previousCount+1?rows:null;},'Policy observer did not open for '+profile,25000);
}
try{
 // Actual default directory: no custom data directory and no debugging flags.
 const log=openSync(join(evidence,'browser.log'),'a');
 try{child=spawn(exe,['--no-first-run','--no-default-browser-check','--force-renderer-accessibility','--enable-logging=stderr','--profile-directory=Default','about:blank'],{stdio:['ignore',log,log]});}finally{closeSync(log);}
 console.log('Default Edge startup PID',child.pid);
 await until(async()=>{assert.equal(child.exitCode,null,'default browser exited before observer opened');const rows=await snapshot();console.log('Observer startup',++samples,JSON.stringify(rows.map(w=>({handle:w.handle,documents:w.documents,tabs:w.tabs,profile:w.profile}))));return rows.some(w=>w.tabs.length>0&&w.documents.length>0)?rows:null;},'Default browser did not finish startup');
 await preparePolicyObserver('Default',0);
 const before=await preparePolicyObserver('Profile 1',1);
 assert.ok(policyWindows(before).every(w=>!keys.some(k=>w.names.includes(k))));
 assert.ok(before.every(w=>w.tabs.length>0));
 const observers=policyWindows(before);
 const labels=observers.map(w=>w.profile[0]||null);
 console.log('Default-directory policy observer profiles:',JSON.stringify(labels));
 assert.notEqual(labels[0],labels[1],'observers must belong to distinct browser profiles');
 await writeFile(join(evidence,'before.json'),JSON.stringify(before,null,2));
 const original=identities(before);
 await writeFile(join(dir,'authorize.cmd'),windowsAuthorizationFile(meta,'apply'));
 const invocation=runAuthorizationProcess('cmd.exe',['/d','/c','authorize.cmd'],{cwd:dir,timeout:90000});
 // Observe the default browser while authorization is running.
 let finished=false;invocation.then(()=>{finished=true;},()=>{finished=true;});
 let observations=0,changed=false;
 while(!finished){const rows=await snapshot();observations++;if(JSON.stringify(identities(rows))!==JSON.stringify(original))changed=true;await sleep(200);}
 const result=await invocation;
 await writeFile(join(evidence,'authorization.txt'),result.stdout+'\n'+result.stderr);
 assert.ifError(result.error);assert.equal(result.status,0,result.stderr);
 assert.match(result.stdout,/Edge silent refresh requested/);
 assert.doesNotMatch(result.stdout,/Automatic browser refresh was not confirmed/);
 const after=await until(async()=>{const rows=await snapshot();const windows=policyWindows(rows);return windows.length===2&&windows.every(ready)?rows:null;},'Default and secondary profiles did not load the exact live policy values',10000);
 await writeFile(join(evidence,'after.json'),JSON.stringify(after,null,2));
 assert.equal(child.exitCode,null,'browser was restarted');
 assert.deepEqual(identities(after),original,'original windows and tabs must remain');
 assert.equal(changed,false,'window or tab identity changed during authorization');
 console.log('Default and second profile refreshed in original browser PID',child.pid,'samples',observations);
}catch(error){
 const state=await ps("Get-CimInstance Win32_Process | Where-Object {$_.Name -eq 'msedge.exe'} | Select-Object ProcessId,ParentProcessId,SessionId,CommandLine | ConvertTo-Json -Compress");
 await writeFile(join(evidence,'edge-processes.json'),state.stdout+'\n'+state.stderr);
 throw error;
}finally{
 // This is a disposable runner, and only the test's browser is closed.
 if(child&&child.exitCode===null){child.kill();await sleep(1000);}
 for(const key of keys)await registry('delete',root+'\\'+key,'/f');
 await rm(dir,{recursive:true,force:true});
}
