import { betterAuth } from 'better-auth';
import { sendAccountEmail } from './email.mjs';
export function createAuth(env,origin,ctx,onEmailFailure){
  return configureAuth(env,origin,{ctx,onEmailFailure});
}
function configureAuth(env,origin,{ctx,onEmailFailure=()=>{},sessionOnly=false,consoleOnly=false}){
  const send=async (user,kind,url)=>{
    try { await sendAccountEmail(env,user.email,kind,url); }
    catch(error) { onEmailFailure(); throw error; }
  };
  return betterAuth({
    database:env.AUTH_DB, secret:env.BETTER_AUTH_SECRET, baseURL:origin, basePath:'/api/auth',
    trustedOrigins:[origin],
    emailAndPassword:{
      enabled:true, requireEmailVerification:true, autoSignIn:false,
      minPasswordLength:12,maxPasswordLength:128,resetPasswordTokenExpiresIn:3600,revokeSessionsOnPasswordReset:true,
      sendResetPassword:({user,url})=>send(user,'reset',url),
    },
    emailVerification:{
      sendOnSignUp:true, autoSignInAfterVerification:false, expiresIn:3600,
      sendVerificationEmail:({user,url})=>send(user,'verify',url),
      afterEmailVerification:async user=>{
        // A transient welcome-email failure must not invalidate a verified account.
        ctx.waitUntil(sendAccountEmail(env,user.email,'welcome',origin+'/account/').catch(()=>{}));
      }
    },
    rateLimit:{enabled:true,storage:'database',window:60,max:60,customRules:{
      '/sign-up/email':{window:3600,max:5},'/sign-in/email':{window:900,max:10},
      '/send-verification-email':{window:3600,max:3},'/request-password-reset':{window:3600,max:3},
      '/reset-password':{window:900,max:10},
      '/update-user':{window:60,max:20},'/change-password':{window:900,max:10}
    }},
    advanced:{
      ...(sessionOnly?{database:{joins:true,validateSchema:!consoleOnly}}:{}),
      ipAddress:{ipAddressHeaders:['cf-connecting-ip']},
      defaultCookieAttributes:{httpOnly:true,sameSite:'lax',secure:origin.startsWith('https:'),path:'/'}
    }
  });
}

// Better Auth keeps the successful schema check on its adapter. Reuse that
// adapter only for session reads. Keep request data, execution context, mail
// callbacks and user/session results out of the isolate-level cache.
const readers=new WeakMap();
export async function readSession(env,origin,request){
  const {AUTH_DB:db,BETTER_AUTH_SECRET:secret}=env;
  const cached=readers.get(db);
  const reuse=cached?.origin===origin&&cached.secret===secret;
  const auth=reuse?cached.auth:configureAuth({AUTH_DB:db,BETTER_AUTH_SECRET:secret},origin,{sessionOnly:true});
  const response=request.method==='GET'&&new URL(request.url).pathname==='/api/auth/get-session';
  const result=response?await auth.handler(request):await auth.api.getSession({headers:request.headers});
  // Publish only a fully initialized instance. Never share pending I/O
  // between Worker requests or retain a failed initialization.
  if(!reuse&&(!response||result.ok))readers.set(db,{origin,secret,auth});
  return result;
}

// Only the console's fixed GET projection uses this adapter. Validate the
// migrated schema in the auth integration suite. Avoid inspecting every D1
// table on each cold read. The default reader, auth routes and writes keep
// runtime validation. Better Auth still checks the signed cookie, session
// expiration and user on every open, including after a revocation.
const pageReaders=new WeakMap();
export async function pageSession(env,origin,request,timing){
  const {AUTH_DB:db,BETTER_AUTH_SECRET:secret}=env;
  const cached=pageReaders.get(db);
  const reuse=cached?.origin===origin&&cached.secret===secret;
  const start=Date.now();
  const auth=reuse?cached.auth:configureAuth({AUTH_DB:db,BETTER_AUTH_SECRET:secret},origin,{sessionOnly:true,consoleOnly:true});
  await auth.$context;
  const ready=Date.now();
  const result=await auth.api.getSession({headers:request.headers,returnHeaders:true});
  timing.init=ready-start;
  timing.lookup=Date.now()-ready;
  timing.cold=reuse?0:1;
  if(!reuse)pageReaders.set(db,{origin,secret,auth});
  return result;
}
