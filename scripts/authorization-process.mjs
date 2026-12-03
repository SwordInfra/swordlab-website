// Keep Node's event loop alive while the actual downloaded authorization
// command runs. Playwright's auto-attach pauses new targets until CDP
// initialization completes, so spawnSync can deadlock the browser UI.
import {spawn} from 'node:child_process';

export function runAuthorizationProcess(file,args,{cwd,timeout=90000,input}={}){
 return new Promise((resolve,reject)=>{
  const child=spawn(file,args,{cwd,stdio:['pipe','pipe','pipe']});
  let stdout='',stderr='',timedOut=false;
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data',chunk=>{stdout+=chunk;});
  child.stderr.on('data',chunk=>{stderr+=chunk;});
  const timer=setTimeout(()=>{timedOut=true;child.kill();},timeout);
  child.on('error',error=>{clearTimeout(timer);reject(error);});
  child.stdin.on('error',error=>{if(error.code!=='EPIPE'){clearTimeout(timer);child.kill();reject(error);}});
  child.on('close',(status,signal)=>{
   clearTimeout(timer);
   resolve({status,signal,stdout,stderr,error:timedOut?new Error('Authorization process timed out'):undefined});
  });
  child.stdin.end(input);
 });
}
