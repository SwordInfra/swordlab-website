import {ornaProductAccessAllowed,ornaActivationRequired} from './products/orna/membership.mjs';
import {exportPath,allowExportAttempt,beginExport,exportPage} from './products/orna/cloud-export.mjs';
import {clearPath,clearStatus,beginClear,clearBatch} from './products/orna/cloud-clear.mjs';
import {admissionBase,adminAdmissionPath,admissionMode,allowOrnaApplication,joinOrnaWaitlist,listOrnaWaitlist,inviteOrnaWaitlist,addAndInviteOrnaWaitlist,revokeOrnaWaitlist,inspectOrnaInvitation,getOrnaAdmission,activateOrnaAdmission} from './products/orna/admission.mjs';
import {inviteRequired,claimInvitation,issueInvitation,listInvitations,revokeInvitation} from './shared/auth/invitations.mjs';
import {waitlistEnabled,joinWaitlist,addAndInviteWaitlist,normalizeWaitlistEmail,validWaitlistEmail,allowWaitlistRequest,pruneWaitlistRate,listWaitlist,inviteWaitlist,revokeWaitlist,claimWaitlist,releaseWaitlistClaim} from './shared/auth/waitlist.mjs';
import brandAssets,{fixturePage} from './brand-assets.mjs';
import {crxInstallRelease,isCrxInstallPath,isRemovalPath,initialPackagePath,publicUpdateVersionPath,publicUpdateVersion} from './products/orna/crx-install.mjs';
import { accessConfig, accessAllowed, adminRequest } from './shared/admin/admin.mjs';
import {paddleSandboxBase,paddleSandboxWebhook,sandboxPageRequest,processSandboxWebhook,reconcileSandboxSubscriptions} from './products/orna/paddle-sandbox.mjs';
import {liveWebhookPath,liveCheckoutPath,liveWebhookRequest,liveCheckoutStatus,createLiveCheckout,processLiveEvents,scanLiveAdjustments,recoverLiveCheckout,abandonLiveCheckout,resolveLivePaymentLink} from './products/orna/paddle-live-checkout.mjs';
import {liveManagementPath,createLivePortal,cancelLiveSubscription,resumeLiveSubscription,syncLiveSubscription,reconcileLiveSubscriptions,previewLivePlanChange,applyLivePlanChange} from './products/orna/paddle-live-management.mjs';
import {liveRetainInitialization,liveConfiguration} from './products/orna/paddle-live.mjs';
import {monitorLivePayments} from './products/orna/payment-alerts.mjs';
import {liveBillingAsset,getBillingUsage,getCloudUsage} from './products/orna/live-billing-ui.mjs';
import {getSettings,setSettings,validSettings,validVersionedSettings} from './products/orna/settings.mjs';
import { progressRequest } from './products/orna/progress.mjs';
import {pdfRequest,onPdfLibraryMutation,collectPdfGarbage} from './products/orna/pdf-storage.mjs';
import {metadataRequest,collectCoverGarbage} from './products/orna/pdf-metadata.mjs';
import { libraryRequest } from './products/orna/library.mjs';
import {commercializationEnabled,checkoutEnabled,cloudEntitlementsEnabled,isCommercialRoute,isPrelaunchPage,getEntitlements,getTrialStatus} from './products/orna/billing.mjs';
import {cloudAccess} from './products/orna/cloud-retention.mjs';
import { createAuth } from './shared/auth/auth.mjs';
import { digest, authorizationFailure, issueCode, exchangeCode, extensionPrincipal, revokeExtension, upgradeDevice, refreshDevice, admitExtension } from './shared/auth/extension.mjs';
import {deviceManagementAsset} from './products/orna/device-ui.mjs';
import {deviceDescription,listOnlineSessions,removeOnlineSession} from './products/orna/online-leases.mjs';
import {profilePatch,passwordPatch,PROFILE_BODY_LIMIT} from './shared/auth/profile.mjs';
const authPaths = new Set(['sign-up/email','sign-in/email','sign-out','get-session','verify-email','send-verification-email','request-password-reset','reset-password','update-user','change-password']);
const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const error=(status,code)=>json({error:code},status);
const activationDenied=()=>json(ornaActivationRequired,403);
const extensionFailure=result=>json(result,result.error===ornaActivationRequired.error?403:409);
const cloudRequestAllowed=async(db,user)=>(await cloudAccess(db,user)).allowed;
const bearer=request=>request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1];
async function readBody(request,maxBytes=16384) {
  if (!request.headers.get('content-type')?.startsWith('application/json')) throw new Error('json_required');
  // Bound the actual body, not just the untrusted Content-Length header.
  const reader=request.body?.getReader();
  if (!reader) throw new Error('invalid_request');
  let length=0, chunks=[];
  while(true){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>maxBytes){await reader.cancel();throw new Error('too_large');}chunks.push(value);}
  const bytes=new Uint8Array(length);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}
  const value=JSON.parse(new TextDecoder().decode(bytes));
  if(!value || typeof value!=='object' || Array.isArray(value))throw new Error('invalid_request');
  return value;
}
async function settingsRequest(request,env,userId,requireVersion=false){
  const commercial=cloudEntitlementsEnabled(env);
  const entitlement=commercial?(await getEntitlements(env.AUTH_DB,userId)).entitlements:null;
  const capabilities=entitlement?.capabilities;
  const access=commercial?await cloudAccess(env.AUTH_DB,userId):null;
  const allowed=commercial&&capabilities.cloud_sync&&access.allowed;
  const canStart=allowed;
  const view=(settings,current=access)=>commercial?{...settings,
    providers:settings.providers.map(provider=>({...provider,available:provider.available&&(provider.mode==='off'||capabilities.cloud_sync&&current.allowed)})),
    sync_mode:current.allowed?settings.sync_mode:'off',
    store_online_pdfs:current.allowed&&settings.store_online_pdfs&&capabilities.online_pdf_storage,
    sync_local_pdfs:current.allowed&&settings.sync_local_pdfs&&capabilities.local_pdf_storage,
    ...(!requireVersion?{capabilities}:{entitlement_limits:{synced_records:entitlement.limits.synced_records,storage_bytes:entitlement.limits.storage_bytes}}),
    local_pdf_progress_sync:current.allowed&&settings.sync_mode==='orna_cloud'&&capabilities.local_pdf_progress_sync}:settings;
  if(request.method==='GET')return json(view(await getSettings(env.AUTH_DB,userId)));
  let input;try{input=await readBody(request);}catch{return error(400,'invalid_request');}
  if(!(requireVersion?validVersionedSettings(input):validSettings(input)))return error(400,'invalid_sync_mode');
  if(commercial&&input.sync_mode==='orna_cloud'&&!canStart)
    return error(403,'cloud_sync_not_entitled');
  if(commercial&&input.sync_mode==='orna_cloud'&&input.sync_local_pdfs===true&&!capabilities.local_pdf_storage)
    return error(403,'pdf_storage_not_entitled');
  let saved;
  try{saved=await setSettings(env.AUTH_DB,userId,input,Date.now(),commercial);}
  catch(e){if(e.message?.includes('clear_in_progress'))return error(409,'clear_in_progress');throw e;}
  return saved?json(view(saved,commercial?await cloudAccess(env.AUTH_DB,userId):null)):error(409,'sync_mode_confirmation_required');
}
// A successful browser challenge is not sufficient: fail closed on any
// verification error and retain only safe diagnostic categories (no tokens/IPs).
async function human(token,env,request) {
  if(typeof token!=='string'||!token||token.length>2048)return {status:400,code:'verification_failed'};
  const form=new FormData();form.set('secret',env.TURNSTILE_SECRET_KEY.trim());form.set('response',token);
  const ip=request.headers.get('cf-connecting-ip');if(ip)form.set('remoteip',ip);
  try{
    const response=await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify',{method:'POST',body:form});
    const result=await response.json();
    if(response.ok&&result.success===true){
      if(result.hostname===new URL(request.url).hostname)return null;
      console.warn('Turnstile: hostname mismatch');
      return {status:400,code:'verification_failed'};
    }
    const codes=Array.isArray(result['error-codes'])?result['error-codes']:[];
    if(codes.includes('invalid-input-secret')||codes.includes('missing-input-secret')){
      console.warn('Turnstile: invalid or missing server secret');
      return {status:503,code:'verification_configuration_error'};
    }
    if(codes.includes('timeout-or-duplicate'))return {status:400,code:'verification_expired'};
    if(codes.includes('internal-error')||codes.includes('bad-request')){
      console.warn('Turnstile: upstream error');
      return {status:503,code:'verification_unavailable'};
    }
    if(!response.ok&&!codes.includes('invalid-input-response')&&!codes.includes('missing-input-response'))return {status:503,code:'verification_unavailable'};
    console.warn('Turnstile: rejected response token');
    return {status:400,code:'verification_failed'};
  }catch{
    console.warn('Turnstile: verification request failed');
    return {status:503,code:'verification_unavailable'};
  }
}
// Routing and static-asset resolution must agree on protected namespaces.
// Reject ambiguous aliases instead of rewriting them into a privileged route.
const protectedPath=path=>/^\/(?:admin|api)(?:\/|$)/i.test(path);
function ambiguousProtectedPath(path){
  if(/^\/(?:admin|api)(?:\/|$)/.test(path))return false;
  let decoded=path;
  for(let i=0;i<4;i++){
    const normalized=new URL('https://routing.invalid'+decoded.replace(/\\/g,'/').replace(/\/{2,}/g,'/')).pathname;
    if(protectedPath(normalized))return true;
    let next;try{next=decodeURIComponent(decoded);}catch{return true;}
    if(next===decoded)return false;
    decoded=next;
  }
  return true; // Excessive encoding is not a supported route.
}
async function handle(request,env,ctx) {
  const url=new URL(request.url),path=url.pathname,origin=url.origin;
  const productAccess=userId=>ornaProductAccessAllowed(env,userId);
  const legacyRegistration=async()=>{
    const legacy=waitlistEnabled(env)?'waitlist':inviteRequired(env)?'invitation':'open';
    return legacy==='open'||!await productAccess(null)?'open':legacy;
  };
  // Asset-origin requests must never enter the website/auth/admin router.
  if(url.hostname==='assets.swordlab.dev')return brandAssets.fetch(request,env);
  if(ambiguousProtectedPath(path)||path==='/api')return error(404,'not_found');
  // Only exact, read-only prelaunch UI routes may be public while billing is off.
  if(!commercializationEnabled(env)&&isCommercialRoute(path)&&!isPrelaunchPage(path,request.method))return error(404,'not_found');
  // Deny purchase, transaction recovery and payment mutations before any
  // database or Paddle access. Webhook and scheduled reconciliation remain independent.
  if(!checkoutEnabled(env)&&(path===liveCheckoutPath||path.startsWith(liveCheckoutPath+'/')||
    path.startsWith(liveManagementPath)||path===liveManagementPath.slice(0,-1)))return error(404,'not_found');
  const fixture=/^\/products\/orna\/download\/ci\/([a-f0-9]{32})\/(package\.crx)?$/.exec(path);
  if(fixture&&url.origin==='https://swordlab.dev')return fixturePage(request,env,fixture[1],{packageDownload:!!fixture[2]});
  const adminPage=path==='/admin'||path.startsWith('/admin/');
  if(path==='/api/admin'||path.startsWith('/api/admin/'))return error(404,'not_found');
  if(adminPage){
    if(origin!==(env.AUTH_ORIGIN||'https://swordlab.dev'))return error(403,'invalid_origin');
    const config=accessConfig(env);
    if(!env.AUTH_DB||!config)return error(503,'admin_unavailable');
    const actor=await accessAllowed(request,config);
    if(!actor)return error(403,'access_required');
    if(path===adminAdmissionPath){
      if(await admissionMode(env)!=='waitlist')return error(404,'not_found');
      try{
        if(request.method==='GET')return json(await listOrnaWaitlist(env.AUTH_DB,{limit:Number(url.searchParams.get('limit')??50),page:Number(url.searchParams.get('page')??1),search:url.searchParams.get('search')??'',status:url.searchParams.get('status')??'all'}));
        if(request.method!=='POST')return error(405,'method_not_allowed');
        if(request.headers.get('origin')!==origin)return error(403,'invalid_origin');
        let input;try{input=await readBody(request,4096);}catch{return error(400,'invalid_request');}
        if(input.action==='add'&&Object.keys(input).length===2)return json(await joinOrnaWaitlist(env.AUTH_DB,input.email));
        if(input.action==='add_and_approve'&&Object.keys(input).length===2)return json({results:[await addAndInviteOrnaWaitlist(env,input.email,actor)]});
        if(Object.keys(input).length!==2||!['approve','resend','revoke'].includes(input.action)||!Array.isArray(input.ids)||input.ids.length<1||input.ids.length>20||!input.ids.every(id=>typeof id==='string'&&/^[a-f0-9-]{36}$/.test(id)))return error(400,'invalid_request');
        const results=[];
        for(const id of new Set(input.ids)){
          try{
            results.push(input.action==='revoke'?{id,status:await revokeOrnaWaitlist(env.AUTH_DB,id,actor)?'revoked':'unavailable'}:await inviteOrnaWaitlist(env,id,actor,{resend:input.action==='resend'}));
          }catch{results.push({id,status:'unavailable'});}
        }
        return json({results});
      }catch(e){return e.message==='invalid_waitlist'?error(400,'invalid_request'):error(503,'waitlist_unavailable');}
    }
    if(path==='/admin/api/account/waitlist'){
      if(await legacyRegistration()!=='waitlist')return error(404,'not_found');
      try{
        if(request.method==='GET')return json(await listWaitlist(env.AUTH_DB,{limit:Number(url.searchParams.get('limit')??50),page:Number(url.searchParams.get('page')??1),search:url.searchParams.get('search')??'',status:url.searchParams.get('status')??'all'}));
        if(request.method!=='POST')return error(405,'method_not_allowed');
        if(request.headers.get('origin')!==origin)return error(403,'invalid_origin');
        let input;try{input=await readBody(request,4096);}catch{return error(400,'invalid_request');}
        if(input.action==='add'&&Object.keys(input).length===2)return json(await joinWaitlist(env.AUTH_DB,input.email));
        if(input.action==='add_and_approve'&&Object.keys(input).length===2)return json({results:[await addAndInviteWaitlist(env,input.email,actor)]});
        if(Object.keys(input).length!==2||!['approve','resend','revoke'].includes(input.action)||!Array.isArray(input.ids)||input.ids.length<1||input.ids.length>20||!input.ids.every(id=>typeof id==='string'&&/^[a-f0-9-]{36}$/.test(id)))return error(400,'invalid_request');
        const results=[];
        for(const id of new Set(input.ids)){
          try{
            results.push(input.action==='revoke'?{id,status:await revokeWaitlist(env.AUTH_DB,id,actor)?'revoked':'unavailable'}:await inviteWaitlist(env,id,actor,{resend:input.action==='resend'}));
          }catch{results.push({id,status:'unavailable'});}
        }
        return json({results});
      }catch(e){return e.message==='invalid_waitlist'?error(400,'invalid_request'):error(503,'waitlist_unavailable');}
    }
    if(path==='/admin/api/account/invitations'){
      if(!await productAccess(null)||waitlistEnabled(env))return error(404,'not_found');
      try{
        if(request.method==='GET')return json(await listInvitations(env.AUTH_DB,Number(url.searchParams.get('limit')??50),Number(url.searchParams.get('page')??1)));
        if(request.method!=='POST')return error(405,'method_not_allowed');
        if(request.headers.get('origin')!==origin)return error(403,'invalid_origin');
        let input;try{input=await readBody(request,1024);}catch{return error(400,'invalid_request');}
        if(Object.keys(input).length===1&&Object.hasOwn(input,'days'))return json(await issueInvitation(env.AUTH_DB,actor,input.days),201);
        if(Object.keys(input).length===1&&input.test===true)return json(await issueInvitation(env.AUTH_DB,actor,7,Date.now(),true),201);
        if(Object.keys(input).length===1&&typeof input.revoke==='string')return await revokeInvitation(env.AUTH_DB,input.revoke,actor)?json({ok:true}):error(404,'not_found');
        return error(400,'invalid_request');
      }catch(e){return e.message==='invalid_invitation'?error(400,'invalid_request'):error(503,'invitations_unavailable');}
    }
    if((path==='/admin/account/invitations'||path.startsWith('/admin/account/invitations/'))&&!await productAccess(null))return error(404,'not_found');
    if(path==='/admin/api'||path.startsWith('/admin/api/'))return adminRequest(request,env.AUTH_DB,actor);
    if(path.startsWith(paddleSandboxBase)){
      const session=env.BETTER_AUTH_SECRET?.length>=32?await createAuth(env,origin,ctx).api.getSession({headers:request.headers}):null;
      if(session?.user.emailVerified&&![paddleSandboxBase,paddleSandboxBase+'sandbox.js',paddleSandboxBase+'sandbox.css'].includes(path)&&!await productAccess(session.user.id))return activationDenied();
      return sandboxPageRequest(request,env,session?.user.emailVerified?session.user.id:null);
    }
    // The design-only commercial previews are retired. Never let their
    // former URLs fall through to the static asset handler. The independently
    // protected Paddle sandbox above remains available for payment acceptance.
    if(path==='/admin/orna/preview'||path.startsWith('/admin/orna/preview/'))return error(404,'not_found');
    if(!['GET','HEAD'].includes(request.method))return error(405,'method_not_allowed');
    if(path==='/admin'||path==='/admin/')return new Response(null,{status:302,headers:{Location:'/admin/orna/','Cache-Control':'no-store'}});
    const response=await env.ASSETS.fetch(request);
    const headers=new Headers(response.headers);
    headers.set('Cache-Control','no-store');headers.set('X-Robots-Tag','noindex, nofollow');
    return new Response(response.body,{status:response.status,statusText:response.statusText,headers});
  }
  if(path===publicUpdateVersionPath)return publicUpdateVersion(request,env);
  if(path===initialPackagePath||path==='/api/products/orna/install/crx'||path.startsWith('/api/products/orna/install/crx/')){
    if(!isCrxInstallPath(path))return error(404,'not_found');
    if(request.method!=='GET'&&!(path===initialPackagePath&&request.method==='HEAD'))return error(405,'method_not_allowed');
    if(env.ORNA_CRX_INSTALL_ENABLED!=='true')return error(404,'crx_not_available');
    if(origin!==(env.AUTH_ORIGIN||'https://swordlab.dev'))return error(403,'invalid_origin');
    // Removal never needs product access. Initial installation uses the
    // durable membership boundary, not a separate deployment flag.
    if(isRemovalPath(path))return crxInstallRelease(request,env);
    const enforced=!await productAccess(null);
    if(enforced){
      if(!env.BETTER_AUTH_SECRET||env.BETTER_AUTH_SECRET.length<32)return error(503,'account_unavailable');
      const session=await createAuth(env,origin,ctx).api.getSession({headers:request.headers});
      if(!session?.user?.emailVerified)return error(401,'sign_in_required');
      if(!await productAccess(session.user.id))return activationDenied();
    }
    return crxInstallRelease(request,env,{initialDownload:enforced});
  }
  if(!path.startsWith('/api/'))return await deviceManagementAsset(request,env)??await liveBillingAsset(request,env)??env.ASSETS.fetch(request);
  if(path===paddleSandboxWebhook)return processSandboxWebhook(request,env);
  // Keep verified event delivery independent of the new-purchase release gate.
  if(path===liveWebhookPath){
    const response=await liveWebhookRequest(request,env);
    if(response.ok)ctx.waitUntil(processLiveEvents(env,fetch,Date.now(),1).catch(()=>console.warn('live_event_processing_failed')));
    return response;
  }
  // CRX3 is the only distribution channel. Reject unknown install/download
  // paths before touching account or storage bindings.
  if(path.startsWith('/api/products/orna/install/')||path.startsWith('/api/products/orna/download/'))return error(404,'not_found');
  const accountAvailable=!!(env.AUTH_DB&&env.BETTER_AUTH_SECRET?.length>=32);
  if(path==='/api/account/config'){
    const legacy=accountAvailable?await legacyRegistration():'open';
    return json({accountAvailable,registrationAvailable:!!(accountAvailable&&env.EMAIL?.send&&env.TURNSTILE_SECRET_KEY&&env.TURNSTILE_SITE_KEY),turnstileSiteKey:env.TURNSTILE_SITE_KEY||null,inviteRequired:legacy==='invitation',...(legacy==='waitlist'?{registrationMode:'waitlist'}:{})});
  }
  if(!accountAvailable)return error(503,'account_unavailable');
  // Do not trust arbitrary Host headers for auth links. Preview requires an explicitly configured origin.
  if(origin!==(env.AUTH_ORIGIN||'https://swordlab.dev'))return error(403,'invalid_origin');
  if(path.startsWith(admissionBase+'/')){
    const mode=await admissionMode(env);
    if(!mode)return error(404,'not_found');
    const operation=path.slice(admissionBase.length+1);
    if(!['config','status','waitlist','invitation','activate'].includes(operation))return error(404,'not_found');
    if(request.method!==(['config','status'].includes(operation)?'GET':'POST'))return error(405,'method_not_allowed');
    if(request.method==='POST'&&request.headers.get('origin')!==origin)return error(403,'invalid_origin');
    if(operation==='config')return json({mode});
    let input={};
    if(request.method==='POST'){try{input=await readBody(request,4096);}catch{return error(400,'invalid_request');}}
    if(operation==='invitation'){
      if(mode!=='waitlist')return error(404,'not_found');
      if(Object.keys(input).length!==1||!Object.hasOwn(input,'token'))return error(400,'invalid_request');
      return await inspectOrnaInvitation(env.AUTH_DB,input.token)?json({valid:true}):error(403,'invitation_invalid');
    }
    const session=await createAuth(env,origin,ctx).api.getSession({headers:request.headers});
    const user=session?.user?.emailVerified?session.user:null;
    if(operation==='waitlist'){
      if(mode!=='waitlist')return error(404,'not_found');
      if(session&&!user)return error(401,'sign_in_required');
      if(user){
        if(Object.keys(input).length)return error(400,'invalid_request');
      }else{
        if(Object.keys(input).length!==2||!validWaitlistEmail(normalizeWaitlistEmail(input.email)))return error(400,'invalid_request');
        if(!env.TURNSTILE_SECRET_KEY||!env.TURNSTILE_SITE_KEY)return error(503,'registration_unavailable');
        const failure=await human(input.turnstileToken,env,request);
        if(failure)return error(failure.status,failure.code);
      }
      const ip=request.headers.get('cf-connecting-ip')||'unknown';
      if(!await allowOrnaApplication(env,ip))return error(429,'rate_limited');
      return json(await joinOrnaWaitlist(env.AUTH_DB,user?user.email:input.email));
    }
    if(!user)return error(401,'sign_in_required');
    if(operation==='status'){
      const status=await getOrnaAdmission(env.AUTH_DB,user.id,mode);
      return status?json(status):error(401,'sign_in_required');
    }
    if(Object.keys(input).some(key=>key!=='token'))return error(400,'invalid_request');
    const result=await activateOrnaAdmission(env.AUTH_DB,user.id,mode,input.token);
    return result?json(result):activationDenied();
  }
  if(path==='/api/account/waitlist'){
    if(await legacyRegistration()!=='waitlist')return error(404,'not_found');
    if(request.method!=='POST')return error(405,'method_not_allowed');
    if(request.headers.get('origin')!==origin)return error(403,'invalid_origin');
    if(!env.TURNSTILE_SECRET_KEY||!env.TURNSTILE_SITE_KEY)return error(503,'registration_unavailable');
    let input;try{input=await readBody(request,4096);}catch{return error(400,'invalid_request');}
    if(!validWaitlistEmail(normalizeWaitlistEmail(input.email)))return error(400,'invalid_request');
    const failure=await human(input.turnstileToken,env,request);
    if(failure)return error(failure.status,failure.code);
    const ip=request.headers.get('cf-connecting-ip')||'unknown';
    if(!await allowWaitlistRequest(env.AUTH_DB,await digest(env.BETTER_AUTH_SECRET+':waitlist:'+ip)))return error(429,'rate_limited');
    return json(await joinWaitlist(env.AUTH_DB,input.email));
  }
  // Anonymous, read-only feature discovery for fresh installs. The commercial
  // route gate above denies discovery before launch, without any account lookup.
  if(path==='/api/products/orna/billing/v1/config')return request.method==='GET'?json({enabled:true}):error(405,'method_not_allowed');
  if(path.startsWith('/api/auth/')){
    const endpoint=path.slice('/api/auth/'.length);
    if(!authPaths.has(endpoint)&&!/^reset-password\/[A-Za-z0-9_-]+$/.test(endpoint))return error(404,'not_found');
    if(request.method==='GET'&&!['get-session','verify-email'].includes(endpoint)&&!endpoint.startsWith('reset-password/'))return error(405,'method_not_allowed');
    if(!['GET','POST'].includes(request.method))return error(405,'method_not_allowed');
    if(request.method==='POST'&&request.headers.get('origin')!==origin)return error(403,'invalid_origin');
    if(endpoint==='update-user'||endpoint==='change-password'){
      const auth=createAuth(env,origin,ctx);
      const session=await auth.api.getSession({headers:request.headers});
      if(!session?.user.emailVerified)return error(401,'sign_in_required');
      let body;try{body=await readBody(request,endpoint==='update-user'?PROFILE_BODY_LIMIT:16384);}catch{return error(400,'invalid_request');}
      const patch=endpoint==='update-user'?profilePatch(body):passwordPatch(body);
      if(!patch)return error(400,'invalid_request');
      const headers=new Headers(request.headers);headers.delete('content-length');
      return auth.handler(new Request(request.url,{method:'POST',headers,body:JSON.stringify(patch)}));
    }
    if(['sign-up/email','send-verification-email','request-password-reset'].includes(endpoint)){
      if(!env.EMAIL?.send)return error(503,'email_unavailable');
      let body;try{body=await readBody(request);}catch{return error(400,'invalid_request');}
      if(typeof body.email!=='string'||body.email.length>254)return error(400,'invalid_request');
      const verificationCallback=body.productIntent==='orna_activation'?'/account/?verified=1&product=orna&view=activation'+(body.invited===true?'&invited=1':''):body.productIntent==='orna_install'?'/account/?verified=1&product=orna&view=install':'/account/?verified=1';
      let waitlistClaim=null;
      if(endpoint==='sign-up/email'){
        if(!env.TURNSTILE_SECRET_KEY||!env.TURNSTILE_SITE_KEY)return error(503,'registration_unavailable');
        if(typeof body.name!=='string'||body.name.trim().length<2||body.name.trim().length>64||typeof body.password!=='string'||body.password.length<12||body.password.length>128)return error(400,'invalid_request');
        const failure=await human(body.turnstileToken,env,request);
        if(failure)return error(failure.status,failure.code);
        const legacy=await legacyRegistration();
        if(legacy==='waitlist'){
          waitlistClaim=await claimWaitlist(env.AUTH_DB,body.waitlistToken,body.email);
          if(!waitlistClaim)return error(403,'waitlist_required');
          body.email=waitlistClaim.email;
        }else if(legacy==='invitation'&&!await claimInvitation(env.AUTH_DB,body.inviteCode,body.email))return error(403,'invitation_required');
        body={name:body.name.trim(),email:body.email,password:body.password,callbackURL:verificationCallback};
      }else{
        body=endpoint==='send-verification-email'?{email:body.email,callbackURL:verificationCallback}:{email:body.email,redirectTo:origin+'/account/'};
      }
      const headers=new Headers(request.headers);headers.delete('content-length');
      // Better Auth can swallow verification/reset callback exceptions and return 200.
      let emailFailed=false;
      let result;
      try{result=await createAuth(env,origin,ctx,()=>{emailFailed=true;}).handler(new Request(request.url,{method:'POST',headers,body:JSON.stringify(body)}));}
      finally{if(waitlistClaim)await releaseWaitlistClaim(env.AUTH_DB,waitlistClaim);}
      if(result.status===429)return result;
      if(emailFailed||result.status>=500)return error(503,'email_unavailable');
      if(endpoint==='sign-up/email'&&!result.ok)return result;
      return json({status:'check_email'});
    }
    return createAuth(env,origin,ctx).handler(request);
  }
  if(path==='/api/account/authorize'&&request.method==='POST'){
    if(request.headers.get('origin')!==origin)return error(403,'invalid_origin');
    let input;try{input=await readBody(request);}catch{return error(400,'invalid_request');}
    const failure=authorizationFailure(input,env.ORNA_CRX_EXTENSION_ID);
    if(failure)return error(failure.status,failure.code);
    const session=await createAuth(env,origin,ctx).api.getSession({headers:request.headers});
    if(!session?.user.emailVerified)return error(401,'sign_in_required');
    if(!await productAccess(session.user.id))return activationDenied();
    return json({redirect:await issueCode(env.AUTH_DB,input,session.session.id,env.ORNA_CRX_EXTENSION_ID)});
  }
  // Console access is independent of extension quota, including when all slots are full.
  if(path==='/api/products/orna/devices'){
    if(!['GET','POST'].includes(request.method))return error(405,'method_not_allowed');
    if(request.method==='POST'&&request.headers.get('origin')!==origin)return error(403,'invalid_origin');
    const user=(await createAuth(env,origin,ctx).api.getSession({headers:request.headers}))?.user;
    if(!user?.emailVerified)return error(401,'sign_in_required');
    if(!await productAccess(user.id))return activationDenied();
    if(request.method==='GET')return json(await listOnlineSessions(env.AUTH_DB,user.id));
    let input;try{input=await readBody(request,1024);}catch{return error(400,'invalid_request');}
    if(Object.keys(input).length!==1||typeof input.device_id!=='string'||! /^[0-9a-f-]{36}$/i.test(input.device_id))return error(400,'invalid_request');
    return await removeOnlineSession(env.AUTH_DB,user.id,input.device_id)?json({ok:true}):error(404,'not_found');
  }
  const description=deviceDescription(request.headers.get('user-agent')??'',request.headers.get('cf-connecting-ip'));
  // Authenticate and atomically renew before any extension online service.
  // Token issue/refresh/upgrade and logout have independent credential checks.
  const authOperation=['token','upgrade','refresh','logout'].some(op=>path==='/api/orna/v1/account/'+op);
  const pdfTicket=path.startsWith('/api/orna/v1/pdf/')&&path.endsWith('/content')&&!bearer(request);
  if(path.startsWith('/api/orna/v1/')&&!authOperation&&!pdfTicket){
    const admitted=await admitExtension(env.AUTH_DB,bearer(request),env.ORNA_CRX_EXTENSION_ID,Date.now(),description,productAccess);
    if(admitted?.error)return extensionFailure(admitted);
    if(!admitted)return error(401,'sign_in_required');
  }
  if(path==='/api/orna/v1/account/heartbeat'&&request.method==='POST'){
    const user=await extensionPrincipal(env.AUTH_DB,bearer(request),env.ORNA_CRX_EXTENSION_ID);
    return user?json({enabled:true}):error(401,'sign_in_required');
  }
  if(path==='/api/orna/v1/account/token'&&request.method==='POST'){
    let input;try{input=await readBody(request);}catch{return error(400,'invalid_request');}
    const token=await exchangeCode(env.AUTH_DB,input,env.ORNA_CRX_EXTENSION_ID,Date.now(),description,productAccess);return token?.error?extensionFailure(token):token?json(token):error(400,'invalid_grant');
  }
  if(['upgrade','refresh'].some(op=>path==='/api/orna/v1/account/'+op)&&request.method==='POST'){
    let input;try{input=await readBody(request);}catch{return error(400,'invalid_request');}
    const token=path.endsWith('/upgrade')?await upgradeDevice(env.AUTH_DB,bearer(request),input,env.ORNA_CRX_EXTENSION_ID,Date.now(),description,productAccess):await refreshDevice(env.AUTH_DB,input,env.ORNA_CRX_EXTENSION_ID,Date.now(),description,productAccess);
    return token?.error?extensionFailure(token):token?json(token):error(400,'invalid_grant');
  }
  if(path==='/api/orna/v1/account/me'&&request.method==='GET'){
    const user=await extensionPrincipal(env.AUTH_DB,bearer(request),env.ORNA_CRX_EXTENSION_ID);return user?json({user}):error(401,'sign_in_required');
  }
  // Retain's existing-customer notifications must survive a disabled
  // purchase gate. This endpoint never opens checkout or writes provider data.
  if(path==='/api/products/orna/retain/v1/initialize'){
    if(request.method!=='GET')return error(405,'method_not_allowed');
    if(request.headers.has('origin')&&request.headers.get('origin')!==origin)return error(403,'invalid_origin');
    if(url.search)return error(400,'invalid_request');
    const user=(await createAuth(env,origin,ctx).api.getSession({headers:request.headers}))?.user;
    if(!user?.emailVerified)return error(401,'sign_in_required');
    if(!await productAccess(user.id))return activationDenied();
    try{return json(await liveRetainInitialization(env,user.id));}catch{return error(503,'live_retain_unavailable');}
  }
  if(['/api/products/orna/billing/v1/usage','/api/products/orna/billing/v1/cloud-usage'].includes(path)){
    if(request.method!=='GET')return error(405,'method_not_allowed');
    const user=(await createAuth(env,origin,ctx).api.getSession({headers:request.headers}))?.user;
    if(!user?.emailVerified)return error(401,'sign_in_required');
    if(!await productAccess(user.id))return activationDenied();
    try{return json(await (path.endsWith('/cloud-usage')?getCloudUsage:getBillingUsage)(env.AUTH_DB,user.id));}catch{return error(503,'billing_usage_unavailable');}
  }
  if(path===liveCheckoutPath){
    if(!['GET','POST'].includes(request.method))return error(405,'method_not_allowed');
    if(request.method==='POST'&&request.headers.get('origin')!==origin)return error(403,'invalid_origin');
    const user=(await createAuth(env,origin,ctx).api.getSession({headers:request.headers}))?.user;
    if(!user?.emailVerified)return error(401,'sign_in_required');
    if(!await productAccess(user.id))return activationDenied();
    if(request.method==='GET')return json(await liveCheckoutStatus(env,user.id));
    let input;try{input=await readBody(request,1024);}catch{return error(400,'invalid_request');}
    if(Object.keys(input).length!==1||!['plus','pro'].includes(input.plan))return error(400,'invalid_plan');
    try{
      const result=await createLiveCheckout(env,user.id,input.plan);
      if(result.result==='processing')ctx.waitUntil(processLiveEvents(env,fetch,Date.now(),1).catch(()=>console.warn('live_event_processing_failed')));
      return json(result);
    }catch(e){
      const conflicts=['live_existing_subscription','live_existing_checkout','live_checkout_unresolved'];
      return conflicts.includes(e.message)?error(409,e.message):error(503,'live_checkout_unavailable');
    }
  }
  if(path===liveCheckoutPath+'/link'){
    if(request.method!=='POST')return error(405,'method_not_allowed');
    if(request.headers.get('origin')!==origin)return error(403,'invalid_origin');
    const user=(await createAuth(env,origin,ctx).api.getSession({headers:request.headers}))?.user;
    if(!user?.emailVerified)return error(401,'sign_in_required');
    if(!await productAccess(user.id))return activationDenied();
    let input;try{input=await readBody(request,1024);}catch{return error(400,'invalid_request');}
    if(Object.keys(input).length!==1||typeof input.transaction_id!=='string'||!/^txn_[A-Za-z0-9_]{1,96}$/.test(input.transaction_id))return error(400,'invalid_request');
    try{
      const result=await resolveLivePaymentLink(env,user.id,input.transaction_id);
      if(result.result==='processing')ctx.waitUntil(processLiveEvents(env,fetch,Date.now(),1).catch(()=>console.warn('live_event_processing_failed')));
      return json(result);
    }catch{return error(409,'live_payment_link_unavailable');}
  }
  if(path===liveCheckoutPath+'/recover'||path===liveCheckoutPath+'/abandon'){
    if(request.method!=='POST')return error(405,'method_not_allowed');
    if(request.headers.get('origin')!==origin)return error(403,'invalid_origin');
    const user=(await createAuth(env,origin,ctx).api.getSession({headers:request.headers}))?.user;
    if(!user?.emailVerified)return error(401,'sign_in_required');
    if(!await productAccess(user.id))return activationDenied();
    let input;try{input=await readBody(request,1024);}catch{return error(400,'invalid_request');}
    const abandon=path.endsWith('/abandon');
    if(abandon?(Object.keys(input).length!==1||input.confirm!==true):Object.keys(input).length!==0)return error(400,'invalid_request');
    try{
      const result=await (abandon?abandonLiveCheckout:recoverLiveCheckout)(env,user.id);
      if(result.result==='processing')ctx.waitUntil(processLiveEvents(env,fetch,Date.now(),1).catch(()=>console.warn('live_event_processing_failed')));
      return json(result);
    }catch(e){return ['live_checkout_unresolved','live_recovery_too_early'].includes(e.message)?error(409,e.message):error(503,'live_checkout_unavailable');}
  }
  if(path.startsWith(liveManagementPath)){
    const op=path.slice(liveManagementPath.length);
    if(!['portal','cancel','resume','sync','preview','change'].includes(op))return error(404,'not_found');
    if(request.method!=='POST')return error(405,'method_not_allowed');
    if(request.headers.get('origin')!==origin)return error(403,'invalid_origin');
    const user=(await createAuth(env,origin,ctx).api.getSession({headers:request.headers}))?.user;
    if(!user?.emailVerified)return error(401,'sign_in_required');
    if(!await productAccess(user.id))return activationDenied();
    let input;try{input=await readBody(request,1024);}catch{return error(400,'invalid_request');}
    if(op==='preview'?(Object.keys(input).length!==1||!['plus','pro'].includes(input.to)):op==='change'?(Object.keys(input).length!==2||input.confirm!==true||!input.quote||typeof input.quote!=='object'):['cancel','resume'].includes(op)?(Object.keys(input).length!==1||input.confirm!==true):Object.keys(input).length!==0)return error(400,'invalid_request');
    try{return json(await ({portal:createLivePortal,cancel:cancelLiveSubscription,resume:resumeLiveSubscription,sync:syncLiveSubscription,preview:previewLivePlanChange,change:applyLivePlanChange}[op])(env,user.id,...(op==='preview'?[input.to]:op==='change'?[input.quote]:[])));}
    catch(e){const conflicts=['live_identity_required','live_mutation_pending','live_cancel_unavailable','live_cancel_unresolved','live_resume_unavailable','live_resume_unresolved','live_change_unavailable','live_quote_changed','live_change_unresolved'];return conflicts.includes(e.message)?error(409,e.message):error(503,'live_management_unavailable');}
  }
  // Read-only, versioned entitlement contracts for each existing auth path.
  // All future billing mutation and UI routes must share the release gate.
  if(path==='/api/products/orna/billing/v1/entitlements'||path==='/api/orna/v1/billing/entitlements'){
    if(request.method!=='GET')return error(405,'method_not_allowed');
    const user=path.startsWith('/api/orna/')?
      await extensionPrincipal(env.AUTH_DB,bearer(request),env.ORNA_CRX_EXTENSION_ID):
      (await createAuth(env,origin,ctx).api.getSession({headers:request.headers}))?.user;
    if(!user||(path.startsWith('/api/products/')&&!user.emailVerified))return error(401,'sign_in_required');
    if(path.startsWith('/api/products/')&&!await productAccess(user.id))return activationDenied();
    try{return json(await getEntitlements(env.AUTH_DB,user.id));}catch{return error(503,'entitlements_unavailable');}
  }
  // Trials are granted at verified registration. Legacy POST is read-only
  // and cannot create or extend a trial.
  if(path==='/api/products/orna/billing/v1/trial'||path==='/api/orna/v1/billing/trial'){
    if(!['GET','POST'].includes(request.method))return error(405,'method_not_allowed');
    const web=path.startsWith('/api/products/');
    if(web&&request.method==='POST'&&request.headers.get('origin')!==origin)return error(403,'invalid_origin');
    const user=web?(await createAuth(env,origin,ctx).api.getSession({headers:request.headers}))?.user:
      await extensionPrincipal(env.AUTH_DB,bearer(request),env.ORNA_CRX_EXTENSION_ID);
    if(!user||(web&&!user.emailVerified))return error(401,'sign_in_required');
    if(web&&!await productAccess(user.id))return activationDenied();
    if(request.method==='POST'){
      let input;try{input=await readBody(request,1024);}catch{return error(400,'invalid_request');}
      if(input.confirm!==true||Object.keys(input).length!==1)return error(400,'invalid_request');
    }
    try{
      const result=await getTrialStatus(env.AUTH_DB,user.id);
      if(result.reason==='account_ineligible')return error(403,'trial_ineligible');
      return json(result,request.method==='POST'&&result.trial.status==='not_started'?409:200);
    }catch{return error(503,'trial_unavailable');}
  }
  // Explicit clear is owner-authorized and independent of membership/plan.
  // The release switch gates every route, including status, by default.
  if(path===clearPath||path===clearPath+'/batch'){
    if(env.ORNA_CLOUD_CLEAR_ENABLED!=='true')return error(404,'not_found');
    if(url.search)return error(400,'invalid_request');
    if(!(request.method==='POST'||path===clearPath&&request.method==='GET'))return error(405,'method_not_allowed');
    if(request.method==='POST'&&request.headers.get('origin')!==origin)return error(403,'invalid_origin');
    const auth=createAuth(env,origin,ctx);
    const session=await auth.api.getSession({headers:request.headers});
    if(!session?.user?.emailVerified||!session.session?.id)return error(401,'sign_in_required');
    try{
      if(request.method==='GET')return json(await clearStatus(env.AUTH_DB,session));
      let input;try{input=await readBody(request,4096);}catch{return error(400,'invalid_request');}
      if(path===clearPath+'/batch'){
        if(Object.keys(input).length!==1||typeof input.token!=='string'||!input.token||input.token.length>2048)return error(400,'invalid_request');
        return json(await clearBatch(env.AUTH_DB,env.BETTER_AUTH_SECRET,session,input.token));
      }
      if(Object.keys(input).length!==4||input.confirm!==true||typeof input.password!=='string'||!input.password.length||input.password.length>128||
        !Number.isSafeInteger(input.reset_version)||input.reset_version<0||
        !(input.settings_updated_at===null||Number.isSafeInteger(input.settings_updated_at)&&input.settings_updated_at>=0))return error(400,'invalid_request');
      if(!await allowExportAttempt(env.AUTH_DB,session.user.id))return error(429,'rate_limited');
      try{
        const verified=await auth.api.verifyPassword({headers:request.headers,body:{password:input.password}});
        if(verified.status!==true)return error(403,'clear_password_invalid');
      }catch(e){
        if(e?.body?.code==='INVALID_PASSWORD')return error(403,'clear_password_invalid');
        return error(503,'clear_unavailable');
      }
      return json(await beginClear(env.AUTH_DB,env.BETTER_AUTH_SECRET,session,input));
    }catch(e){
      return e.message==='clear_changed'?error(409,'clear_changed'):
        e.message==='clear_authorization_invalid'?error(403,'clear_authorization_invalid'):error(503,'clear_unavailable');
    }
  }
  // Data portability is deliberately separate from normal entitlement-gated sync.
  if(path===exportPath||path===exportPath+'/page'){
    if(request.method!=='POST')return error(405,'method_not_allowed');
    if(request.headers.get('origin')!==origin)return error(403,'invalid_origin');
    if(url.search)return error(400,'invalid_request');
    const auth=createAuth(env,origin,ctx);
    const session=await auth.api.getSession({headers:request.headers});
    if(!session?.user?.emailVerified||!session.session?.id)return error(401,'sign_in_required');
    let input;try{input=await readBody(request,4096);}catch{return error(400,'invalid_request');}
    if(Object.keys(input).length!==1)return error(400,'invalid_request');
    if(path===exportPath){
      if(typeof input.password!=='string'||input.password.length<1||input.password.length>128)return error(400,'invalid_request');
      try{
        if(!await allowExportAttempt(env.AUTH_DB,session.user.id))return error(429,'rate_limited');
        try{
          const verified=await auth.api.verifyPassword({headers:request.headers,body:{password:input.password}});
          if(verified.status!==true)return error(403,'export_password_invalid');
        }catch(e){
          if(e?.body?.code==='INVALID_PASSWORD')return error(403,'export_password_invalid');
          return error(503,'export_unavailable');
        }
        return json(await beginExport(env.AUTH_DB,env.BETTER_AUTH_SECRET,session));
      }catch(e){return e.message==='clear_in_progress'?error(409,'clear_in_progress'):error(503,'export_unavailable');}
    }
    if(typeof input.cursor!=='string'||input.cursor.length>2048)return error(400,'invalid_request');
    try{return json(await exportPage(env.AUTH_DB,env.BETTER_AUTH_SECRET,session,input.cursor));}
    catch(e){return e.message==='clear_in_progress'?error(409,'clear_in_progress'):e.message==='export_changed'?error(409,'export_changed'):e.message==='export_authorization_invalid'?error(403,'export_authorization_invalid'):error(503,'export_unavailable');}
  }
  if(path==='/api/products/orna/settings'){
    if(!['GET','POST'].includes(request.method))return error(405,'method_not_allowed');
    if(request.method==='POST'&&request.headers.get('origin')!==origin)return error(403,'invalid_origin');
    const session=await createAuth(env,origin,ctx).api.getSession({headers:request.headers});
    if(!session?.user.emailVerified)return error(401,'sign_in_required');
    if(!await productAccess(session.user.id))return activationDenied();
    return settingsRequest(request,env,session.user.id);
  }
  if(path==='/api/orna/v1/settings'){
    if(!['GET','POST'].includes(request.method))return error(405,'method_not_allowed');
    const user=await extensionPrincipal(env.AUTH_DB,bearer(request),env.ORNA_CRX_EXTENSION_ID);
    return user?settingsRequest(request,env,user.id,true):error(401,'sign_in_required');
  }
  const metadataPath=/^\/api\/orna\/v1\/pdf-metadata\/([^/]+)(?:\/([^/]+))?$/.exec(path);
  if(metadataPath){
    const user=await extensionPrincipal(env.AUTH_DB,bearer(request),env.ORNA_CRX_EXTENSION_ID);
    try{if(user&&cloudEntitlementsEnabled(env)&&!await cloudRequestAllowed(env.AUTH_DB,user.id))return error(409,'sync_mode_inactive');
      return await metadataRequest(env,request,user,metadataPath[1],metadataPath[2]);}catch{return error(503,'pdf_metadata_unavailable');}
  }
  const pdfPath=/^\/api\/orna\/v1\/pdf\/([^/]+)(?:\/([^/]+))?$/.exec(path);
  if(pdfPath){
    const token=bearer(request),user=await extensionPrincipal(env.AUTH_DB,token,env.ORNA_CRX_EXTENSION_ID);
    try{return await pdfRequest(env,request,pdfPath[1],pdfPath[2],user,token);}catch{return error(503,'pdf_storage_unavailable');}
  }
  if(path.startsWith('/api/orna/v1/library/')){
    const op=path.slice('/api/orna/v1/library/'.length);
    if(!['consent','list','push'].includes(op))return error(404,'not_found');
    if(request.method!=='POST')return error(405,'method_not_allowed');
    const user=await extensionPrincipal(env.AUTH_DB,bearer(request),env.ORNA_CRX_EXTENSION_ID);
    if(!user)return error(401,'sign_in_required');
    let input;try{input=await readBody(request,op==='push'?192*1024:16384);}catch{return error(400,'invalid_request');}
    try{
      if(cloudEntitlementsEnabled(env)&&!await cloudRequestAllowed(env.AUTH_DB,user.id))return error(409,'sync_mode_inactive');
      const response=await libraryRequest(env.AUTH_DB,user.id,op,input,Date.now(),cloudEntitlementsEnabled(env));
      if(op==='push'&&response.ok&&env.ORNA_STORAGE){
        const {results}=await response.clone().json();
        await onPdfLibraryMutation(env.AUTH_DB,env.ORNA_STORAGE,user.id,results,cloudEntitlementsEnabled(env)).catch(()=>{});
        if(results.some(r=>r.record?.payload===null))await collectCoverGarbage(env.AUTH_DB,env.ORNA_STORAGE,user.id).catch(()=>{});
      }
      return response;
    }catch{return error(503,'library_unavailable');}
  }
  if(path.startsWith('/api/orna/v1/progress/')){
    const op=path.slice('/api/orna/v1/progress/'.length);
    if(!['pull','push'].includes(op))return error(404,'not_found');
    if(request.method!=='POST')return error(405,'method_not_allowed');
    const user=await extensionPrincipal(env.AUTH_DB,bearer(request),env.ORNA_CRX_EXTENSION_ID);
    if(!user)return error(401,'sign_in_required');
    let input;try{input=await readBody(request);}catch{return error(400,'invalid_request');}
    try{if(cloudEntitlementsEnabled(env)&&!await cloudRequestAllowed(env.AUTH_DB,user.id))return error(409,'sync_mode_inactive');
      return await progressRequest(env.AUTH_DB,user.id,op,input,Date.now(),cloudEntitlementsEnabled(env));}catch{return error(503,'progress_unavailable');}
  }
  if(path==='/api/orna/v1/account/logout'&&request.method==='POST'){
    let input;try{input=await readBody(request);}catch{if(!bearer(request))return error(400,'invalid_request');}
    await revokeExtension(env.AUTH_DB,bearer(request),input,env.ORNA_CRX_EXTENSION_ID);return json({ok:true});
  }
  return error(404,'not_found');
}
export default {async scheduled(_event,env,ctx){
  if((waitlistEnabled(env)||['waitlist','open'].includes(env.ORNA_ADMISSION_MODE))&&env.AUTH_DB)ctx.waitUntil(pruneWaitlistRate(env.AUTH_DB).catch(()=>console.warn('waitlist_rate_cleanup_failed')));
  if(env.ORNA_STORAGE)ctx.waitUntil(Promise.all([collectPdfGarbage(env.AUTH_DB,env.ORNA_STORAGE),collectCoverGarbage(env.AUTH_DB,env.ORNA_STORAGE)]));
  ctx.waitUntil((async()=>{
    const results=await Promise.allSettled([processLiveEvents(env),scanLiveAdjustments(env),reconcileLiveSubscriptions(env)]);
    const warnings=['live_event_processing_failed','live_adjustment_scan_failed','live_subscription_reconciliation_failed'];
    let failed=!!env.ORNA_PAYMENT_ALERT_EMAIL&&!liveConfiguration(env).ready;
    for(const [i,result] of results.entries()){
      if(result.status==='rejected'){failed=true;console.warn(warnings[i]);}
      else if(result.value.failed){failed=true;console.warn(i===0?'live_event_retry_pending':warnings[i],result.value.failed);}
    }
    try{await monitorLivePayments(env,{failed},_event?.scheduledTime??Date.now());}
    catch{console.warn('live_payment_monitor_failed');}
  })());
  // Independent of storage cleanup and the production billing release gate.
  ctx.waitUntil(reconcileSandboxSubscriptions(env).then(result=>{
    if(result.checked)console.log('sandbox_subscription_reconciliation',result);
  }).catch(()=>console.warn('sandbox_subscription_reconciliation_failed')));
},async fetch(request,env,ctx){
  try{return await handle(request,env,ctx);}catch{return error(503,'account_unavailable');}
}};
