// Server-only primitives for third-party PDF storage authorization.
// No credentials are exposed by the settings API or extension.
const encoder=new TextEncoder();
const decoder=new TextDecoder('utf-8',{fatal:true});
const providers=Object.freeze({
  google_drive:Object.freeze({
    authorize:'https://accounts.google.com/o/oauth2/v2/auth',
    token:'https://oauth2.googleapis.com/token',
    account:'https://www.googleapis.com/drive/v3/about?fields=user(permissionId,emailAddress,displayName)',
    clientId:'ORNA_GOOGLE_DRIVE_CLIENT_ID',
    clientSecret:'ORNA_GOOGLE_DRIVE_CLIENT_SECRET',
    scope:'https://www.googleapis.com/auth/drive.file',
    extra:{access_type:'offline',prompt:'consent'}
  }),
  dropbox:Object.freeze({
    authorize:'https://www.dropbox.com/oauth2/authorize',
    token:'https://api.dropboxapi.com/oauth2/token',
    account:'https://api.dropboxapi.com/2/users/get_current_account',
    clientId:'ORNA_DROPBOX_CLIENT_ID',
    clientSecret:'ORNA_DROPBOX_CLIENT_SECRET',
    scope:'account_info.read files.content.read files.content.write files.metadata.read',
    extra:{token_access_type:'offline'}
  })
});
const base64url=bytes=>btoa(Array.from(bytes,b=>String.fromCharCode(b)).join('')).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
function decode(value,maxLength){
  if(typeof value!=='string'||!value.length||value.length>maxLength||!/^[A-Za-z0-9_-]+$/.test(value))throw Error('invalid_encoding');
  const bytes=Uint8Array.from(atob(value.replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
  if(base64url(bytes)!==value)throw Error('invalid_encoding');
  return bytes;
}
const random=size=>crypto.getRandomValues(new Uint8Array(size));
const hash=async value=>base64url(new Uint8Array(await crypto.subtle.digest('SHA-256',encoder.encode(value))));
const validRandom=value=>typeof value==='string'&&/^[A-Za-z0-9_-]{43}$/.test(value);
const validProvider=provider=>typeof provider==='string'&&Object.hasOwn(providers,provider);

export async function createOAuthAttempt(){
  const state=base64url(random(32)),verifier=base64url(random(32));
  return {state,verifier,stateHash:await hash(state),challenge:await hash(verifier)};
}
export function storageOAuthConfig(env,provider){
  if(!validProvider(provider))throw Error('storage_provider_invalid');
  const config=providers[provider];
  if(typeof env?.[config.clientId]!=='string'||!env[config.clientId].trim()||
    typeof env?.[config.clientSecret]!=='string'||!env[config.clientSecret].trim())throw Error('storage_oauth_unconfigured');
  return {...config,clientId:env[config.clientId],clientSecret:env[config.clientSecret],redirectUri:'https://swordlab.dev/api/products/orna/storage-auth/v1/callback/'+provider};
}
export function authorizationUrl(env,provider,attempt){
  const config=storageOAuthConfig(env,provider);
  if(!validRandom(attempt?.state)||!validRandom(attempt?.challenge))throw Error('storage_oauth_attempt_invalid');
  const url=new URL(config.authorize);
  url.search=new URLSearchParams({
    client_id:config.clientId,
    redirect_uri:config.redirectUri,
    response_type:'code',scope:config.scope,state:attempt.state,
    code_challenge:attempt.challenge,code_challenge_method:'S256',...config.extra
  }).toString();
  return url.href;
}

// Use a dedicated versioned keyring rather than the Better Auth secret.
// Bind ciphertext to the immutable external identity and internal owner.
// JSON tuple serialization prevents ambiguous concatenations.
const validVersion=version=>typeof version==='string'&&/^v[1-9][0-9]{0,5}$/.test(version);
function aad(binding,version){
  const {userId,provider,connectionId,externalAccountId}=binding??{};
  if(!validProvider(provider)||![userId,connectionId,externalAccountId].every(v=>typeof v==='string'&&v.length>0&&v.length<=1024))throw Error('invalid_binding');
  return encoder.encode(JSON.stringify(['orna-storage-refresh-v1',version,userId,provider,connectionId,externalAccountId]));
}
async function aesKey(keys,version,usage){
  if(!validVersion(version)||!keys||typeof keys!=='object'||!Object.hasOwn(keys,version))throw Error('invalid_key');
  const raw=decode(keys[version],43);
  if(raw.length!==32)throw Error('invalid_key');
  return crypto.subtle.importKey('raw',raw,{name:'AES-GCM'},false,[usage]);
}
export async function seal(keys,version,associatedData,token){
  if(typeof token!=='string'||!token.length||encoder.encode(token).length>8192)throw Error('invalid_token');
  const key=await aesKey(keys,version,'encrypt'),iv=random(12);
  const encrypted=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:associatedData,tagLength:128},key,encoder.encode(token));
  return [version,base64url(iv),base64url(new Uint8Array(encrypted))].join('.');
}
export async function unseal(keys,associatedData,envelope){
  if(typeof envelope!=='string'||envelope.length>11000)throw Error('invalid_envelope');
  const parts=envelope.split('.');
  if(parts.length!==3)throw Error('invalid_envelope');
  const [version,nonce,ciphertext]=parts;
  const iv=decode(nonce,16),bytes=decode(ciphertext,10944);
  if(iv.length!==12||bytes.length<17||bytes.length>8208)throw Error('invalid_envelope');
  const key=await aesKey(keys,version,'decrypt');
  return decoder.decode(await crypto.subtle.decrypt({name:'AES-GCM',iv,additionalData:associatedData(version),tagLength:128},key,bytes));
}
export async function encryptRefreshToken(keys,version,binding,token){
  try{return await seal(keys,version,aad(binding,version),token);}
  catch{throw Error('storage_credential_invalid');}
}
export async function decryptRefreshToken(keys,binding,envelope){
  try{return await unseal(keys,version=>aad(binding,version),envelope);}
  catch{throw Error('storage_credential_invalid');}
}
function uploadAad(binding,version,purpose='orna-storage-upload-session-v1'){
  const {userId,provider,connectionId,recordKey,uploadId}=binding??{};
  if(!validProvider(provider)||typeof userId!=='string'||!userId.length||userId.length>1024||
    !validRandom(connectionId)||!validRandom(recordKey)||typeof uploadId!=='string'||! /^[a-f0-9-]{36}$/.test(uploadId))throw Error('invalid_binding');
  return encoder.encode(JSON.stringify([purpose,version,userId,provider,connectionId,recordKey,uploadId]));
}
export async function encryptUploadSession(keys,version,binding,session){
  try{return await seal(keys,version,uploadAad(binding,version),session);}
  catch{throw Error('storage_session_invalid');}
}
export async function decryptUploadSession(keys,binding,envelope){
  try{return await unseal(keys,version=>uploadAad(binding,version),envelope);}
  catch{throw Error('storage_session_invalid');}
}

export async function encryptSourceHash(keys,version,binding,state){
  try{return await seal(keys,version,uploadAad(binding,version,'orna-storage-source-hash-v1'),state);}
  catch{throw Error('pdf_source_hash_invalid');}
}
export async function decryptSourceHash(keys,binding,state){
  try{return await unseal(keys,version=>uploadAad(binding,version,'orna-storage-source-hash-v1'),state);}
  catch{throw Error('pdf_source_hash_invalid');}
}

export function storageKeyring(env){
  try{
    const raw=env.ORNA_STORAGE_KEYRING,version=env.ORNA_STORAGE_KEY_VERSION;
    if(typeof raw!=='string'||raw.length>16384||!/^v[1-9][0-9]{0,5}$/.test(version||''))return null;
    const keys=JSON.parse(raw);
    if(!keys||Array.isArray(keys)||typeof keys!=='object'||!Object.hasOwn(keys,version))return null;
    for(const [v,k] of Object.entries(keys)){
      if(!/^v[1-9][0-9]{0,5}$/.test(v)||typeof k!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(k))return null;
      const bytes=atob(k.replace(/-/g,'+').replace(/_/g,'/'));
      if(bytes.length!==32||btoa(bytes).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'')!==k)return null;
    }
    return {keys,version};
  }catch{return null;}
}
