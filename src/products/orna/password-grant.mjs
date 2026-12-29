import {createAuth} from '../../shared/auth/auth.mjs';
import {issueDevice,nativeClient} from '../../shared/auth/extension.mjs';
import {validClientIp} from './online-leases.mjs';
import {shelfAccess} from './shelf.mjs';

const json=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'}});
const error=(status,code)=>json({error:code},status);
const invalid=()=>error(400,'invalid_request');
const denied=()=>error(401,'sign_in_required');

export async function passwordGrant(env,ctx,request,body){
  if(body.client_id!==nativeClient||body.grant_type!=='password'||
    Object.keys(body).some(k=>!['client_id','grant_type','email','password','platform'].includes(k)))return invalid();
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
    const allowed=await shelfAccess(env,user.id,request);
    if(allowed instanceof Response)return allowed;
    const session=await db.prepare('SELECT id,userId,expiresAt FROM session WHERE token=? AND userId=?').bind(token,user.id).first();
    if(!session||!(new Date(session.expiresAt).getTime()>Date.now()))return denied();
    const issued=await issueDevice(db,{...session,name:user.name,email:user.email},nativeClient,Date.now(),{browser:'orna',platform,ip});
    if(issued.error)return error(409,issued.error);
    return json({...issued,plan:allowed.plan,reset_version:allowed.reset_version});
  }finally{
    await db.prepare('DELETE FROM session WHERE token=? AND userId=?').bind(token,user.id).run();
  }
}
