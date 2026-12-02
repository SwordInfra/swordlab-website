import test from 'node:test';
import assert from 'node:assert/strict';
import {verifyRelease,extractRelease,installRelease,validatePath} from '../public/assets/orna-browser-package.js';
import {pinned,id,files,zip,envelope} from './fixtures/orna-signed-package.mjs';
test('verifies existing Ed25519 feed and ZIP and preserves binary files',async()=>{
 const bytes=zip(files), release=await verifyRelease(envelope(bytes),pinned);
 const tree=await extractRelease(bytes,release,id);
 assert.deepEqual([...tree.keys()],Object.keys(files));assert.deepEqual([...tree.get('vendor/a.bin')],[0,1,255]);
 await assert.rejects(()=>extractRelease(Buffer.concat([bytes,Buffer.of(0)]),release,id),/size|digest/i);
 const corrupt=Buffer.from(bytes);corrupt[40]^=1;
 await assert.rejects(()=>extractRelease(corrupt,release,id),/digest/i);
 const bad=envelope(bytes);bad.signature=Buffer.alloc(64).toString('base64');
 await assert.rejects(()=>verifyRelease(bad,pinned),/signature/i);
});
test('rejects unsafe entries, aliases, wrong identity and version before writing',async()=>{
 for(const p of ['../x','src/../x','src//x','src/CON','src/a\\b','src/a.','/src/x','other/x'])assert.throws(()=>validatePath(p));
 for(const extra of [{'src/A.js':'alias'},{'src/F/a':'a','src/f/b':'b'},{'src/a.js/x':'x'},{'src/../x':'x'}]){
  const bytes=zip({...files,...extra});
  await assert.rejects(async()=>extractRelease(bytes,await verifyRelease(envelope(bytes),pinned),id));
 }
 const bytes=zip(files);
 await assert.rejects(async()=>extractRelease(bytes,await verifyRelease(envelope(bytes),pinned),'a'.repeat(32)),/identity/i);
 await assert.rejects(async()=>extractRelease(bytes,await verifyRelease(envelope(bytes,'0.0.56'),pinned),id),/version/i);
});
function directory(existing={}){
 const disk=new Map(Object.entries(existing)),writes=[];
 const dir=(prefix='')=>({
  async *values(){yield* disk.keys()},
  async getDirectoryHandle(name){return dir(prefix+name+'/')},
  async getFileHandle(name){const path=prefix+name;return {async createWritable(){return {async write(bytes){disk.set(path,bytes);writes.push(path)},async close(){},async abort(){}}},async getFile(){return new Blob([disk.get(path)])}}}
 });
 return {handle:dir(),disk,writes};
}
test('requires empty directory and writes manifest only after all other files',async()=>{
 const bytes=zip(files),tree=await extractRelease(bytes,await verifyRelease(envelope(bytes),pinned),id);
 const populated=directory({'personal.txt':'keep'});
 await assert.rejects(()=>installRelease(populated.handle,tree),/empty/i);
 assert.deepEqual(populated.writes,[]);
 const target=directory();await installRelease(target.handle,tree);
 assert.equal(target.writes.at(-1),'manifest.json');assert.equal(target.disk.size,tree.size);
});

test('web install records a unique local receipt before publishing manifest',async()=>{
 const entries={...files,'manifest.json':files['manifest.json'].replace('0.0.55','0.0.56'),'installed-version.json':'{"version":"0.0.56"}'};
 const bytes=zip(entries),release=await verifyRelease(envelope(bytes,'0.0.56'),pinned),tree=await extractRelease(bytes,release,id);
 const a=directory(),b=directory();
 const one=await installRelease(a.handle,tree,{release}),two=await installRelease(b.handle,tree,{release});
 assert.notEqual(one.token,two.token);
 assert.deepEqual(JSON.parse(new TextDecoder().decode(a.disk.get('orna-browser-install.json'))),{schema:1,token:one.token,release});
 assert.equal(a.writes.at(-1),'manifest.json');
 assert.equal(a.writes.at(-2),'orna-browser-install.json');
 assert.equal(a.disk.size,tree.size+1);
});
