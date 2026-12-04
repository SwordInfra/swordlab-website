import {getEntitlementsMany,setAccountGrant} from '../../products/orna/billing.mjs';
import { createRemoteJWKSet, jwtVerify } from 'jose';

// Bind verification to the intended Access application, not arbitrary JWT
// issuers, a spoofable identity header or an ordinary SwordLab session.
let verifier;
export function accessConfig(env){
  const issuer=env.ADMIN_ACCESS_TEAM_DOMAIN, audience=env.ADMIN_ACCESS_AUD;
  if(typeof issuer!=='string'||!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer)||typeof audience!=='string'||!/^([a-f0-9]{64})$/.test(audience))return null;
  return {issuer,audience};
}
export async function accessAllowed(request,config){
  const token=request.headers.get('cf-access-jwt-assertion');
  if(!token||token.length>16384)return false;
  try{
    if(verifier?.issuer!==config.issuer)verifier={issuer:config.issuer,keys:createRemoteJWKSet(new URL(config.issuer+'/cdn-cgi/access/certs'))};
    const {payload}=await jwtVerify(token,verifier.keys,{issuer:config.issuer,audience:config.audience,algorithms:['RS256'],requiredClaims:['exp','iat','sub']});
    return typeof payload.sub==='string'&&payload.sub.length<=256?payload.sub:false;
  }catch{return false;}
}

const columns=`u.id,u.name,u.email,u.emailVerified AS email_verified,
  u.createdAt AS created_at,
  COALESCE(s.sync_mode,'off') AS sync_mode,
  u.orna_storage_bytes AS cloud_storage_bytes,
  (SELECT COUNT(*) FROM orna_library l WHERE l.user_id=u.id AND json_extract(l.payload,'$.kind')='record') AS cloud_record_count,
  (SELECT COUNT(*) FROM orna_library l WHERE l.user_id=u.id AND json_extract(l.payload,'$.kind')='record' AND json_extract(l.payload,'$.source')='web') AS web_record_count,
  (SELECT COUNT(*) FROM orna_library l WHERE l.user_id=u.id AND json_extract(l.payload,'$.kind')='record' AND json_extract(l.payload,'$.source')='online_pdf') AS online_pdf_record_count,
  (SELECT COUNT(*) FROM orna_library l WHERE l.user_id=u.id AND json_extract(l.payload,'$.kind')='record' AND json_extract(l.payload,'$.source')='local_pdf') AS local_pdf_record_count,
  (SELECT COUNT(*) FROM orna_progress p WHERE p.user_id=u.id) AS progress_record_count,
  (SELECT MAX(ts) FROM (
    SELECT MAX(p.updated_at) AS ts FROM orna_progress p WHERE p.user_id=u.id
    UNION ALL
    SELECT MAX(l.updated_at) AS ts FROM orna_library l WHERE l.user_id=u.id
  )) AS last_cloud_sync_at`;
const from='FROM user u LEFT JOIN orna_settings s ON s.user_id=u.id';
const normalize=row=>({...row,email_verified:!!row.email_verified});
const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const error=(status,code)=>json({error:code},status);
export async function adminRequest(request,db,actor){
  const url=new URL(request.url), path=url.pathname, base='/admin/api/orna/users';
  const mutation=/^\/admin\/api\/orna\/users\/([^/]+)\/entitlement$/.exec(path);
  if(mutation&&request.method==='PUT'){
    if(!actor||request.headers.get('origin')!==url.origin)return error(403,'access_required');
    if(request.headers.get('content-type')?.split(';')[0].trim()!=='application/json')return error(400,'invalid_request');
    let id,body;
    try{
      id=decodeURIComponent(mutation[1]);const raw=await request.text();
      if(raw.length>4096)throw Error('oversize');
      body=JSON.parse(raw);
      if(!id||id.length>256||id.includes('/')||!body||Array.isArray(body)||Object.keys(body).some(k=>!['plan','ends_at','reason'].includes(k)))throw Error('invalid_request');
    }catch{return error(400,'invalid_request');}
    try{
      if(!await setAccountGrant(db,id,body,actor))return error(404,'not_found');
      return json({entitlement:(await getEntitlementsMany(db,[id])).get(id)});
    }catch(e){return e.message==='invalid_grant_request'?error(400,'invalid_request'):error(503,'entitlements_unavailable');}
  }
  if(request.method!=='GET')return error(405,'method_not_allowed');
  const withPlan=async rows=>{
    const views=await getEntitlementsMany(db,rows.map(row=>row.id));
    return rows.map(row=>{
      const view=views.get(row.id);
      return {...normalize(row),effective_plan:view.effective_plan,entitlement_source:view.source,admin_grant:view.admin_grant,subscription:view.subscription,trial:view.trial};
    });
  };
  if(path===base){
    const q=(url.searchParams.get('q')||'').trim();
    const limit=Number(url.searchParams.get('limit')??25),page=Number(url.searchParams.get('page')??1);
    if(q.length>254||!Number.isSafeInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(page)||page<1||page>1000000)return error(400,'invalid_request');
    // instr treats wildcard characters literally. Bind all user inputs.
    const filter=q?' WHERE instr(lower(u.name),lower(?))>0 OR instr(lower(u.email),lower(?))>0':'';
    const args=q?[q,q]:[];
    const count=db.prepare('SELECT COUNT(*) AS total FROM user u'+filter).bind(...args);
    const rows=db.prepare('SELECT '+columns+' '+from+filter+' ORDER BY u.createdAt DESC,u.id DESC LIMIT ? OFFSET ?').bind(...args,limit,(page-1)*limit);
    const [total,result]=await db.batch([count,rows]);
    return json({users:await withPlan(result.results),total:total.results[0].total,page,limit});
  }
  if(path.startsWith(base+'/')){
    let id;try{id=decodeURIComponent(path.slice(base.length+1));}catch{return error(400,'invalid_request');}
    if(!id||id.length>256||id.includes('/'))return error(400,'invalid_request');
    const row=await db.prepare('SELECT '+columns+' '+from+' WHERE u.id=?').bind(id).first();
    return row?json({user:(await withPlan([row]))[0]}):error(404,'not_found');
  }
  return error(404,'not_found');
}
