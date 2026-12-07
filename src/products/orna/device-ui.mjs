const root='/console/orna/devices';
const script='<script type="module" src="/assets/orna-coming-soon.js"></script>';
const panel=`<section class="billing-subscription" aria-label="Devices" data-online-devices>
  <p id="device-message" role="status" aria-live="polite">Loading devices…</p>
  <button class="secondary" id="device-retry" type="button" hidden>Retry</button>
  <div id="device-content" hidden>
    <section class="settings-card"><div class="device-summary"><div><span>Online devices</span><strong id="device-count"></strong></div><span class="device-plan" id="device-plan"></span></div>
    <div class="billing-usage device-usage"><progress id="device-progress" aria-label="Online devices" max="1" value="0"></progress><p id="device-capacity"></p></div>
    </section>
    <section class="settings-card" aria-labelledby="device-list-title"><h2 id="device-list-title">My devices</h2><div id="device-list" class="device-list"></div>
    <p class="device-note">Removing a device signs it out without deleting its local reading data.</p></section>
  </div>
</section>
<dialog id="device-dialog" class="billing-dialog" aria-labelledby="device-dialog-title">
  <h2 id="device-dialog-title">Remove device?</h2>
  <p id="device-dialog-name"></p><p>Removing a device signs it out without deleting its local reading data.</p>
  <div class="billing-actions"><button class="secondary" id="device-cancel" type="button">Cancel</button><button class="secondary device-confirm-remove" id="device-confirm" type="button">Remove</button></div>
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
  const html=(original.slice(0,a)+panel+original.slice(b+end.length)).replace(script,'<script type="module" src="/assets/orna-devices.js"></script>').replace('Manage your connected devices.','Manage your online devices.');
  const out=new Headers(res.headers);
  for(const key of ['content-length','content-encoding','etag','last-modified'])out.delete(key);
  out.set('Cache-Control','no-store');return new Response(html,{status:200,headers:out});
}
