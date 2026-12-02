import {generateKeyPairSync,sign,createHash} from 'node:crypto';
import {deflateRawSync} from 'node:zlib';
const {privateKey,publicKey}=generateKeyPairSync('ed25519');
export const pinned=publicKey.export({format:'der',type:'spki'}).subarray(-32).toString('base64');
const identity=generateKeyPairSync('rsa',{modulusLength:2048}).publicKey.export({format:'der',type:'spki'}).toString('base64');
export const id=createHash('sha256').update(Buffer.from(identity,'base64')).digest('hex').slice(0,32).replace(/[0-9a-f]/g,c=>String.fromCharCode(97+parseInt(c,16)));
export const files={'manifest.json':JSON.stringify({manifest_version:3,version:'0.0.55',key:identity}),'installed-version.json':'{"version":"0.0.55"}','src/a.js':'export default 1','vendor/a.bin':Buffer.from([0,1,255])};
export function zip(entries){
 let offset=0;const local=[],central=[];
 for(const [path,value] of Object.entries(entries)){
  const name=Buffer.from(path),bytes=Buffer.from(value),packed=deflateRawSync(bytes);
  const h=Buffer.alloc(30);h.writeUInt32LE(0x04034b50);h.writeUInt16LE(20,4);h.writeUInt16LE(8,8);h.writeUInt32LE(packed.length,18);h.writeUInt32LE(bytes.length,22);h.writeUInt16LE(name.length,26);
  local.push(h,name,packed);
  const c=Buffer.alloc(46);c.writeUInt32LE(0x02014b50);c.writeUInt16LE(0x314,4);c.writeUInt16LE(20,6);c.writeUInt16LE(8,10);c.writeUInt32LE(packed.length,20);c.writeUInt32LE(bytes.length,24);c.writeUInt16LE(name.length,28);c.writeUInt32LE(0x81a40000,38);c.writeUInt32LE(offset,42);
  central.push(c,name);offset+=h.length+name.length+packed.length;
 }
 const cd=Buffer.concat(central),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(Object.keys(entries).length,8);end.writeUInt16LE(Object.keys(entries).length,10);end.writeUInt32LE(cd.length,12);end.writeUInt32LE(offset,16);
 return Buffer.concat([...local,cd,end]);
}
export function envelope(bytes,version='0.0.55'){
 const payload=Buffer.from(JSON.stringify({kind:'extension',version,sha256:createHash('sha256').update(bytes).digest('hex'),size:bytes.length}));
 return {payload:payload.toString('base64'),signature:sign(null,payload,privateKey).toString('base64')};
}
