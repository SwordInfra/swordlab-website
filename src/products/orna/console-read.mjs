import {membershipStatement,ornaProductAccessAllowed} from './membership.mjs';

// One instance per console GET. D1 time excludes the DB work already
// included in authentication. Only aggregate durations leave the Worker.
export function consoleReader(env,phases){
  const db=env.AUTH_DB,start=Date.now();
  let auth=0,d1=0;
  async function measure(key,fn){
    const at=Date.now();
    try{return await fn();}
    finally{
      const duration=Date.now()-at;
      if(key==='auth')auth+=duration;
      else d1+=duration;
    }
  }
  async function read(userId,select,denied){
    const configured=env.ORNA_ADMISSION_MODE!==undefined;
    if(!configured&&!await measure('d1',()=>ornaProductAccessAllowed(env,userId)))return denied();
    // Only SELECT batches scoped to the verified owner. Check the first
    // result before returning any rows to the caller. Never pass this
    // adapter to a mutation, the extension or the Better Auth session reader.
    const forbidden=new Error('activation_required');
    let checked=!configured;
    const snapshot={
      prepare:sql=>db.prepare(sql),
      async batch(queries){
        if(!configured)return measure('d1',()=>db.batch(queries));
        const [gate,...results]=await measure('d1',()=>db.batch([membershipStatement(db,userId),...queries]));
        const access=gate.results[0];
        if(!access)throw Error('membership_unavailable');
        if(access.enforced&&!access.member)throw forbidden;
        checked=true;
        return results;
      }
    };
    try{
      const result=await select(snapshot);
      // Checkout can be unconfigured and return without querying the DB.
      if(!checked)await snapshot.batch([]);
      return result;
    }catch(e){
      if(e===forbidden)return denied();
      throw e;
    }
  }
  return {
    read,
    session:fn=>measure('auth',fn),
    database:fn=>measure('d1',fn),
    finish(response){
      if(response.status!==200)return response;
      const total=Date.now()-start,app=Math.max(0,total-auth-d1);
      const headers=new Headers(response.headers);
      headers.set('Server-Timing',`auth;dur=${auth}, d1;dur=${d1}, app;dur=${app}, total;dur=${total}`);
      if(phases)for(const name of ['init','lookup','cold'])headers.append('Server-Timing',name+';dur='+phases[name]);
      return new Response(response.body,{status:response.status,headers});
    }
  };
}
