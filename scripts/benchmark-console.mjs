import {consoleFixture} from '../test/console-fixture.mjs';
import assert from 'node:assert/strict';
const samples=Number(process.env.BENCH_SAMPLES||10);
assert.ok(Number.isSafeInteger(samples)&&samples>0&&samples<=30);
for(const delay of [0,20]){
  const fixture=await consoleFixture();
  try{
    for(const route of ['/api/auth/get-session','settings','billing/v1/cloud-usage','billing/v1/trial','devices','translation/config','storage-auth/v1/connections','data/v1/clear']){
      const path=route.startsWith('/')?route:'/api/products/orna/'+route;
      const rows=[];let prime;
      for(let i=0;i<=samples;i++){
        const {status,calls,statements,schema,ms,body}=await fixture.measure(path,delay);
        assert.equal(status,200,route+" "+(body?.error??""));
        const row={calls,statements,schema,ms:+ms.toFixed(2)};
        if(i)rows.push(row);else prime=row;
      }
      const times=rows.map(x=>x.ms).sort((a,b)=>a-b);
      const percentile=p=>times[Math.ceil(samples*p)-1];
      console.log(JSON.stringify({route,delay,samples,prime,calls:rows[0].calls,schema:rows[0].schema,statements:rows[0].statements,p50:percentile(.5),p95:percentile(.95),rows}));
    }
  }finally{await fixture.dispose();}
}
