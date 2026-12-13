const root='/console/orna/devices';
export async function deviceManagementAsset(request,env){
  const url=new URL(request.url);
  if(request.method!=='GET'||url.origin!==(env.AUTH_ORIGIN||'https://swordlab.dev')||!env.AUTH_DB||!(env.BETTER_AUTH_SECRET?.length>=32)||![root,root+'/',root+'/index.html'].includes(url.pathname))return null;
  const headers=new Headers(request.headers);headers.delete('if-none-match');headers.delete('if-modified-since');
  const res=await env.ASSETS.fetch(new Request(request,{headers}));
  if(res.status!==200||!res.headers.get('content-type')?.includes('text/html'))return res;
  const html=await res.text();
  const out=new Headers(res.headers);
  for(const key of ['content-length','content-encoding','etag','last-modified'])out.delete(key);
  out.set('Cache-Control','no-store');return new Response(html,{status:200,headers:out});
}
