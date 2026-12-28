import {revokeStorageAccess} from './storage-token-lifecycle.mjs';
import {storageOAuthConfig,storageKeyring} from './storage-oauth.mjs';
import {beginStorageAuthorization,consumeStorageAuthorization,completeStorageAuthorization,listStorageConnections,connectionsStatement} from './storage-connections.mjs';
import {getEntitlements,entitlementStatements,resolveEntitlements} from './billing.mjs';
import {ornaActivationRequired} from './membership.mjs';

const base='/api/products/orna/storage-auth/v1';
const providers=['google_drive','dropbox'];
const callbackPattern=/^\/api\/products\/orna\/storage-auth\/v1\/callback\/(google_drive|dropbox)$/;
const headers={'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'};
const json=(body,status=200)=>Response.json(body,{status,headers});
const error=(status,code)=>json({error:code},status);
export const storageAuthPath=path=>path===base+'/connections'||path===base+'/authorize'||path===base+'/revoke'||callbackPattern.test(path);
const redirect=(provider,result)=>new Response(null,{status:303,headers:{...headers,Location:'/console/orna/authorizations/?storage_auth='+result+'&provider='+provider}});
const validSession=session=>Boolean(session?.user?.emailVerified&&session.user.id&&session.session?.id);

function configured(env,provider,ring){
  if(!ring)return false;
  try{storageOAuthConfig(env,provider);return true;}catch{return false;}
}
async function readInput(request){
  if(request.headers.get('content-type')?.split(';')[0].trim()!=='application/json')return null;
  const reader=request.body?.getReader();if(!reader)return null;
  let length=0,body='';const decoder=new TextDecoder('utf-8',{fatal:true});
  try{
    for(;;){const {done,value}=await reader.read();if(done)break;length+=value.byteLength;if(length>1024)return null;body+=decoder.decode(value,{stream:true});}
    const input=JSON.parse(body+decoder.decode());
    return input&&typeof input==='object'&&!Array.isArray(input)?input:null;
  }catch{return null;}finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
}

// The Worker supplies cookie-authenticated web session and product membership
// functions. Provider operations are injectable for isolated unit tests only.
export async function storageAuthorizationRequest(request,env,{
  getSession,productAccess,reader,
  entitled=async id=>(await getEntitlements(env.AUTH_DB,id)).effective_plan==='pro',
  list=listStorageConnections,begin=beginStorageAuthorization,complete=completeStorageAuthorization,consume=consumeStorageAuthorization,revoke=revokeStorageAccess
}){
  const url=new URL(request.url),path=url.pathname,callback=callbackPattern.exec(path);
  if(!storageAuthPath(path))return error(404,'not_found');
  if(url.origin!=='https://swordlab.dev')return error(403,'invalid_origin');
  const start=path===base+'/authorize';
  const remove=path===base+'/revoke';
  if(request.method!==((start||remove)?'POST':'GET'))return error(405,'method_not_allowed');
  if((start||remove)&&request.headers.get('origin')!==url.origin)return error(403,'invalid_origin');
  if(!callback&&url.search)return error(400,'invalid_request');
  const provider=callback?.[1];
  try{
    const session=await getSession();
    if(!validSession(session))return callback?redirect(provider,'sign_in_required'):error(401,'sign_in_required');
    const overview=(can_authorize,connections)=>{
      const ring=storageKeyring(env);
      return json({can_authorize,providers:providers.map(p=>({provider:p,configured:configured(env,p,ring)})),connections});
    };
    if(reader&&path===base+'/connections'){
      const id=session.user.id;
      return await reader.read(id,async db=>json(await connectionOverview(db,id,env)),()=>json(ornaActivationRequired,403));
    }
    if(!await productAccess(session.user.id))return callback?redirect(provider,'failed'):json(ornaActivationRequired,403);
    if(path===base+'/connections')return overview(await entitled(session.user.id),await list(env.AUTH_DB,session.user.id));
    const ring=storageKeyring(env);
    if(remove){
      const input=await readInput(request);
      if(!input||Object.keys(input).length!==4||!providers.includes(input.provider)||typeof input.connection_id!=='string'||! /^[A-Za-z0-9_-]{43}$/.test(input.connection_id)||!Number.isSafeInteger(input.expected_version)||input.expected_version<1||input.confirm!==true)return error(400,'invalid_request');
      if(!configured(env,input.provider,ring))return error(503,'storage_oauth_unconfigured');
      await revoke(env.AUTH_DB,env,ring,session,input.provider,input.connection_id,input.expected_version);
      return json({status:'disconnected'});
    }
    if(start){
      const input=await readInput(request);
      if(!input||Object.keys(input).length!==1||!providers.includes(input.provider))return error(400,'invalid_request');
      const p=input.provider;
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
  }catch(e){
    if(remove&&['storage_connection_busy','storage_connection_changed','storage_connection_invalid'].includes(e.message))return error(409,e.message);
    return callback?redirect(provider,'failed'):error(503,'storage_auth_unavailable');
  }
}

export async function connectionOverview(db,id,env){
  return connectionView(env,await db.batch(connectionQueries(db,id)));
}
export const connectionQueries=(db,id)=>[connectionsStatement(db,id),...entitlementStatements(db,[id])];
export function connectionView(env,[links,...grants]){
  const [subscription,trial,grant]=grants.map(r=>r.results[0]??null);
  const ring=storageKeyring(env);
  return {
    can_authorize:resolveEntitlements(subscription,trial,Date.now(),grant).effective_plan==='pro',
    providers:providers.map(p=>({provider:p,configured:configured(env,p,ring)})),
    connections:links.results
  };
}
