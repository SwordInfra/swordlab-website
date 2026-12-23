import {seal,unseal,storageKeyring} from './storage-oauth.mjs';
const encoder=new TextEncoder();
const json=(value,status=200)=>Response.json(value,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const err=(status,error)=>json({error},status);
const validModel=v=>typeof v==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,95}$/.test(v);
const validKey=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{12,256}$/.test(v);
const aad=(id,version)=>encoder.encode(JSON.stringify(['orna-deepseek-config-v1',version,id]));
const keyring=env=>storageKeyring({ORNA_STORAGE_KEYRING:env.ORNA_TRANSLATION_KEYRING,ORNA_STORAGE_KEY_VERSION:env.ORNA_TRANSLATION_KEY_VERSION});
const get=(db,id)=>db.prepare('SELECT encrypted_config FROM orna_translation_config WHERE user_id=?').bind(id).first();
async function decode(ring,id,row){
 const value=JSON.parse(await unseal(ring.keys,v=>aad(id,v),row.encrypted_config));
 if(!validKey(value.api_key)||!validModel(value.model))throw Error('invalid_config');
 return {api_key:value.api_key,model:value.model};
}
// No document text, provider URL or client-supplied account IDs are accepted here.
// The caller authenticates the principal.
export async function translationConfigRequest({db,env,userId,method,body,extension=false}){
 if(!['GET','POST','DELETE'].includes(method)||extension&&method!=='GET')return err(405,'method_not_allowed');
 try{
  if(method==='DELETE'){
   await db.prepare('DELETE FROM orna_translation_config WHERE user_id=?').bind(userId).run();
   return json({configured:false});
  }
  const row=await get(db,userId);
  if(method==='GET'&&!row)return json(extension?{configured:false}:{configured:false});
  if(method==='POST'){
   if(!body||!validModel(body.model)||Object.keys(body).some(k=>!['model','api_key'].includes(k))||
     (Object.hasOwn(body,'api_key')?!validKey(body.api_key):!row))return err(400,'invalid_translation_config');
  }
  const ring=keyring(env);if(!ring)return err(503,'translation_config_unavailable');
  if(method==='GET'){
   const value=await decode(ring,userId,row);
   return json(extension?{configured:true,...value}:{configured:true,model:value.model});
  }
  const api_key=body.api_key??(await decode(ring,userId,row)).api_key;
  const encrypted=await seal(ring.keys,ring.version,aad(userId,ring.version),JSON.stringify({api_key,model:body.model}));
  if(Object.hasOwn(body,'api_key')){
   await db.prepare('INSERT INTO orna_translation_config(user_id,encrypted_config) VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET encrypted_config=excluded.encrypted_config').bind(userId,encrypted).run();
  }else{
   // A model-only change must not resurrect a key concurrently deleted or replaced.
   const result=await db.prepare('UPDATE orna_translation_config SET encrypted_config=? WHERE user_id=? AND encrypted_config=?').bind(encrypted,userId,row.encrypted_config).run();
   if(!result.meta.changes)return err(409,'translation_config_changed');
  }
  return json({configured:true,model:body.model});
 }catch{return err(503,'translation_config_unavailable');}
}
