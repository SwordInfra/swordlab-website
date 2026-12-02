import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
const source=await readFile(new URL('../public/assets/site.js',import.meta.url),'utf8');
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function fixture(){
  const mac={dataset:{ornaDownload:'macos'},hidden:true},win={dataset:{ornaDownload:'windows'},hidden:true};
  const macStatus={hidden:false,textContent:'Checking availability…'},winStatus={hidden:false,textContent:'Checking availability…'};
  const macVersion={hidden:true,textContent:''},winVersion={hidden:true,textContent:''};
  const nodes={'#orna-download-status':macStatus,'#orna-windows-status':winStatus,'#orna-download-version':macVersion,'#orna-windows-version':winVersion};
  const requests=[];
  const document={querySelector:s=>nodes[s]??null,querySelectorAll:()=>[mac,win]};
  const fetch=(url,options)=>new Promise((resolve,reject)=>requests.push({url,options,resolve,reject}));
  runInNewContext(source,{document,fetch,AbortSignal});
  return {mac,win,macStatus,winStatus,macVersion,winVersion,requests};
}
const ok=(type)=>({ok:true,headers:{get:()=>type}});
test('both downloads use bounded independent HEAD requests and one shared extension version',async()=>{
 const f=fixture();
 assert.equal(f.requests.length,2);
 for(const r of f.requests){assert.equal(r.options.method,'HEAD');assert.ok(r.options.signal instanceof AbortSignal);}
 f.requests[0].resolve(ok('application/x-apple-diskimage'));await flush();
 assert.equal(f.mac.hidden,false);assert.equal(f.win.hidden,true);
 f.requests[1].resolve(ok('application/octet-stream'));await flush();
 assert.equal(f.win.hidden,false);assert.equal(f.winStatus.hidden,true);assert.equal(f.requests.length,3);
 assert.ok(f.requests[2].options.signal instanceof AbortSignal);
 f.requests[2].resolve({ok:true,json:async()=>({version:'0.0.45'})});await flush();
 assert.equal(f.winVersion.textContent,'· v0.0.45');assert.equal(f.macVersion.textContent,'· v0.0.45');
});
test('a failed availability request leaves an explicit error instead of indefinite loading',async()=>{
 const f=fixture();
 f.requests[1].reject(new Error('TimeoutError'));await flush();
 assert.equal(f.win.hidden,true);assert.match(f.winStatus.textContent,/temporarily unavailable/);
 f.requests[0].resolve(ok('application/x-apple-diskimage'));await flush();
 assert.equal(f.mac.hidden,false);assert.equal(f.macStatus.hidden,true);
});
