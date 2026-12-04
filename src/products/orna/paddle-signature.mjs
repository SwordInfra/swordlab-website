// Shared raw-body verification. Identical algorithm for sandbox and production.
const encoder=new TextEncoder();
export async function verifyPaddleSignature(raw,header,secret,now=Date.now()){
  if(!header||header.length>4096||!secret)return false;
  const parts=header.split(';').map(p=>p.trim());
  const timestamps=parts.filter(p=>p.startsWith('ts=')).map(p=>p.slice(3));
  if(timestamps.length!==1||!/^\d{1,12}$/.test(timestamps[0]))return false;
  const ts=timestamps[0],seconds=Number(ts);
  if(Math.abs(Math.floor(now/1000)-seconds)>300)return false;
  const sigs=parts.filter(p=>p.startsWith('h1=')).map(p=>p.slice(3)).filter(p=>/^[0-9a-f]{64}$/i.test(p));
  if(!sigs.length||sigs.length>8)return false;
  const prefix=encoder.encode(ts+':'),message=new Uint8Array(prefix.length+raw.length);
  message.set(prefix);message.set(raw,prefix.length);
  const key=await crypto.subtle.importKey('raw',encoder.encode(secret),{name:'HMAC',hash:'SHA-256'},false,['verify']);
  for(const sig of sigs){
    const bytes=Uint8Array.from(sig.match(/../g),x=>parseInt(x,16));
    if(await crypto.subtle.verify('HMAC',key,bytes,message))return true;
  }
  return false;
}
