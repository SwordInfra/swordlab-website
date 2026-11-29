import { progressRequest } from './products/orna/progress.mjs';
import { createAuth } from './shared/auth/auth.mjs';
import { parseAuthorization, issueCode, exchangeCode, extensionPrincipal, revokeExtension } from './shared/auth/extension.mjs';
const authPaths = new Set(['sign-up/email','sign-in/email','sign-out','get-session','verify-email','send-verification-email','request-password-reset','reset-password']);
const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const error=(status,code)=>json({error:code},status);
const bearer=request=>request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
async function readBody(request) {
  if (!request.headers.get('content-type')?.startsWith('application/json')) throw new Error('json_required');
  // Bound the actual body, not just the untrusted Content-Length header.
  const reader=request.body?.getReader();
  if (!reader) throw new Error('invalid_request');
  let length=0, chunks=[];
  while(true){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>16384){await reader.cancel();throw new Error('too_large');}chunks.push(value);}
  const bytes=new Uint8Array(length);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  const value=JSON.parse(new TextDecoder().decode(bytes));
  if(!value || typeof value!=='object' || Array.isArray(value))throw new Error('invalid_request');
  return value;
}
async function human(token,env,request) {
  if(typeof token!=='string'||!token||token.length>2048)return false;
  const form=new FormData();form.set('secret',env.TURNSTILE_SECRET_KEY);form.set('response',token);
  const ip=request.headers.get('cf-connecting-ip');if(ip)form.set('remoteip',ip);
  const response=await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify',{method:'POST',body:form});
  const result=await response.json();return response.ok && result.success===true && result.hostname===new URL(request.url).hostname;
}
async function handle(request,env,ctx) {
  const url=new URL(request.url),path=url.pathname,origin=url.origin;
  if(!path.startsWith('/api/'))return env.ASSETS.fetch(request);
  const accountAvailable=!!(env.AUTH_DB&&env.BETTER_AUTH_SECRET?.length>=32);
  if(path==='/api/account/config')return json({accountAvailable,registrationAvailable:!!(accountAvailable&&env.EMAIL?.send&&env.TURNSTILE_SECRET_KEY&&env.TURNSTILE_SITE_KEY),turnstileSiteKey:env.TURNSTILE_SITE_KEY||null});
  if(!accountAvailable)return error(503,'account_unavailable');
  // Do not trust arbitrary Host headers for auth links. Preview requires an explicitly configured origin.
  if(origin!==(env.AUTH_ORIGIN||'https://swordlab.dev'))return error(403,'invalid_origin');
  const auth=createAuth(env,origin,ctx);
  if(path.startsWith('/api/auth/')){
    const endpoint=path.slice('/api/auth/'.length);
    if(!authPaths.has(endpoint)&&!/^reset-password\/[A-Za-z0-9_-]+$/.test(endpoint))return error(404,'not_found');
    if(request.method==='GET'&&!['get-session','verify-email'].includes(endpoint)&&!endpoint.startsWith('reset-password/'))return error(405,'method_not_allowed');
    if(!['GET','POST'].includes(request.method))return error(405,'method_not_allowed');
    if(request.method==='POST'&&request.headers.get('origin')!==origin)return error(403,'invalid_origin');
    if(['sign-up/email','send-verification-email','request-password-reset'].includes(endpoint)){
      if(!env.EMAIL?.send)return error(503,'email_unavailable');
      let body;try{body=await readBody(request);}catch{return error(400,'invalid_request');}
      if(typeof body.email!=='string'||body.email.length>254)return error(400,'invalid_request');
      if(endpoint==='sign-up/email'){
        if(!env.TURNSTILE_SECRET_KEY||!env.TURNSTILE_SITE_KEY)return error(503,'registration_unavailable');
        if(typeof body.name!=='string'||body.name.trim().length<2||body.name.trim().length>64||typeof body.password!=='string'||body.password.length<12||body.password.length>128)return error(400,'invalid_request');
        if(!await human(body.turnstileToken,env,request))return error(400,'verification_failed');
        body={name:body.name.trim(),email:body.email,password:body.password,callbackURL:'/account/?verified=1'};
      }else{
        body=endpoint==='send-verification-email'?{email:body.email,callbackURL:'/account/?verified=1'}:{email:body.email,redirectTo:origin+'/account/'};
      }
      const headers=new Headers(request.headers);headers.delete('content-length');
      const result=await auth.handler(new Request(request.url,{method:'POST',headers,body:JSON.stringify(body)}));
      if(result.status===429)return result;
      if(result.status>=500)return error(503,'email_unavailable');
      if(endpoint==='sign-up/email'&&!result.ok)return result;
      return json({status:'check_email'});
    }
    return auth.handler(request);
  }
  if(path==='/api/account/authorize'&&request.method==='POST'){
    if(request.headers.get('origin')!==origin)return error(403,'invalid_origin');
    let input;try{input=parseAuthorization(await readBody(request),env);}catch{return error(400,'invalid_request');}
    if(!input)return error(400,'invalid_client');
    const session=await auth.api.getSession({headers:request.headers});
    if(!session?.user.emailVerified)return error(401,'sign_in_required');
    return json({redirect:await issueCode(env.AUTH_DB,input,session.session.id)});
  }
  if(path==='/api/orna/v1/account/token'&&request.method==='POST'){
    let input;try{input=await readBody(request);}catch{return error(400,'invalid_request');}
    const token=await exchangeCode(env.AUTH_DB,input,env);return token?json(token):error(400,'invalid_grant');
  }
  if(path==='/api/orna/v1/account/me'&&request.method==='GET'){
    const user=await extensionPrincipal(env.AUTH_DB,bearer(request),env);return user?json({user}):error(401,'sign_in_required');
  }
  if(path.startsWith('/api/orna/v1/progress/')){
    const op=path.slice('/api/orna/v1/progress/'.length);
    if(!['pull','push'].includes(op))return error(404,'not_found');
    if(request.method!=='POST')return error(405,'method_not_allowed');
    const user=await extensionPrincipal(env.AUTH_DB,bearer(request),env);
    if(!user)return error(401,'sign_in_required');
    let input;try{input=await readBody(request);}catch{return error(400,'invalid_request');}
    try{return await progressRequest(env.AUTH_DB,user.id,op,input);}catch{return error(503,'progress_unavailable');}
  }
  if(path==='/api/orna/v1/account/logout'&&request.method==='POST'){
    await revokeExtension(env.AUTH_DB,bearer(request));return json({ok:true});
  }
  return error(404,'not_found');
}
export default {async fetch(request,env,ctx){
  try{return await handle(request,env,ctx);}catch{return error(503,'account_unavailable');}
}};
