// Only bundled into the local Miniflare harness. Requests are sequential.
import worker from '../src/index.mjs';
const bindings=new WeakMap();
let calls,statements,delay,schema;
async function invoke(n,run){
  calls++;statements+=n;
  if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
  return run();
}
function wrap(stmt){
  return {
    stmt,bind:(...args)=>wrap(stmt.bind(...args)),
    ...Object.fromEntries(['first','all','raw','run'].map(k=>[k,(...args)=>invoke(1,()=>stmt[k](...args))]))
  };
}
function measuredDatabase(db){
  return {
    prepare(sql){
      if(/pragma_table_info|sqlite_master|index_list/i.test(sql))schema++;
      return wrap(db.prepare(sql));
    },
    batch:items=>invoke(items.length,()=>db.batch(items.map(x=>x.stmt))),
    exec:sql=>invoke(1,()=>db.exec(sql))
  };
}
export default {
  async fetch(request,env,ctx){
    calls=statements=schema=0;
    delay=Number(request.headers.get('x-fixture-delay'));
    if(!bindings.has(env.AUTH_DB))bindings.set(env.AUTH_DB,measuredDatabase(env.AUTH_DB));
    const binding=bindings.get(env.AUTH_DB);
    const response=await worker.fetch(request,{...env,AUTH_DB:binding},ctx);
    const body=await response.json();
    return Response.json({cache:response.headers.get('cache-control'),timing:response.headers.get('server-timing'),calls,statements,schema,status:response.status,body});
  }
};
