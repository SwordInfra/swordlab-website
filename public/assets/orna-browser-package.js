// Browser-only installation uses the same signed immutable ZIP as the
// established direct distribution. No native installer or helper is used.
export const EXTENSION_ID='ilpahamkhcndfjpjjoolljlidffdfgof';
export const UPDATE_KEY='06fNLU0GMOtdb3igXzsmVv3V2tkUVzcGWyCeLam6HVc=';
export const INSTALL_RECORD='orna-browser-install.json';
export const FEED='/api/products/orna/install/update.json';
const maxBytes=64*1024*1024,maxFiles=2000;
const decoder=new TextDecoder('utf-8',{fatal:true});
const from64=value=>Uint8Array.from(atob(value),c=>c.charCodeAt(0));
const hex=bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
const sha256=async bytes=>hex(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)));
export function validVersion(v){
 return typeof v==='string'&&/^(0|[1-9]\d{0,4})(\.(0|[1-9]\d{0,4})){2}$/.test(v)&&v.split('.').every(n=>Number(n)<=65535);
}
export const supportsRelease=v=>validVersion(v)&&v.split('.').some((n,i)=>Number(n)>(i===2?54:0));
export const supportsReceipt=v=>validVersion(v)&&v.split('.').some((n,i)=>Number(n)>(i===2?55:0));
export const validInstallToken=v=>typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(v);
export async function verifyRelease(envelope,pinned=UPDATE_KEY){
 if(typeof envelope?.payload!=='string'||envelope.payload.length>8192||typeof envelope.signature!=='string'||envelope.signature.length>128)throw Error('Invalid signed release');
 const payload=from64(envelope.payload),signature=from64(envelope.signature);
 const key=await crypto.subtle.importKey('raw',from64(pinned),{name:'Ed25519'},false,['verify']);
 if(!await crypto.subtle.verify('Ed25519',key,signature,payload))throw Error('Invalid release signature');
 const release=JSON.parse(decoder.decode(payload));
 if(release.kind!=='extension'||!supportsRelease(release.version)||!(/^[a-f0-9]{64}$/.test(release.sha256))||!Number.isSafeInteger(release.size)||release.size<=0||release.size>maxBytes)throw Error('Unsupported release metadata');
 return release;
}
async function readBounded(response,limit){
 if(!response.ok||!response.body)throw Error('Orna release unavailable. Try again later.');
 const reader=response.body.getReader(),chunks=[];let size=0;
 try{
  while(true){const {value,done}=await reader.read();if(done)break;
   size+=value.byteLength;if(size>limit)throw Error('Release exceeds size limit');chunks.push(value);
  }
 }catch(error){await reader.cancel().catch(()=>{});throw error;}
 finally{reader.releaseLock();}
 const bytes=new Uint8Array(size);let at=0;for(const chunk of chunks){bytes.set(chunk,at);at+=chunk.length;}return bytes;
}
export async function fetchRelease(fetcher=fetch){
 const response=await fetcher(FEED,{cache:'no-store',signal:AbortSignal.timeout(20000)});
 return verifyRelease(JSON.parse(decoder.decode(await readBounded(response,16384))));
}
export function archivePath(release){return '/api/products/orna/install/releases/'+release.sha256+'/Orna-Extension-'+release.version+'.zip';}
export async function fetchTree(release,fetcher=fetch){
 const response=await fetcher(archivePath(release),{signal:AbortSignal.timeout(120000)});
 return extractRelease(await readBounded(response,release.size),release);
}
export function validatePath(path){
 if(typeof path!=='string'||path.length>512||!path||path.split('/').some(p=>!p||p.length>255||! /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(p)||p.endsWith('.')||/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(p)))throw Error('Unsafe archive path');
 if(!['manifest.json','installed-version.json'].includes(path)&&! /^(src|vendor|_locales)\//.test(path))throw Error('Unexpected archive path');
 return path;
}
// Strictly accept the reproducible, single-disk, non-ZIP64 format emitted by
// Orna's release builder. Verify the signed SHA-256 *before* decompression.
export async function extractRelease(bytes,release,identity=EXTENSION_ID){
 if(bytes.byteLength!==release.size)throw Error('Archive size mismatch');
 if(await sha256(bytes)!==release.sha256)throw Error('Archive digest mismatch');
 const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 const u16=n=>view.getUint16(n,true),u32=n=>view.getUint32(n,true);
 const require=(ok)=>{if(!ok)throw Error('Invalid release ZIP');};
 const end=bytes.length-22;
 require(end>=0&&u32(end)===0x06054b50&&u16(end+4)===0&&u16(end+6)===0&&u16(end+20)===0);
 const count=u16(end+10),cdSize=u32(end+12),cdStart=u32(end+16);
 require(count>0&&count<=maxFiles&&u16(end+8)===count&&cdStart+cdSize===end);
 let cursor=cdStart,total=0,localEnd=0;const tree=new Map(),seen=new Set(),dirs=new Map();
 for(let i=0;i<count;i++){
  require(cursor+46<=end&&u32(cursor)===0x02014b50);
  const flags=u16(cursor+8),method=u16(cursor+10),crc=u32(cursor+16),compressed=u32(cursor+20),size=u32(cursor+24);
  const nameLen=u16(cursor+28),extra=u16(cursor+30),comment=u16(cursor+32),offset=u32(cursor+42);
  require((flags===0||flags===0x800)&&(method===0||method===8)&&extra===0&&comment===0&&u16(cursor+34)===0&&(u32(cursor+38)>>>28)===8);
  require(nameLen>0&&cursor+46+nameLen<=end&&offset===localEnd&&offset+30<=cdStart);
  const name=validatePath(decoder.decode(bytes.subarray(cursor+46,cursor+46+nameLen))),fold=name.toLowerCase();
  require(!seen.has(fold)&&!dirs.has(fold));seen.add(fold);
  const parts=name.split('/');
  for(let d=1;d<parts.length;d++){
   const prefix=parts.slice(0,d).join('/'),lower=prefix.toLowerCase();
   require(!seen.has(lower)&&(!dirs.has(lower)||dirs.get(lower)===prefix));dirs.set(lower,prefix);
  }
  require(u32(offset)===0x04034b50&&u16(offset+6)===flags&&u16(offset+8)===method&&u32(offset+14)===crc&&u32(offset+18)===compressed&&u32(offset+22)===size&&u16(offset+26)===nameLen&&u16(offset+28)===0);
  const start=offset+30+nameLen;localEnd=start+compressed;
  require(localEnd<=cdStart&&decoder.decode(bytes.subarray(offset+30,start))===name&&(total+=size)<=maxBytes);
  const data=bytes.subarray(start,localEnd);
  let expanded;
  if(method===0){require(compressed===size);expanded=new Uint8Array(data);}
  else{
   const stream=new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
   expanded=await readBounded(new Response(stream),size);
  }
  require(expanded.length===size);
  tree.set(name,expanded);cursor+=46+nameLen;
 }
 require(cursor===end&&localEnd===cdStart);
 const manifest=JSON.parse(decoder.decode(tree.get('manifest.json')));
 const marker=JSON.parse(decoder.decode(tree.get('installed-version.json')));
 if(manifest.version!==release.version||marker.version!==release.version||manifest.manifest_version!==3)throw Error('Invalid release version');
 const hash=await sha256(from64(manifest.key));
 const derived=hash.slice(0,32).replace(/[0-9a-f]/g,n=>String.fromCharCode(97+parseInt(n,16)));
 if(derived!==identity)throw Error('Invalid extension identity');
 return tree;
}
async function fileHandle(root,path,create){
 validatePath(path);
 const parts=path.split('/'),name=parts.pop();let dir=root;
 for(const part of parts)dir=await dir.getDirectoryHandle(part,{create});
 return dir.getFileHandle(name,{create});
}
async function writeVerified(root,path,data){
 const file=path===INSTALL_RECORD?await root.getFileHandle(path,{create:true}):await fileHandle(root,path,true),writer=await file.createWritable();
 try{await writer.write(data);await writer.close();}
 catch(error){await writer.abort().catch(()=>{});throw error;}
 const actual=new Uint8Array(await (await file.getFile()).arrayBuffer());
 if(actual.length!==data.length||actual.some((b,i)=>b!==data[i]))throw Error('File verification failed: '+path);
}
export async function installRelease(root,tree,{onProgress=()=>{},release}={}){
 // Never overwrite a previous installation or arbitrary user files.
 for await(const _ of root.values())throw Error('Choose an empty folder for Orna.');
 const receipt=release&&supportsReceipt(release.version)?{schema:1,token:crypto.randomUUID(),release:{kind:release.kind,version:release.version,sha256:release.sha256,size:release.size}}:null;
 const total=tree.size+(receipt?1:0);
 const paths=[...tree.keys()].filter(path=>path!=='manifest.json');
 let completed=0;
 for(let i=0;i<paths.length;i+=12){
  const results=await Promise.allSettled(paths.slice(i,i+12).map(async path=>{await writeVerified(root,path,tree.get(path));onProgress(++completed,total);}));
  const failed=results.find(result=>result.status==='rejected');if(failed)throw failed.reason;
 }
 if(receipt){
  await writeVerified(root,INSTALL_RECORD,new TextEncoder().encode(JSON.stringify(receipt)));
  onProgress(++completed,total);
 }
 await writeVerified(root,'manifest.json',tree.get('manifest.json'));onProgress(++completed,total);
 return receipt;
}
