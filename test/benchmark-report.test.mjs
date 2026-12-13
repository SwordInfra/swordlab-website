import test from 'node:test';
import assert from 'node:assert/strict';
import {summarize,quantile} from '../scripts/benchmark-report.mjs';

test('nearest-rank percentiles retain zero, exclude missing values and report sample count',()=>{
  assert.equal(quantile([0,10,20,30,40],.5),20);
  assert.equal(quantile([0,10,20,30,40],.95),40);
  assert.equal(quantile([], .5),null);
  assert.deepEqual(summarize([{readyMs:0},{readyMs:20},{error:'timeout'},{readyMs:10}],['readyMs']),{
    attempts:4,successes:3,failures:1,metrics:{readyMs:{count:3,p50:10,p95:20,max:20}}
  });
});
test('an entirely failed case cannot be reported as zero latency',()=>{
  assert.deepEqual(summarize([{error:'timeout'}],['readyMs']),{
    attempts:1,successes:0,failures:1,metrics:{readyMs:{count:0,p50:null,p95:null,max:null}}
  });
});
