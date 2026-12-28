import {pageSession} from '../../shared/auth/auth.mjs';
import {pageSnapshot} from './console-snapshot.mjs';
import {ornaActivationRequired,membershipStatement,ornaProductAccessAllowed} from './membership.mjs';
import {clearStatements,clearView} from './cloud-clear.mjs';
import {translationConfigRequest,translationStatement} from './translation-config.mjs';
import {connectionQueries,connectionView} from './storage-auth-api.mjs';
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
function statements(db,id,view,now,checkout){
  if(view==='data')return clearStatements(db,id);
  if(view==='reading')return [translationStatement(db,id)];
  if(view==='authorizations')return connectionQueries(db,id);
  const identity=identityStatement(db,id);
  if(view==='devices')return [identity,...onlineStatements(db,id,now)];
  if(view==='subscription')return [identity,...trialQueries(db,id),...(checkout?[reservationStatement(db,id)]:[])];
  return [identity,settingsStatement(db,id),usageStatement(db,id),...entitlementStatements(db,[id])];
}

async function render(results,env,id,view,now,enabled,settingsView){
  if(view==='data')return {'data/v1/clear':clearView(id,results)};
  if(view==='authorizations')return {'storage-auth/v1/connections':connectionView(env,results)};
  if(view==='reading'){
    const result=await translationConfigRequest({env,userId:id,method:'GET',snapshot:first(results[0])});
    if(!result.ok)return result;
    return {'translation/config':await result.json()};
  }
  const [linked,...rows]=results;
  if(view==='devices'){
    return {devices:onlineView(rows),[retainKey]:retain(env,first(linked))};
  }
  if(view==='subscription'){
    const checkout=enabled?first(rows.pop()):null;
    const status=trialStatus(rows,now);
    if(status.reason==='account_ineligible')return json({error:'trial_ineligible'},403);
    return {'billing/v1/trial':status,[retainKey]:retain(env,first(linked)),
      ...(enabled?{'billing/v1/checkout':checkoutView(env,{linked:first(linked),checkout,subscription:first(rows[1])})}:{})};
  }
  const [settings,usage,subscription,trial,grant]=rows.map(first);
  const billing=resolveEntitlements(subscription,trial,now,grant);
  return {settings:settingsView(settingsResponse(id,settings),billing,{allowed:billing.entitlements.capabilities.cloud_sync}),
    'billing/v1/cloud-usage':cloudUsageView(usage,billing,now),[retainKey]:retain(env,first(linked))};
}

export async function openConsole(request,env,url,settingsView){
  const view=url.pathname.slice(openPath.length);
  if(!views.has(view)||url.search)return json({error:'not_found'},404);
  if(request.method!=='GET')return json({error:'method_not_allowed'},405);
  const now=Date.now(),timing={};
  const enabled=view==='subscription'&&checkoutEnabled(env)&&liveConfiguration(env).ready;
  const gated=view!=='data',legacy=gated&&env.ORNA_ADMISSION_MODE===undefined;
  const select=(db,id)=>[
    ...(gated&&!legacy?[membershipStatement(db,id)]:[]),
    ...statements(db,id,view,now,enabled)
  ];
  const snapshot=pageSnapshot(env.AUTH_DB,select,timing);
  const {headers,response:session}=await pageSession({...env,AUTH_DB:snapshot.db},url.origin,request,timing);
  const user=session?.user;
  if(!user?.emailVerified||!user.id||!session.session?.id)return json({error:'sign_in_required'},401);
  if(legacy&&!await ornaProductAccessAllowed(env,user.id))return json(ornaActivationRequired,403);
  const rows=await snapshot.rows(session);
  if(gated&&!legacy){
    const access=first(rows.shift());
    if(!access)throw Error('membership_unavailable');
    if(access.enforced&&!access.member)return json(ornaActivationRequired,403);
  }
  const reads=await render(rows,env,user.id,view,now,enabled,settingsView);
  if(reads instanceof Response)return reads;
  const response=json({user:{id:user.id,name:user.name,emailVerified:true},reads});
  response.headers.set('Server-Timing',`snapshot;dur=${timing.snapshot}, init;dur=${timing.init}, total;dur=${Date.now()-now}`);
  for(const cookie of headers.getSetCookie())response.headers.append('Set-Cookie',cookie);
  return response;
}
