import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {performance} from 'node:perf_hooks';
const migration=readFileSync(new URL('../migrations/auth/0044_orna_library_record_index.sql',import.meta.url),'utf8');
const count="SELECT COUNT(*) AS n FROM orna_library WHERE user_id=? AND json_extract(payload,'$.kind')='record'";
const source=count+" AND json_extract(payload,'$.source')=?";
const samples=100;
function measure(db,query,args,expected){
 const statement=db.prepare(query);
 for(let i=0;i<5;i++)statement.get(...args);
 const durations=[];
 for(let i=0;i<samples;i++){
  const start=performance.now(),result=statement.get(...args);
  durations.push(performance.now()-start);
  if(result.n!==expected)throw Error('incorrect count');
 }
 durations.sort((a,b)=>a-b);
 return {p50Ms:durations[49],p95Ms:durations[94],plan:db.prepare('EXPLAIN QUERY PLAN '+query).all(...args).map(row=>row.detail)};
}
for(const n of [0,1000,10000,50000]){
 const db=new DatabaseSync(':memory:');
 try{
  db.exec('CREATE TABLE orna_library (user_id TEXT NOT NULL,record_key TEXT NOT NULL,payload TEXT CHECK(payload IS NULL OR json_valid(payload)),PRIMARY KEY(user_id,record_key)) WITHOUT ROWID');
  const add=db.prepare('INSERT INTO orna_library VALUES (?,?,?)');
  db.exec('BEGIN');
  for(let i=0;i<n;i++){
   add.run('owner','live-'+i,JSON.stringify({kind:'record',source:i%2?'web':'online_pdf',title:'Document '+i,url:'https://example.invalid/'+i,extra:'x'.repeat(512)}));
   add.run('owner','deleted-'+i,null);
   add.run('other','other-'+i,JSON.stringify({kind:'record',source:'web'}));
  }
  add.run('owner','category',JSON.stringify({kind:'category'}));
  db.exec('COMMIT');
  const before={total:measure(db,count,['owner'],n),source:measure(db,source,['owner','web'],Math.floor(n/2))};
  db.exec(migration);
  const after={total:measure(db,count,['owner'],n),source:measure(db,source,['owner','web'],Math.floor(n/2))};
  console.log(JSON.stringify({liveRecords:n,tombstones:n,otherAccountRecords:n,samples,before,after}));
 }finally{db.close();}
}
