import {pageSession} from '../../shared/auth/auth.mjs';
import {consoleReader} from './console-read.mjs';
import {ornaActivationRequired} from './membership.mjs';
import {clearStatus} from './cloud-clear.mjs';
import {translationConfigRequest,translationStatement} from './translation-config.mjs';
import {connectionOverview} from './storage-auth-api.mjs';
import {onlineStatements,onlineView} from './online-leases.mjs';
import {trialQueries,trialStatus,resolveEntitlements,entitlementStatements,checkoutEnabled} from './billing.mjs';
import {settingsStatement,settingsResponse} from './settings.mjs';
import {usageStatement,cloudUsageView} from './live-billing-ui.mjs';
import {liveConfiguration,retainView} from './paddle-live.mjs';
import {identityStatement,reservationStatement,checkoutView} from './paddle-live-checkout.mjs';

export const openPath='/api/products/orna/console/v1/open/';
const views=new Set(['cloud','reading','subscription','devices','authorizations','data']);
const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const first=row=>row.results[0]??null;
const retainKey='retain/v1/initialize';
function retain(env,identity){
  // A provider configuration failure must not block the actual settings.
  try{return retainView(env,identity);}catch{return {initialize:null};}
}

// Each view is a fixed projection, never a list of caller-supplied URLs,
// statements or IDs. All its results come from the same gated snapshot.
async function memberView(db,env,id,view,settingsView){
  const now=Date.now();
  if(view==='reading'){
    const [row]=await db.batch([translationStatement(db,id)]);
    const result=await translationConfigRequest({env,userId:id,method:'GET',snapshot:first(row)});
    if(!result.ok)return result;
    return {'translation/config':await result.json()};
  }
  if(view==='authorizations')return {'storage-auth/v1/connections':await connectionOverview(db,id,env)};
  const identity=identityStatement(db,id);
  if(view==='devices'){
    const [linked,...rows]=await db.batch([identity,...onlineStatements(db,id,now)]);
    return {devices:onlineView(rows),[retainKey]:retain(env,first(linked))};
  }
  if(view==='subscription'){
    const enabled=checkoutEnabled(env)&&liveConfiguration(env).ready;
    const [linked,...rows]=await db.batch([identity,...trialQueries(db,id),...(enabled?[reservationStatement(db,id)]:[])]);
    const checkout=enabled?first(rows.pop()):null;
    const status=trialStatus(rows,now);
    if(status.reason==='account_ineligible')return json({error:'trial_ineligible'},403);
    return {'billing/v1/trial':status,[retainKey]:retain(env,first(linked)),
      ...(enabled?{'billing/v1/checkout':checkoutView(env,{linked:first(linked),checkout,subscription:first(rows[1])})}:{})};
  }
  const [linked,settings,usage,subscription,trial,grant]=(await db.batch([
    identity,settingsStatement(db,id),usageStatement(db,id),...entitlementStatements(db,[id])
  ])).map(first);
  const billing=resolveEntitlements(subscription,trial,now,grant);
  return {settings:settingsView(settingsResponse(id,settings),billing,{allowed:billing.entitlements.capabilities.cloud_sync}),
    'billing/v1/cloud-usage':cloudUsageView(usage,billing,now),[retainKey]:retain(env,linked)};
}

export async function openConsole(request,env,url,settingsView){
  const view=url.pathname.slice(openPath.length);
  if(!views.has(view)||url.search)return json({error:'not_found'},404);
  if(request.method!=='GET')return json({error:'method_not_allowed'},405);
  const timing={},reader=consoleReader(env,timing);
  const {headers,response:session}=await reader.session(()=>pageSession(env,url.origin,request,timing));
  const user=session?.user;
  if(!user?.emailVerified||!user.id||!session.session?.id)return json({error:'sign_in_required'},401);
  const reads=view==='data'
    ?{'data/v1/clear':await reader.database(()=>clearStatus(env.AUTH_DB,session))}
    :await reader.read(user.id,db=>memberView(db,env,user.id,view,settingsView),()=>json(ornaActivationRequired,403));
  if(reads instanceof Response)return reads;
  const response=reader.finish(json({user:{id:user.id,name:user.name,emailVerified:true},reads}));
  for(const cookie of headers.getSetCookie())response.headers.append('Set-Cookie',cookie);
  return response;
}
