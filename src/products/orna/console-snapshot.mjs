// Only the fixed read-only statements for one view can use this binder.
// Resolve owner bindings from the same indexed session as Better Auth.
// Values (including the token) always remain bound D1 parameters.
function scopedStatements(db,select,token){
  const owner=Symbol('owner');
  const scoped={prepare:sql=>({bind(...values){
    if(!/^SELECT\s/i.test(sql)||!values.includes(owner))throw Error('invalid_console_read');
    let index=0;
    const query=sql.replace(/\?/g,()=>values[index++]===owner?'(SELECT userId FROM session WHERE token=?)':'?');
    if(index!==values.length)throw Error('invalid_console_bindings');
    return db.prepare(query).bind(...values.map(value=>value===owner?token:value));
  }})};
  return select(scoped,owner);
}

// Request-local. Better Auth verifies the cookie before binding its lookup,
// consumes its own unmodified result and handles expiration/renewal as usual.
// The remaining rows stay private until getSession succeeds for that owner.
export function pageSnapshot(db,select,timing){
  let captured;
  const binding={
    exec:sql=>db.exec(sql),
    batch:items=>db.batch(items),
    prepare(sql){
      const stmt=db.prepare(sql);
      // Restrict batching to the joined read of the pinned D1 adapter.
      // A different adapter query falls back to the ordinary two reads.
      if(!/^select .* from \(select \* from "session" where "session"\."token" = \?\) /i.test(sql))return stmt;
      return {bind(...args){
        const lookup=stmt.bind(...args);
        if(args.length!==1||typeof args[0]!=='string')return lookup;
        return {async all(){
          const queries=scopedStatements(db,select,args[0]);
          const start=Date.now();
          const [auth,...rows]=await db.batch([lookup,...queries]);
          timing.snapshot=Date.now()-start;
          const session=auth.results[0];
          if(session)captured={id:session.id,userId:session.userId,rows};
          return auth;
        }};
      }};
    }
  };
  return {db:binding,async rows({user,session}){
    if(captured){
      if(captured.userId!==user.id||captured.id!==session.id)throw Error('console_owner_mismatch');
      return captured.rows;
    }
    const start=Date.now();
    const rows=await db.batch(select(db,user.id));
    timing.snapshot=Date.now()-start;
    return rows;
  }};
}
