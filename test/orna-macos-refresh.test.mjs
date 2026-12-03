import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const command=readFileSync(new URL('../scripts/orna-refresh-policy.command',import.meta.url),'utf8');
const zip=readFileSync(new URL('../public/assets/orna-refresh-policy.zip',import.meta.url));
test('one-time macOS download contains only the fixed native refresh command and is executable',()=>{
 assert.equal(command, '#!/bin/sh\nexec "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" --refresh-platform-policy --no-startup-window\n');
 assert.equal(zip.readUInt32LE(0),0x04034b50);
 assert.equal(zip.readUInt16LE(8),0); // ZIP_STORED
 const size=zip.readUInt32LE(18), nameLen=zip.readUInt16LE(26),extraLen=zip.readUInt16LE(28);
 assert.equal(zip.subarray(30,30+nameLen).toString(),'Orna-refresh-policy.command');
 const start=30+nameLen+extraLen;
 assert.equal(zip.subarray(start,start+size).toString(),command);
 const end=zip.length-22;
 assert.equal(zip.readUInt32LE(end),0x06054b50);
 assert.equal(zip.readUInt16LE(end+10),1);
 const central=zip.readUInt32LE(end+16);
 assert.equal(zip.readUInt32LE(central),0x02014b50);
 assert.equal(zip[central+5],3); // Unix creator
 assert.equal((zip.readUInt32LE(central+38)>>>16)&0o777,0o755);
});
