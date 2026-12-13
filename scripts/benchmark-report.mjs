import {execFileSync} from 'node:child_process';
import {arch,cpus,platform,release,totalmem} from 'node:os';
import {mkdir,writeFile} from 'node:fs/promises';
import {dirname} from 'node:path';

export function quantile(values,p){
  const sorted=values.filter(Number.isFinite).sort((a,b)=>a-b);
  return sorted.length?sorted[Math.max(0,Math.ceil(sorted.length*p)-1)]:null;
}
export function summarize(samples,fields){
  const successful=samples.filter(s=>!s.error);
  return {attempts:samples.length,successes:successful.length,failures:samples.length-successful.length,
    metrics:Object.fromEntries(fields.map(field=>{
      const v=successful.map(s=>s[field]).filter(Number.isFinite);
      return [field,{count:v.length,p50:quantile(v,.5),p95:quantile(v,.95),max:quantile(v,1)}];
    }))};
}
export function integers(value,{min=0,max=100000}={}){
  const values=String(value).split(',').map(v=>/^\d+$/.test(v)?Number(v):NaN);
  if(values.some(v=>!Number.isSafeInteger(v)||v<min||v>max))throw Error('Invalid integer list: '+value);
  return [...new Set(values)];
}
export function metadata(browser,extra={}){
  return {timestamp:new Date().toISOString(),commit:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),
    node:process.version,os:platform(),release:release(),arch:arch(),cpu:cpus()[0]?.model,logicalCpus:cpus().length,memoryBytes:totalmem(),browser,...extra};
}
export async function saveReport(output,report){
  await mkdir(dirname(output),{recursive:true});
  await writeFile(output,JSON.stringify(report,null,2)+'\n');
}
export async function installPaintObserver(target){
  await target.addInitScript(()=>{
    window.__benchLcp=null;
    try{new PerformanceObserver(list=>{for(const entry of list.getEntries())window.__benchLcp=entry.startTime;}).observe({type:'largest-contentful-paint',buffered:true});}catch{}
  });
}
export async function pageMetrics(page){
  return page.evaluate(()=>{
    const n=performance.getEntriesByType('navigation')[0];
    const resources=performance.getEntriesByType('resource');
    const ms=v=>Number.isFinite(v)?Math.round(v):null;
    return {ttfbMs:ms(n?.responseStart),fcpMs:ms(performance.getEntriesByName('first-contentful-paint')[0]?.startTime),
      lcpMs:ms(window.__benchLcp),domMs:n?.domContentLoadedEventEnd?ms(n.domContentLoadedEventEnd):null,
      loadMs:n?.loadEventEnd?ms(n.loadEventEnd):null,resourceCount:resources.length,
      transferBytes:(n?.transferSize||0)+resources.reduce((s,r)=>s+r.transferSize,0),
      heapBytes:performance.memory?.usedJSHeapSize??null,
      waterfall:resources.map(r=>({path:new URL(r.name).pathname,initiator:r.initiatorType,startMs:ms(r.startTime),durationMs:ms(r.duration),transferBytes:r.transferSize,
        serverTiming:r.serverTiming?.map(t=>({name:t.name,duration:t.duration}))||[]}))};
  });
}
export async function ready(page,selector,timeout){
  const result=await page.waitForFunction(selector=>{
    const e=document.querySelector(selector);
    if(!e||!e.getClientRects().length||e.closest('[hidden],[inert]')||e.disabled||getComputedStyle(e).visibility==='hidden')return false;
    return performance.now();
  },selector,{timeout});
  const time=await result.jsonValue();await result.dispose();
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  return Math.round(time);
}
