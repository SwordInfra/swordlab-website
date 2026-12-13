const root='/console/orna/devices';
const script='<script type="module" src="/assets/orna-coming-soon.js"></script>';
const panel=`<section class="billing-subscription" aria-label="Devices" data-online-devices>
  <p id="device-message" role="status" aria-live="polite">Loading devices…</p>
  <button class="secondary" id="device-retry" type="button" hidden>Retry</button>
  <div id="device-content" hidden>
    <section class="settings-card device-card" aria-labelledby="device-usage-title">
      <div class="device-summary"><h2 id="device-usage-title">Device usage</h2><span id="device-plan" class="device-plan cloud-plan-badge"></span></div>
      <div class="device-usage-summary"><strong id="device-count"><span id="device-online"></span> <span class="device-limit" id="device-limit"></span></strong><p id="device-capacity"></p></div>
      <div class="billing-usage device-usage"><progress id="device-progress" aria-label="Online devices" max="1" value="0"></progress></div>
      <p id="device-limit-note" class="device-note" hidden></p>
    </section>
    <section class="settings-card device-card" aria-labelledby="device-list-title"><h2 id="device-list-title">Device list</h2><div id="device-list" class="device-list"></div></section>
  </div>
</section>
<dialog id="device-dialog" class="billing-dialog" aria-labelledby="device-dialog-title">
  <h2 id="device-dialog-title">Remove device?</h2>
  <div id="device-dialog-summary" class="device-dialog-summary"><span id="device-dialog-icon" class="device-icon"></span><div><strong id="device-dialog-name"></strong><p id="device-dialog-ip"></p></div></div><p>Removing a device signs it out without deleting its local reading data.</p>
  <div class="billing-actions"><button class="secondary" id="device-cancel" type="button">Cancel</button><button class="secondary device-confirm-remove" id="device-confirm" type="button">Remove device</button></div>
</dialog>`;
export async function deviceManagementAsset(request,env){
  const url=new URL(request.url);
  if(request.method!=='GET'||url.origin!==(env.AUTH_ORIGIN||'https://swordlab.dev')||!env.AUTH_DB||!(env.BETTER_AUTH_SECRET?.length>=32)||![root,root+'/',root+'/index.html'].includes(url.pathname))return null;
  const headers=new Headers(request.headers);headers.delete('if-none-match');headers.delete('if-modified-since');
  const res=await env.ASSETS.fetch(new Request(request,{headers}));
  if(res.status!==200||!res.headers.get('content-type')?.includes('text/html'))return res;
  const original=await res.text(),start='<!-- device-prelaunch:start -->',end='<!-- device-prelaunch:end -->';
  const a=original.indexOf(start),b=original.indexOf(end);
  if(a<0||b<a||original.split(script).length!==2)return new Response('Device management unavailable',{status:503,headers:{'Cache-Control':'no-store'}});
  const html=(original.slice(0,a)+panel+original.slice(b+end.length)).replace(script,'<script type="module" src="/assets/orna-devices.js"></script>');
  const out=new Headers(res.headers);
  for(const key of ['content-length','content-encoding','etag','last-modified'])out.delete(key);
  out.set('Cache-Control','no-store');return new Response(html,{status:200,headers:out});
}
