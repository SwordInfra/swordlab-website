import { betterAuth } from 'better-auth';
import { sendAccountEmail } from './email.mjs';
export function createAuth(env, origin, ctx, onEmailFailure=()=>{}) {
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
      ipAddress:{ipAddressHeaders:['cf-connecting-ip']},
      defaultCookieAttributes:{httpOnly:true,sameSite:'lax',secure:origin.startsWith('https:'),path:'/'}
    }
  });
}
