// Run the actual HTTP-generated command files only on a disposable Windows CI runner.
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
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
async function download(route,name){
 const r=await crxInstallRelease(new Request('https://swordlab.dev/api/products/orna/install/crx/windows/'+route),env);
 assert.equal(r.status,200);
 await writeFile(join(dir,name),await r.text());
}
function run(name,expected){
 const r=spawnSync('cmd.exe',['/d','/c',name],{cwd:dir,encoding:'utf8',input:'\r\n',timeout:30000});
 console.log(r.stdout,r.stderr);
 assert.equal(r.status,expected,r.error?.message);
 return r.stdout;
}
try{
 await download('authorize.cmd','authorize.cmd');await download('remove.cmd','remove.cmd');
 assert.match(run('authorize.cmd',0),/Orna authorization complete/);
 const s=reg('query',sources),a=reg('query',allow);
 assert.equal(s.status,0);assert.equal(a.status,0);
 for(const source of ['https://swordlab.dev/products/orna/download/*','https://assets.swordlab.dev/orna/crx/releases/*','https://'+account+'.r2.cloudflarestorage.com/swordlab-downloads/orna/crx/releases/*'])assert.ok(s.stdout.includes(source));
 assert.ok(a.stdout.includes(id));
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
 // Keys were verified absent on this disposable runner before this test.
 for(const k of [sources,allow])if(!missing(k))execFileSync('reg.exe',['delete',k,'/f'],{stdio:'ignore'});
 await rm(dir,{recursive:true,force:true});
}
