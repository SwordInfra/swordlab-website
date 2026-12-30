import {createAuth} from '../../shared/auth/auth.mjs';
import {prepareDevice,nativeClient} from '../../shared/auth/extension.mjs';
import {validClientIp} from './online-leases.mjs';
import {shelfRequirements} from './shelf.mjs';
import {admissionMode,activateOrnaAdmission,getOrnaAdmission} from './admission.mjs';
import {ornaProductAccessAllowed} from './membership.mjs';
import {readingAccess,readingBatch} from './reading-reset.mjs';
import {effectivePlanSql,getEntitlements} from './billing.mjs';
import {enableSyncStatement} from './settings.mjs';
import {libraryConsentStatement} from './library.mjs';

const json=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
const error=(status,code)=>json({error:code},status);
const invalid=()=>error(400,'invalid_request');
const denied=()=>error(401,'sign_in_required');

const counter=value=>Number.isSafeInteger(value)&&value>=0;
function validAction(body){
  const fields=['client_id','grant_type','email','password','platform','action'];
  if(body.action==='enable_sync'){
    if(!counter(body.reset_version)||!counter(body.settings_updated_at))return false;
    fields.push('reset_version','settings_updated_at');
  }else if(body.action!==undefined&&body.action!=='activate')return false;
  return Object.keys(body).every(key=>fields.includes(key));
}

async function activate(env,id,request){
  const db=env.AUTH_DB;
  if(await ornaProductAccessAllowed(env,id))return;
  const reset=await readingAccess(db,id,request,false);
  if(reset.error)return error(409,reset.error);
  const mode=await admissionMode(env);
  if(!mode)return error(403,'orna_activation_required');
  // As in the console, only the verified account's own e-mail is proof.
  if(await activateOrnaAdmission(db,id,mode,undefined,Date.now(),reset.version))return;
  const admission=await getOrnaAdmission(db,id,mode);
  if(!admission)return denied();
  if(admission.status==='activated')return;
  if(admission.status==='pending')return error(403,'orna_invitation_pending');
  if(admission.status==='expired')return error(403,'orna_invitation_expired');
  if(admission.status==='revoked')return error(403,'orna_invitation_revoked');
  return error(403,'orna_invitation_required');
}

function stale(body,state){
  if(body.reset_version!==state.reset_version)return error(409,'reading_reset_required');
  if(body.settings_updated_at!==state.settings_updated_at)return error(409,'sync_mode_confirmation_required');
}

async function grantDevice(env,request,body,session,description){
  const db=env.AUTH_DB,id=session.userId;
  const state=await shelfRequirements(env,id,request);
  if(state instanceof Response)return state;
  const {required,plan,reset_version,settings_updated_at}=state;
  if(body.action==='enable_sync'){
    const conflict=stale(body,state);
    if(conflict)return conflict;
  }else if(required){
    const trial_active=(await getEntitlements(db,id)).source==='trial';
    return json({error:required.code,trial_active,reset_version,settings_updated_at},required.status);
  }

  // Check the session, lease capacity, admission, plan and version together.
  // A rejected INSERT cannot enable sync or record a library consent.
  const now=Date.now();
  const gate={sql:`u.id=? AND (${effectivePlanSql})=?
    AND (NOT EXISTS(SELECT 1 FROM orna_membership_cutover WHERE id=1)
      OR EXISTS(SELECT 1 FROM orna_memberships WHERE user_id=u.id))
    AND COALESCE((SELECT updated_at FROM orna_settings WHERE user_id=u.id),0)=?`,
    args:[id,id,now,plan,settings_updated_at]};
  if(!required)gate.sql+=` AND EXISTS(SELECT 1 FROM orna_settings s JOIN orna_library_state l ON l.user_id=s.user_id
    WHERE s.user_id=u.id AND s.sync_mode='orna_cloud' AND l.consent_version=1)`;
  const device=await prepareDevice(db,session,nativeClient,now,description,gate);
  const statements=[device.statement];
  if(required&&body.action==='enable_sync'){
    const created={sql:'EXISTS(SELECT 1 FROM orna_device_session WHERE id=? AND user_id=?)',args:[device.id,id]};
    statements.push(enableSyncStatement(db,id,now,created),libraryConsentStatement(db,id,now,created));
  }
  const [result]=await readingBatch(db,id,reset_version,statements);
  const issued=device.response(result.results[0]);
  if(issued.error){
    const current=await shelfRequirements(env,id,request);
    if(current instanceof Response)return current;
    const conflict=stale(state,current);
    if(conflict)return conflict;
    if(current.plan!==plan||current.required?.code!==required?.code)return error(409,'sync_mode_confirmation_required');
    return error(409,issued.error);
  }
  return json({...issued,plan,reset_version});
}

export async function passwordGrant(env,ctx,request,body){
  if(body.client_id!==nativeClient||body.grant_type!=='password'||!validAction(body))return invalid();
  const ip=validClientIp(request.headers.get('cf-connecting-ip'));
  const {email,password,platform}=body;
  if(!['ios','ipados'].includes(platform)||typeof email!=='string'||email.length>254||
     typeof password!=='string'||password.length>128)return invalid();
  const origin=new URL(request.url).origin;
  // Use the same Better Auth HTTP handler (including rate limits) without
  // relaying browser cookies or exposing its general-purpose web session.
  const headers={'content-type':'application/json',origin};
  if(ip)headers['cf-connecting-ip']=ip;
  const result=await createAuth(env,origin,ctx).handler(new Request(origin+'/api/auth/sign-in/email',{
    method:'POST',headers,body:JSON.stringify({email,password})
  }));
  if(result.status===429)return error(429,'rate_limited');
  if(result.status>=500)return error(503,'account_unavailable');
  if(!result.ok)return result.status===403?error(403,'email_not_verified'):error(401,'invalid_credentials');
  const {user,token}=await result.json();
  if(!user?.id||!token)return denied();
  const db=env.AUTH_DB;
  try{
    const session=await db.prepare(`SELECT s.id,s.userId,s.expiresAt,u.name,u.email FROM session s JOIN user u ON u.id=s.userId
      WHERE s.token=? AND s.userId=? AND u.emailVerified=1`).bind(token,user.id).first();
    if(!session||!(new Date(session.expiresAt).getTime()>Date.now()))return denied();
    if(body.action==='activate'){
      const failure=await activate(env,user.id,request);
      if(failure)return failure;
    }
    return await grantDevice(env,request,body,session,{browser:'orna',platform,ip});
  }catch(cause){
    for(const code of ['clear_in_progress','reading_reset_required']){
      if(cause?.message?.includes(code))return error(409,code);
    }
    return error(503,'account_unavailable');
  }finally{
    await db.prepare('DELETE FROM session WHERE token=? AND userId=?').bind(token,user.id).run();
  }
}
