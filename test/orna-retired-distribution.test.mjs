import test from 'node:test';
import assert from 'node:assert/strict';
import site from '../src/index.mjs';
test('retired installer channels have no public route or R2 access',async()=>{
 const fail=()=>assert.fail('retired distribution accessed a binding');
 const env={DOWNLOADS:{get:fail,head:fail},ASSETS:{fetch:fail}};
 for(const path of ['/orna/macos/update.json','/orna/windows/update.json','/orna/extension/update.json','/orna/macos/releases/'+'a'.repeat(64)+'/Orna-Installer-0.0.1.dmg','/orna/windows/releases/'+'a'.repeat(64)+'/Orna-Installer-0.0.1.exe','/orna/extension/releases/'+'a'.repeat(64)+'/Orna-Extension-0.0.1.zip']){
  assert.equal((await site.fetch(new Request('https://assets.swordlab.dev'+path),env)).status,404,path);
 }
 for(const path of ['/api/products/orna/download/macos','/api/products/orna/download/macos-setup','/api/products/orna/download/windows','/api/products/orna/download/version','/api/products/orna/install/update.json','/api/products/orna/install/releases/'+'a'.repeat(64)+'/Orna-Extension-0.0.1.zip']){
  assert.equal((await site.fetch(new Request('https://swordlab.dev'+path),env)).status,404,path);
 }
});
