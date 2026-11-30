// Admin authority is configured independently of user-controlled profile fields.
export const adminAllowed=(env,user)=>!!user?.emailVerified &&
  (env.ADMIN_USER_IDS||'').split(',').map(id=>id.trim()).filter(Boolean).includes(user.id);

const columns=`u.id,u.name,u.email,u.emailVerified AS email_verified,
  u.createdAt AS created_at,u.updatedAt AS updated_at,
  COALESCE(s.sync_mode,'off') AS sync_mode,s.updated_at AS sync_mode_updated_at,
  (SELECT COUNT(*) FROM orna_progress p WHERE p.user_id=u.id) AS cloud_record_count,
  (SELECT MAX(p.updated_at) FROM orna_progress p WHERE p.user_id=u.id) AS last_cloud_sync_at`;
const from='FROM user u LEFT JOIN orna_settings s ON s.user_id=u.id';
const normalize=row=>({...row,email_verified:!!row.email_verified});
const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const error=(status,code)=>json({error:code},status);
export async function adminRequest(request,db){
  if(request.method!=='GET')return error(405,'method_not_allowed');
  const url=new URL(request.url), path=url.pathname, base='/api/admin/orna/users';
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
    return json({users:result.results.map(normalize),total:total.results[0].total,page,limit});
  }
  if(path.startsWith(base+'/')){
    let id;try{id=decodeURIComponent(path.slice(base.length+1));}catch{return error(400,'invalid_request');}
    if(!id||id.length>256||id.includes('/'))return error(400,'invalid_request');
    const row=await db.prepare('SELECT '+columns+' '+from+' WHERE u.id=?').bind(id).first();
    return row?json({user:normalize(row)}):error(404,'not_found');
  }
  return error(404,'not_found');
}
