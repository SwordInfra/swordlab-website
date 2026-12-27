import {sha256} from '@noble/hashes/sha2.js';
import {bytesToHex,hexToBytes} from '@noble/hashes/utils.js';

// Stable v1 serialization of SHA-256 compression state, byte count and
// partial block. The pinned noble 2.4.0 implementation exposes these
// internals in JS; regression vectors guard upgrades. Never serialize an
// entire hash object or persist plaintext partial source bytes.
const fail=code=>Error(code);
function restore(state,offset){
  const h=sha256.create();
  if(offset===0&&state===null)return h;
  try{
    const s=JSON.parse(state);
    if(!Array.isArray(s)||s.length!==4||s[0]!==1||s[1]!==offset||
      !Array.isArray(s[2])||s[2].length!==8||s[2].some(x=>!Number.isInteger(x)||x<0||x>0xffffffff)||
      typeof s[3]!=='string'||s[3].length!==(offset%64)*2||!/^[0-9a-f]*$/.test(s[3]))throw Error();
    h.set(...s[2]);h.length=offset;h.pos=offset%64;h.buffer.set(hexToBytes(s[3]));
    return h;
  }catch{h.destroy();throw fail('pdf_source_hash_invalid');}
}
export function advanceSourceHash(state,hashed,offset,bytes,size,expected){
  if(!Number.isSafeInteger(hashed)||hashed<0||hashed>size||!Number.isSafeInteger(offset)||offset<0||
    !(bytes instanceof Uint8Array)||offset+bytes.length>size||offset>hashed)throw fail('pdf_upload_offset_changed');
  const h=restore(state,hashed);
  try{
    const end=offset+bytes.length;
    if(end>hashed)h.update(bytes.subarray(hashed-offset));
    const next=Math.max(hashed,end);
    const snapshot=JSON.stringify([1,next,h.get().map(x=>x>>>0),bytesToHex(h.buffer.subarray(0,h.pos))]);
    const checksum=next===size?bytesToHex(h.digest()):null;
    if(checksum!==null&&checksum!==expected)throw fail('drive_integrity_mismatch');
    return {state:snapshot,offset:next,checksum};
  }finally{h.destroy();}
}
