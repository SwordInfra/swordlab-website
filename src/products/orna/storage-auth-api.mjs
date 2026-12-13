import {storageOAuthConfig} from './storage-oauth.mjs';
import {beginStorageAuthorization,consumeStorageAuthorization,completeStorageAuthorization,listStorageConnections} from './storage-connections.mjs';
import {getEntitlements} from './billing.mjs';
import {ornaActivationRequired} from './membership.mjs';

const base='/api/products/orna/storage-auth/v1';
const providers=['google_drive','dropbox'];
const callbackPattern=/^\/api\/products\/orna\/storage-auth\/v1\/callback\/(google_drive|dropbox)$/;
const headers={'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'};
const json=(body,status=200)=>Response.json(body,{status,headers});
const error=(status,code)=>json({error:code},status);
export const storageAuthPath=path=>path===base+'/connections'||path===base+'/authorize'||callbackPattern.test(path);
const redirect=(provider,result)=>new Response(null,{status:303,headers:{...headers,Location:'/console/orna/?storage_auth='+result+'&provider='+provider}});
const validSession=session=>Boolean(session?.user?.emailVerified&&session.user.id&&session.session?.id);

function keyring(env){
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
function configured(env,provider,ring){
  if(!ring)return false;
  try{storageOAuthConfig(env,provider);return true;}catch{return false;}
}
async function inputProvider(request){
  if(request.headers.get('content-type')?.split(';')[0].trim()!=='application/json')return null;
  const reader=request.body?.getReader();if(!reader)return null;
  let length=0,body='';const decoder=new TextDecoder('utf-8',{fatal:true});
  try{
    for(;;){const {done,value}=await reader.read();if(done)break;length+=value.byteLength;if(length>1024)return null;body+=decoder.decode(value,{stream:true});}
    const input=JSON.parse(body+decoder.decode());
    return input&&typeof input==='object'&&!Array.isArray(input)&&Object.keys(input).length===1&&providers.includes(input.provider)?input.provider:null;
  }catch{return null;}finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}

// The Worker supplies cookie-authenticated web session and product membership
// functions. Provider operations are injectable for isolated unit tests only.
export async function storageAuthorizationRequest(request,env,{
  getSession,productAccess,
  entitled=async id=>(await getEntitlements(env.AUTH_DB,id)).effective_plan==='pro',
  list=listStorageConnections,begin=beginStorageAuthorization,complete=completeStorageAuthorization,consume=consumeStorageAuthorization
}){
  const url=new URL(request.url),path=url.pathname,callback=callbackPattern.exec(path);
  if(!storageAuthPath(path))return error(404,'not_found');
  if(url.origin!=='https://swordlab.dev')return error(403,'invalid_origin');
  const start=path===base+'/authorize';
  if(request.method!==(start?'POST':'GET'))return error(405,'method_not_allowed');
  if(start&&request.headers.get('origin')!==url.origin)return error(403,'invalid_origin');
  if(!callback&&url.search)return error(400,'invalid_request');
  const provider=callback?.[1];
  try{
    const session=await getSession();
    if(!validSession(session))return callback?redirect(provider,'sign_in_required'):error(401,'sign_in_required');
    if(!await productAccess(session.user.id))return callback?redirect(provider,'failed'):json(ornaActivationRequired,403);
    const ring=keyring(env);
    if(path===base+'/connections')return json({
      providers:providers.map(p=>({provider:p,configured:configured(env,p,ring)})),
      connections:await list(env.AUTH_DB,session.user.id)
    });
    if(start){
      const p=await inputProvider(request);
      if(!p)return error(400,'invalid_request');
      if(!await entitled(session.user.id))return error(403,'pdf_storage_not_entitled');
      if(!configured(env,p,ring))return error(503,'storage_oauth_unconfigured');
      return json({authorization_url:await begin(env.AUTH_DB,env,session,p)});
    }
    if(!await entitled(session.user.id)||!configured(env,provider,ring))return redirect(provider,'failed');
    const q=url.searchParams;
    if(url.search.length>16384||q.getAll('state').length!==1||q.getAll('code').length>1||q.getAll('error').length>1)return redirect(provider,'failed');
    const state=q.get('state'),code=q.get('code'),denial=q.get('error');
    if(!/^[A-Za-z0-9_-]{43}$/.test(state||'')||q.has('code')===q.has('error'))return redirect(provider,'failed');
    if(denial){
      const consumed=await consume(env.AUTH_DB,session,provider,state);
      return redirect(provider,consumed&&denial==='access_denied'?'cancelled':'failed');
    }
    if(!code||code.length>8192)return redirect(provider,'failed');
    const saved=await complete(env.AUTH_DB,env,ring.keys,ring.version,session,provider,state,code);
    return redirect(provider,saved?'connected':'failed');
  }catch{return callback?redirect(provider,'failed'):error(503,'storage_auth_unavailable');}
}
