import {consoleAsset,builtConsole} from './products/orna/console-asset.mjs';
import {openConsole,openPath} from './products/orna/console-open.mjs';
import {passwordGrant} from './products/orna/password-grant.mjs';
import {listShareShelves} from './products/orna/share-shelves.mjs';
import {shelfAccess,listShelf,bindProgress,readMedia,observeReading,bindReading} from './products/orna/shelf.mjs';
import {readingReset,readingAccess} from './products/orna/reading-reset.mjs';
import {preparePdfProviderSelection} from './products/orna/pdf-provider-selection.mjs';
import {storageAuthPath,storageAuthorizationRequest} from './products/orna/storage-auth-api.mjs';
import {ornaProductAccessAllowed,ornaActivationRequired} from './products/orna/membership.mjs';
import {exportPath,allowExportAttempt,beginExport,exportPage} from './products/orna/cloud-export.mjs';
import {clearPath,clearStatus,beginClear,clearBatch} from './products/orna/cloud-clear.mjs';
import {admissionBase,adminAdmissionPath,admissionMode,allowOrnaApplication,joinOrnaWaitlist,listOrnaWaitlist,inviteOrnaWaitlist,addAndInviteOrnaWaitlist,revokeOrnaWaitlist,inspectOrnaInvitation,getOrnaAdmission,activateOrnaAdmission} from './products/orna/admission.mjs';
import {normalizeWaitlistEmail,validWaitlistEmail,pruneWaitlistRate} from './products/orna/waitlist-rate.mjs';
import brandAssets,{fixturePage} from './brand-assets.mjs';
import {crxInstallRelease,isCrxInstallPath,isRemovalPath,isInitialPackagePath,isChromeInstallPath,publicUpdateVersionPath,publicUpdateVersion} from './products/orna/crx-install.mjs';
import { accessConfig, accessAllowed, adminRequest } from './shared/admin/admin.mjs';
import {paddleSandboxBase,paddleSandboxWebhook,sandboxPageRequest,processSandboxWebhook,reconcileSandboxSubscriptions} from './products/orna/paddle-sandbox.mjs';
import {liveWebhookPath,liveCheckoutPath,liveWebhookRequest,liveCheckoutStatus,createLiveCheckout,processLiveEvents,scanLiveAdjustments,recoverLiveCheckout,abandonLiveCheckout,resolveLivePaymentLink} from './products/orna/paddle-live-checkout.mjs';
import {liveManagementPath,createLivePortal,cancelLiveSubscription,resumeLiveSubscription,syncLiveSubscription,reconcileLiveSubscriptions,previewLivePlanChange,applyLivePlanChange} from './products/orna/paddle-live-management.mjs';
import {liveRetainInitialization,liveConfiguration} from './products/orna/paddle-live.mjs';
import {monitorLivePayments} from './products/orna/payment-alerts.mjs';
import {liveBillingAsset,getBillingUsage,getCloudUsage} from './products/orna/live-billing-ui.mjs';
import {getConsoleSettings,getSettings,setSettings,validSettings,validVersionedSettings} from './products/orna/settings.mjs';
import {readingActivityRequest} from './products/orna/reading-activity.mjs';
import {consoleReader} from './products/orna/console-read.mjs';
import {translationConfigRequest,translationStatement} from './products/orna/translation-config.mjs';
import { progressRequest } from './products/orna/progress.mjs';
import {pdfEntry} from './products/orna/pdf-entry.mjs';
import {pdfRequest,onPdfLibraryMutation,collectPdfGarbage} from './products/orna/pdf-storage.mjs';
import {externalPdfUploadRequest,isExternalUploadOperation} from './products/orna/external-pdf-upload-api.mjs';
import {metadataRequest,collectCoverGarbage} from './products/orna/pdf-metadata.mjs';
import {libraryRequest,moveCategory} from './products/orna/library.mjs';
import {annotationsRequest,annotationBytes} from './products/orna/annotations.mjs';
import {checkoutEnabled,getEntitlements,getTrialStatus} from './products/orna/billing.mjs';
import {cloudAccess} from './products/orna/cloud-retention.mjs';
import { createAuth,readSession } from './shared/auth/auth.mjs';
import { nativeClient, authorizationFailure, issueCode, exchangeCode, extensionPrincipal, revokeDevice, upgradeDevice, refreshDevice, admitDevice } from './shared/auth/extension.mjs';
import {deviceManagementAsset} from './products/orna/device-ui.mjs';
import {deviceDescription,listOnlineSessions,removeOnlineSession} from './products/orna/online-leases.mjs';
import {profilePatch,passwordPatch,PROFILE_BODY_LIMIT} from './shared/auth/profile.mjs';
const authPaths = new Set(['sign-up/email','sign-in/email','sign-out','get-session','verify-email','send-verification-email','request-password-reset','reset-password','update-user','change-password']);
const json=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const error=(status,code)=>json({error:code},status);
const activationDenied=()=>json(ornaActivationRequired,403);
const extensionFailure=result=>json(result,result.error===ornaActivationRequired.error?403:409);
function syncFailure(cause,fallback){
  for(const code of ['clear_in_progress','reading_reset_required']){
    if(cause?.message?.includes(code))return error(409,code);
  }
  return error(503,fallback);
}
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
function settingsView(settings,billing,current,reset=null,requireVersion=false){
  const entitlement=billing.entitlements,capabilities=entitlement.capabilities;
  return {...settings,...(reset?.version?{reading_reset:reset}:{}),
    providers:settings.providers.map(provider=>({...provider,available:provider.available&&(provider.mode==='off'||capabilities.cloud_sync&&current.allowed)})),
    pdf_storage_providers:settings.pdf_storage_providers.map(provider=>({...provider,implemented:provider.available,available:provider.available&&capabilities.cloud_sync&&current.allowed&&(provider.provider==='orna_cloud'||billing.effective_plan==='pro')})),
    sync_mode:current.allowed?settings.sync_mode:'off',
    store_online_pdfs:current.allowed&&settings.store_online_pdfs&&capabilities.online_pdf_storage,
    sync_local_pdfs:current.allowed&&settings.sync_local_pdfs&&capabilities.local_pdf_storage,
    ...(!requireVersion?{capabilities}:{entitlement_limits:{synced_records:entitlement.limits.synced_records,storage_bytes:entitlement.limits.storage_bytes}}),
    local_pdf_progress_sync:current.allowed&&settings.sync_mode==='orna_cloud'&&capabilities.local_pdf_progress_sync};
}
async function settingsRequest(request,env,userId,requireVersion=false){
  const snapshot=!requireVersion&&request.method==='GET'?await getConsoleSettings(env.AUTH_DB,userId):null;
  const billing=snapshot?.billing??await getEntitlements(env.AUTH_DB,userId);
  const entitlement=billing.entitlements;
  const reset=requireVersion?await readingReset(env.AUTH_DB,userId):null;
  const capabilities=entitlement?.capabilities;
  const access=snapshot?{allowed:capabilities.cloud_sync}:await cloudAccess(env.AUTH_DB,userId);
  const allowed=capabilities.cloud_sync&&access.allowed;
  const canStart=allowed;
  const view=(settings,current=access)=>settingsView(settings,billing,current,reset,requireVersion);
  if(request.method==='GET')return json(view(snapshot?.settings??await getSettings(env.AUTH_DB,userId)));
  let input;try{input=await readBody(request);}catch{return error(400,'invalid_request');}
  if(!(requireVersion?validVersionedSettings(input):validSettings(input)))return error(400,'invalid_sync_mode');
  if(input.sync_mode==='orna_cloud'&&!canStart)
    return error(403,'cloud_sync_not_entitled');
  if(input.sync_mode==='orna_cloud'&&input.sync_local_pdfs===true&&!capabilities.local_pdf_storage)
    return error(403,'pdf_storage_not_entitled');
  let saved,proof=null;
  try{
    if(input.pdf_storage_provider)proof=await preparePdfProviderSelection(env.AUTH_DB,env,userId,input.pdf_storage_provider,billing.effective_plan);
    saved=await setSettings(env.AUTH_DB,userId,input,Date.now(),proof);
  }catch(e){
    if(e.message?.includes('clear_in_progress'))return error(409,'clear_in_progress');
    if(e.message==='pdf_storage_not_entitled')return error(403,e.message);
    if(['pdf_provider_authorization_required','pdf_provider_unavailable','pdf_provider_busy'].includes(e.message))return error(409,e.message);
    throw e;
  }
  return saved?json(view(saved,await cloudAccess(env.AUTH_DB,userId))):error(409,'sync_mode_confirmation_required');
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
const protectedPath=path=>/^\/(?:admin|api|orna\/pdf)(?:\/|$)/i.test(path);
function ambiguousProtectedPath(path){
  if(/^\/(?:admin|api|orna\/pdf)(?:\/|$)/.test(path))return false;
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
const consoleReads=new Set(['settings','translation/config','devices','storage-auth/v1/connections',
  'billing/v1/trial','billing/v1/checkout','billing/v1/cloud-usage','data/v1/clear'].map(path=>'/api/products/orna/'+path));
async function handle(request,env,ctx,reader,bundle) {
  const url=new URL(request.url),path=url.pathname,origin=url.origin;
  const productAccess=userId=>ornaProductAccessAllowed(env,userId);
  // A configured deployment must not open registration before its membership
  // boundary exists. Once switched, account signup is independent of admission.
  const registrationReady=async()=>env.ORNA_ADMISSION_MODE===undefined||!await productAccess(null);
  // Asset-origin requests must never enter the website/auth/admin router.
  if(url.hostname==='assets.swordlab.dev')return brandAssets.fetch(request,env);
  if(ambiguousProtectedPath(path)||path==='/api')return error(404,'not_found');
  if(path==='/orna/pdf'||path.startsWith('/orna/pdf/')){
    if(origin!==(env.AUTH_ORIGIN||'https://swordlab.dev'))return error(403,'invalid_origin');
    if(url.href.split('#',1)[0]!==origin+path||!/^\/orna\/pdf\/[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]\.pdf$/.test(path))return error(404,'not_found');
    return pdfEntry(request.method);
  }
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
    if(path==='/admin/account/invitations'||path.startsWith('/admin/account/invitations/'))return error(404,'not_found');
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
  if(isInitialPackagePath(path)||path==='/api/products/orna/install/crx'||path.startsWith('/api/products/orna/install/crx/')){
    if(!isCrxInstallPath(path))return error(404,'not_found');
    if(request.method!=='GET'&&!(isInitialPackagePath(path)&&request.method==='HEAD'))return error(405,'method_not_allowed');
    if(origin!==(env.AUTH_ORIGIN||'https://swordlab.dev'))return error(403,'invalid_origin');
    // Removal never needs product access. Initial installation uses the
    // durable membership boundary, not a separate deployment flag.
    if(isRemovalPath(path))return crxInstallRelease(request,env);
    const chrome=isChromeInstallPath(path),enforced=chrome||!await productAccess(null);
    if(enforced){
      if(!env.BETTER_AUTH_SECRET||env.BETTER_AUTH_SECRET.length<32)return error(503,'account_unavailable');
      const session=await createAuth(env,origin,ctx).api.getSession({headers:request.headers});
      if(!session?.user?.emailVerified)return error(401,'sign_in_required');
      if(!await productAccess(session.user.id))return activationDenied();
    }
    return crxInstallRelease(request,env,{initialDownload:enforced});
  }
  if(!path.startsWith('/api/')){
    const document=builtConsole(request,env,url,bundle);
    if(document)return document;
    const asset=await deviceManagementAsset(request,env)??await liveBillingAsset(request,env);
    return await consoleAsset(request,env,url,asset)??env.ASSETS.fetch(request);
  }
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
    return json({accountAvailable,registrationAvailable:!!(accountAvailable&&env.EMAIL?.send&&env.TURNSTILE_SECRET_KEY&&env.TURNSTILE_SITE_KEY&&await registrationReady()),turnstileSiteKey:env.TURNSTILE_SITE_KEY||null});
  }
  if(!accountAvailable)return error(503,'account_unavailable');
  // Do not trust arbitrary Host headers for auth links. Preview requires an explicitly configured origin.
  if(origin!==(env.AUTH_ORIGIN||'https://swordlab.dev'))return error(403,'invalid_origin');
  if(path.startsWith(openPath))return openConsole(request,env,url,settingsView);
  const consoleSession=()=>{
    if(request.method!=='GET')return createAuth(env,origin,ctx).api.getSession({headers:request.headers});
    const load=()=>readSession(env,origin,request);
    return reader?reader.session(load):load();
  };
  if(storageAuthPath(path))return storageAuthorizationRequest(request,env,{
    getSession:consoleSession,productAccess,reader
  });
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
  // Existing clients discover the permanent billing API without account lookup.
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
      // Only a failed delivery after sign-up can send a new user to Resend.
      const unavailable=endpoint==='sign-up/email'?'registration_unavailable':'email_unavailable';
      if(!env.EMAIL?.send)return error(503,unavailable);
      let body;try{body=await readBody(request);}catch{return error(400,'invalid_request');}
      if(typeof body.email!=='string'||body.email.length>254)return error(400,'invalid_request');
      const verificationCallback=body.productIntent==='orna_activation'?'/account/?verified=1&product=orna&view=activation'+(body.invited===true?'&invited=1':''):body.productIntent==='orna_install'?'/account/?verified=1&product=orna&view=install':'/account/?verified=1';
      if(endpoint==='sign-up/email'){
        if(!env.TURNSTILE_SECRET_KEY||!env.TURNSTILE_SITE_KEY||!await registrationReady())return error(503,'registration_unavailable');
        if(typeof body.name!=='string'||body.name.trim().length<2||body.name.trim().length>64||typeof body.password!=='string'||body.password.length<12||body.password.length>128)return error(400,'invalid_request');
        const failure=await human(body.turnstileToken,env,request);
        if(failure)return error(failure.status,failure.code);
        body={name:body.name.trim(),email:body.email,password:body.password,callbackURL:verificationCallback};
      }else{
        body=endpoint==='send-verification-email'?{email:body.email,callbackURL:verificationCallback}:{email:body.email,redirectTo:origin+'/account/'};
      }
      const headers=new Headers(request.headers);headers.delete('content-length');
      // Better Auth can swallow verification/reset callback exceptions and return 200.
      let emailFailed=false;
      const result=await createAuth(env,origin,ctx,()=>{emailFailed=true;}).handler(new Request(request.url,{method:'POST',headers,body:JSON.stringify(body)}));
      if(result.status===429)return result;
      if(emailFailed)return error(503,'email_unavailable');
      if(result.status>=500)return error(503,unavailable);
      if(endpoint==='sign-up/email'&&!result.ok)return result;
      return json({status:'check_email'});
    }
    if(endpoint==='get-session'&&request.method==='GET')return readSession(env,origin,request);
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
    const user=(await consoleSession())?.user;
    if(!user?.emailVerified)return error(401,'sign_in_required');
    if(request.method==='GET')return reader.read(user.id,async db=>json(await listOnlineSessions(db,user.id)),activationDenied);
    if(!await productAccess(user.id))return activationDenied();
    let input;try{input=await readBody(request,1024);}catch{return error(400,'invalid_request');}
    if(Object.keys(input).length!==1||typeof input.device_id!=='string'||! /^[0-9a-f-]{36}$/i.test(input.device_id))return error(400,'invalid_request');
    return await removeOnlineSession(env.AUTH_DB,user.id,input.device_id)?json({ok:true}):error(404,'not_found');
  }
  const description=deviceDescription(request.headers.get('user-agent')??'',request.headers.get('cf-connecting-ip'));
  // Resolve permissions from the authenticated session, never a client/version header.
  const authOperation=['token','upgrade','refresh','logout'].some(op=>path==='/api/orna/v1/account/'+op);
  const pdfTicket=path.startsWith('/api/orna/v1/pdf/')&&path.endsWith('/content')&&!bearer(request);
  const createOnly=request.headers.get('X-Orna-Create-Only')==='1';
  const boundCatalog=path==='/api/orna/v1/library/push'&&request.headers.has('X-Orna-Record-Created-At');
  const catalogWrite=path==='/api/orna/v1/library/push'&&request.method==='POST'||
    /^\/api\/orna\/v1\/pdf\/[A-Za-z0-9_-]{43}$/.test(path)&&request.method==='PUT';
  const mediaRead=/^\/api\/orna\/v1\/(?:pdf\/[A-Za-z0-9_-]{43}\/content|pdf-metadata\/[A-Za-z0-9_-]{43}\/cover)$/.test(path)
    &&['GET','HEAD'].includes(request.method);
  const readAnnotations=request.method==='GET'&&/^\/api\/orna\/v1\/annotations\/[A-Za-z0-9_-]{43}$/.test(path);
  const translationConfig=path==='/api/orna/v1/translation/config';
  const readTranslation=translationConfig&&request.method==='GET';
  const boundRead=mediaRead||readAnnotations||readTranslation;
  const readerOperation=catalogWrite||boundRead||request.method==='POST'&&[
    '/api/orna/v1/account/heartbeat','/api/orna/v1/library/list','/api/orna/v1/progress/push','/api/orna/v1/reading-activity/sync'
  ].includes(path);
  const foreignOrigin=request.headers.has('origin')&&request.headers.get('origin')!==origin;
  let admitted=null,session=null,writeSession=null,shelf;
  const accessShelf=()=>shelf??=shelfAccess(env,admitted.id,request);
  if(path.startsWith('/api/orna/v1/')&&!authOperation&&!pdfTicket){
    // Reject revoked rights and malformed reader operations before extending
    // their lease. Reuse this authorization snapshot for the requested view.
    const authorize=async(id,restricted)=>{
      if(!restricted)return productAccess(id);
      if(foreignOrigin)return error(403,'invalid_origin');
      if(catalogWrite&&!createOnly&&!boundCatalog)return error(403,'create_only_required');
      if((catalogWrite||boundRead||path.endsWith('/progress/push')||path.endsWith('/reading-activity/sync'))&&
        !request.headers.has('X-Orna-Reset-Version'))
        return error(409,'reading_reset_required');
      if(readAnnotations&&!request.headers.has('X-Orna-Record-Created-At'))return error(400,'invalid_request');
      shelf=await shelfAccess(env,id,request);
      return shelf instanceof Response?shelf:true;
    };
    const auth=await admitDevice(env.AUTH_DB,bearer(request),env.ORNA_CRX_EXTENSION_ID,Date.now(),description,authorize,readerOperation);
    if(auth instanceof Response)return auth;
    if(auth?.error)return extensionFailure(auth);
    if(!auth)return error(401,'sign_in_required');
    ({user:admitted,session}=auth);
    if(catalogWrite&&createOnly)writeSession=session;
  }
  if(path==='/api/orna/v1/account/heartbeat'&&request.method==='POST'){
    let input={};
    if(request.body)try{input=await readBody(request);}catch{return error(400,'invalid_request');}
    if(input.view!=='shelf')return json({enabled:true});
    const grant=await accessShelf();
    return grant instanceof Response?grant:json({enabled:true,...grant});
  }
  if(path==='/api/orna/v1/account/token'&&request.method==='POST'){
    let input;try{input=await readBody(request);}catch{return error(400,'invalid_request');}
    if(input.grant_type==='password'){
      if(foreignOrigin)return error(403,'invalid_origin');
      return passwordGrant(env,ctx,request,input);
    }
    const token=await exchangeCode(env.AUTH_DB,input,env.ORNA_CRX_EXTENSION_ID,Date.now(),description,productAccess);
    return token?.error?extensionFailure(token):token?json(token):error(400,'invalid_grant');
  }
  if(['upgrade','refresh'].some(op=>path==='/api/orna/v1/account/'+op)&&request.method==='POST'){
    let input;try{input=await readBody(request);}catch{return error(400,'invalid_request');}
    const native=input.client_id===nativeClient;
    if(native&&foreignOrigin)return error(403,'invalid_origin');
    let grant;
    const authorize=native?async id=>{
      grant=await shelfAccess(env,id,request);
      return !(grant instanceof Response);
    }:productAccess;
    const token=path.endsWith('/upgrade')
      ?await upgradeDevice(env.AUTH_DB,bearer(request),input,env.ORNA_CRX_EXTENSION_ID,Date.now(),description,productAccess)
      :await refreshDevice(env.AUTH_DB,input,env.ORNA_CRX_EXTENSION_ID,Date.now(),native?{ip:description?.ip}:description,authorize);
    if(grant instanceof Response)return grant;
    if(token?.error)return extensionFailure(token);
    if(!token)return native?error(401,'sign_in_required'):error(400,'invalid_grant');
    return json(grant?{...token,plan:grant.plan,reset_version:grant.reset_version}:token);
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
    const user=(await consoleSession())?.user;
    if(!user?.emailVerified)return error(401,'sign_in_required');
    if(!await productAccess(user.id))return activationDenied();
    try{return json(await liveRetainInitialization(env,user.id));}catch{return error(503,'live_retain_unavailable');}
  }
  if(['/api/products/orna/billing/v1/usage','/api/products/orna/billing/v1/cloud-usage'].includes(path)){
    if(request.method!=='GET')return error(405,'method_not_allowed');
    const user=(await consoleSession())?.user;
    if(!user?.emailVerified)return error(401,'sign_in_required');
    if(!reader&&!await productAccess(user.id))return activationDenied();
    try{
      if(reader)return await reader.read(user.id,async db=>json(await getCloudUsage(db,user.id)),activationDenied);
      return json(await getBillingUsage(env.AUTH_DB,user.id));
    }catch{return error(503,'billing_usage_unavailable');}
  }
  if(path===liveCheckoutPath){
    if(!['GET','POST'].includes(request.method))return error(405,'method_not_allowed');
    if(request.method==='POST'&&request.headers.get('origin')!==origin)return error(403,'invalid_origin');
    const user=(await consoleSession())?.user;
    if(!user?.emailVerified)return error(401,'sign_in_required');
    if(request.method==='GET')return reader.read(user.id,async db=>json(await liveCheckoutStatus({...env,AUTH_DB:db},user.id)),activationDenied);
    if(!await productAccess(user.id))return activationDenied();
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
  // Translation credentials belong to the account. A restricted reader must
  // already have passed the device and active shelf checks above.
  const translationPath='/api/products/orna/translation/config';
  const reveal=path===translationPath+'/reveal';
  if(path===translationPath||reveal||translationConfig){
    const extension=translationConfig;
    if(url.search)return error(400,'invalid_request');
    if(reveal&&request.method!=='POST')return error(405,'method_not_allowed');
    if(extension?request.method!=='GET':!['GET','POST','DELETE'].includes(request.method))return error(405,'method_not_allowed');
    if(!extension&&request.method!=='GET'&&request.headers.get('origin')!==origin)return error(403,'invalid_origin');
    const user=extension?admitted:(await consoleSession())?.user;
    if(!user||(!extension&&!user.emailVerified))return error(401,'sign_in_required');
    if(reader)return reader.read(user.id,async db=>{
      const [result]=await db.batch([translationStatement(db,user.id)]);
      return translationConfigRequest({env,userId:user.id,method:'GET',snapshot:result.results[0]??null});
    },activationDenied);
    if(!extension&&!await productAccess(user.id))return activationDenied();
    let body;
    if(request.method==='POST'){try{body=await readBody(request,2048);}catch{return error(400,'invalid_request');}}
    return translationConfigRequest({db:env.AUTH_DB,env,userId:user.id,method:request.method,body,extension,reveal});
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
    const user=web?(await consoleSession())?.user:
      await extensionPrincipal(env.AUTH_DB,bearer(request),env.ORNA_CRX_EXTENSION_ID);
    if(!user||(web&&!user.emailVerified))return error(401,'sign_in_required');
    if(web&&!reader&&!await productAccess(user.id))return activationDenied();
    if(request.method==='POST'){
      let input;try{input=await readBody(request,1024);}catch{return error(400,'invalid_request');}
      if(input.confirm!==true||Object.keys(input).length!==1)return error(400,'invalid_request');
    }
    const trial=async db=>{
      const result=await getTrialStatus(db,user.id);
      if(result.reason==='account_ineligible')return error(403,'trial_ineligible');
      return json(result,request.method==='POST'&&result.trial.status==='not_started'?409:200);
    };
    try{return await (reader?reader.read(user.id,trial,activationDenied):trial(env.AUTH_DB));}
    catch{return error(503,'trial_unavailable');}
  }
  // Explicit clear is owner-authorized and independent of membership/plan.
  if(path===clearPath||path===clearPath+'/batch'){
    if(url.search)return error(400,'invalid_request');
    if(!(request.method==='POST'||path===clearPath&&request.method==='GET'))return error(405,'method_not_allowed');
    if(request.method==='POST'&&request.headers.get('origin')!==origin)return error(403,'invalid_origin');
    const auth=request.method==='POST'?createAuth(env,origin,ctx):null;
    const session=auth?await auth.api.getSession({headers:request.headers}):await consoleSession();
    if(!session?.user?.emailVerified||!session.session?.id)return error(401,'sign_in_required');
    try{
      if(request.method==='GET')return json(await reader.database(()=>clearStatus(env.AUTH_DB,session)));
      let input;try{input=await readBody(request,4096);}catch{return error(400,'invalid_request');}
      if(path===clearPath+'/batch'){
        if(Object.keys(input).length!==1||typeof input.token!=='string'||!input.token||input.token.length>2048)return error(400,'invalid_request');
        return json(await clearBatch(env.AUTH_DB,env.BETTER_AUTH_SECRET,session,input.token));
      }
      if(Object.keys(input).length!==7||typeof input.expected_user_id!=='string'||!input.expected_user_id||
        !['all_reading_data','cloud_only'].includes(input.scope)||typeof input.expected_clearing!=='boolean'||
        input.confirm!==true||typeof input.password!=='string'||!input.password.length||input.password.length>128||
        !Number.isSafeInteger(input.reset_version)||input.reset_version<0||
        !(input.settings_updated_at===null||Number.isSafeInteger(input.settings_updated_at)&&input.settings_updated_at>=0))return error(400,'invalid_request');
      if(input.expected_user_id!==session.user.id)return error(409,'clear_changed');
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
    const session=await consoleSession();
    if(!session?.user.emailVerified)return error(401,'sign_in_required');
    if(reader)return reader.read(session.user.id,db=>settingsRequest(request,{...env,AUTH_DB:db},session.user.id),activationDenied);
    if(!await productAccess(session.user.id))return activationDenied();
    return settingsRequest(request,env,session.user.id);
  }
  if(path==='/api/orna/v1/settings'){
    if(!['GET','POST'].includes(request.method))return error(405,'method_not_allowed');
    const user=await extensionPrincipal(env.AUTH_DB,bearer(request),env.ORNA_CRX_EXTENSION_ID);
    return user?settingsRequest(request,env,user.id,true):error(401,'sign_in_required');
  }
  const withGeneration=async(key,cover,open)=>{
    if(!mediaRead||!session||(!session.restricted&&!request.headers.has('X-Orna-Record-Created-At')))return open();
    const grant=await accessShelf();
    return grant instanceof Response?grant:readMedia(env.AUTH_DB,admitted.id,request,grant,key,cover,open);
  };
  const metadataPath=/^\/api\/orna\/v1\/pdf-metadata\/([^/]+)(?:\/([^/]+))?$/.exec(path);
  if(metadataPath){
    if(metadataPath[2]==='cover'&&request.method!=='GET')return error(405,'method_not_allowed');
    const user=admitted;
    const reset=await readingAccess(env.AUTH_DB,user.id,request,request.method==='POST');
    if(reset.error)return error(409,reset.error);
    try{if(user&&!await cloudRequestAllowed(env.AUTH_DB,user.id))return error(409,'sync_mode_inactive');
      return await withGeneration(metadataPath[1],true,()=>metadataRequest(env,request,user,metadataPath[1],metadataPath[2],reset.version));}catch(e){return syncFailure(e,'pdf_metadata_unavailable');}
  }
  const pdfPath=/^\/api\/orna\/v1\/pdf\/([^/]+)(?:\/([^/]+))?$/.exec(path);
  if(pdfPath){
    const token=bearer(request),user=admitted;
    const write=request.method==='PUT'||request.method==='POST'&&!['open','open-direct'].includes(pdfPath[2]);
    const reset=user?await readingAccess(env.AUTH_DB,user.id,request,write):null;
    if(reset?.error)return error(409,reset.error);
    try{if(isExternalUploadOperation(pdfPath[2]))return await externalPdfUploadRequest(env,request,pdfPath[1],pdfPath[2],user,token,{resetVersion:reset?.version});
      return await withGeneration(pdfPath[1],false,()=>pdfRequest(env,request,pdfPath[1],pdfPath[2],user,token,reset?.version,writeSession));}catch(e){return syncFailure(e,'pdf_storage_unavailable');}
  }
  if(path.startsWith('/api/orna/v1/annotations/')){
    if(url.search)return error(400,'invalid_request');
    if(request.method!=='GET'&&request.method!=='PUT')return error(405,'method_not_allowed');
    const key=path.slice('/api/orna/v1/annotations/'.length),write=request.method==='PUT';
    const reset=await readingAccess(env.AUTH_DB,admitted.id,request,write);
    if(reset.error)return error(409,reset.error);
    let body;
    if(write){
      try{body=await readBody(request,annotationBytes);}
      catch(e){return e.message==='too_large'?error(413,'annotations_too_large'):error(400,'invalid_request');}
    }
    try{
      const created=request.headers.get('X-Orna-Record-Created-At');
      const binding=session.restricted?await bindReading(env.AUTH_DB,admitted.id,shelf,session,key,created):null;
      if(binding instanceof Response)return binding;
      return await annotationsRequest(env.AUTH_DB,admitted.id,key,created,body,reset.version,binding);
    }catch(e){return syncFailure(e,'annotations_unavailable');}
  }
  if(path.startsWith('/api/orna/v1/library/')){
    const op=path.slice('/api/orna/v1/library/'.length);
    if(!['consent','list','push'].includes(op))return error(404,'not_found');
    if(request.method!=='POST')return error(405,'method_not_allowed');
    const user=admitted;
    const reset=await readingAccess(env.AUTH_DB,user.id,request,op!=='list');
    if(reset.error)return error(409,reset.error);
    let input;try{input=await readBody(request,op==='push'?192*1024:16384);}catch{return error(400,'invalid_request');}
    try{
      if(!await cloudRequestAllowed(env.AUTH_DB,user.id))return error(409,'sync_mode_inactive');
      if(op==='list'&&['share','shelf'].includes(input.view)){
        const grant=await accessShelf();
        const list=input.view==='share'?listShareShelves:listShelf;
        return grant instanceof Response?grant:await list(env.AUTH_DB,user.id,grant,input);
      }
      if(op==='list'&&session.restricted)return error(403,'shelf_view_required');
      // Full sync can carry the same generation header. Only the change
      // shape selects a sparse operation. No reader gets general writes.
      const categoryName=request.headers.get('X-Orna-Category-Name');
      if(op==='push'&&!createOnly){
        const change=input.changes?.[0]??{};
        const move=Object.hasOwn(change,'from_category_id');
        if(move||Object.hasOwn(change,'reading_started_at')||
          Object.hasOwn(change,'last_read_at')&&!Object.hasOwn(change,'payload')){
          if(!boundCatalog)return error(400,'invalid_request');
          if(!request.headers.has('X-Orna-Reset-Version'))return error(409,'reading_reset_required');
          const grant=await accessShelf();
          if(grant instanceof Response)return grant;
          const created=request.headers.get('X-Orna-Record-Created-At');
          return move?await moveCategory(env.AUTH_DB,user.id,grant.reset_version,session,input,created,categoryName)
            :await observeReading(env.AUTH_DB,user.id,grant,session,input,created);
        }
        if(session.restricted)return error(403,'create_only_required');
      }
      const response=await libraryRequest(env.AUTH_DB,user.id,op,input,Date.now(),{resetVersion:reset.version,writeSession,categoryName});
      if(op==='push'&&response.ok&&env.ORNA_STORAGE){
        const {results}=await response.clone().json();
        await onPdfLibraryMutation(env.AUTH_DB,env.ORNA_STORAGE,user.id,results,reset.version).catch(()=>{});
        if(results.some(r=>r.record?.payload===null))await collectCoverGarbage(env.AUTH_DB,env.ORNA_STORAGE,user.id).catch(()=>{});
      }
      return response;
    }catch(e){return syncFailure(e,'library_unavailable');}
  }
  if(path==='/api/orna/v1/reading-activity/sync'){
    if(request.method!=='POST')return error(405,'method_not_allowed');
    const user=admitted;
    const reset=await readingAccess(env.AUTH_DB,user.id,request,true);
    if(reset.error)return error(409,reset.error);
    let input;try{input=await readBody(request,8192);}catch{return error(400,'invalid_request');}
    try{return await readingActivityRequest(env.AUTH_DB,user.id,input,{resetVersion:reset.version});}
    catch(e){return syncFailure(e,'reading_activity_unavailable');}
  }
  if(path.startsWith('/api/orna/v1/progress/')){
    const op=path.slice('/api/orna/v1/progress/'.length);
    if(!['pull','push'].includes(op))return error(404,'not_found');
    if(request.method!=='POST')return error(405,'method_not_allowed');
    const user=admitted;
    const reset=await readingAccess(env.AUTH_DB,user.id,request,op==='push');
    if(reset.error)return error(409,reset.error);
    let input;try{input=await readBody(request);}catch{return error(400,'invalid_request');}
    try{if(!await cloudRequestAllowed(env.AUTH_DB,user.id))return error(409,'sync_mode_inactive');
      let binding=null;
      if(op==='push'&&(session.restricted||Array.isArray(input.changes)&&input.changes.some(c=>c?.record_key!==undefined))){
        const grant=await accessShelf();
        if(grant instanceof Response)return grant;
        binding=await bindProgress(env.AUTH_DB,user.id,grant,session,input);
        if(binding instanceof Response)return binding;
      }
      return await progressRequest(env.AUTH_DB,user.id,op,input,Date.now(),{resetVersion:reset.version,reader:binding});}catch(e){return syncFailure(e,'progress_unavailable');}
  }
  if(path==='/api/orna/v1/account/logout'&&request.method==='POST'){
    let input;try{input=await readBody(request);}catch{if(!bearer(request))return error(400,'invalid_request');}
    if(input?.client_id===nativeClient&&foreignOrigin)return error(403,'invalid_origin');
    await revokeDevice(env.AUTH_DB,bearer(request),input,env.ORNA_CRX_EXTENSION_ID);return json({ok:true});
  }
  return error(404,'not_found');
}
export default {async scheduled(_event,env,ctx){
  if(['waitlist','open'].includes(env.ORNA_ADMISSION_MODE)&&env.AUTH_DB)ctx.waitUntil(pruneWaitlistRate(env.AUTH_DB).catch(()=>console.warn('waitlist_rate_cleanup_failed')));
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
},async fetch(request,env,ctx,bundle){
  try{
    const reader=request.method==='GET'&&consoleReads.has(new URL(request.url).pathname)?consoleReader(env):null;
    const response=await handle(request,env,ctx,reader,bundle);
    return reader?reader.finish(response):response;
  }catch{return error(503,'account_unavailable');}
}};
