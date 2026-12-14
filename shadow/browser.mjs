import { networkInterfaces, tmpdir } from 'node:os';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
export const until=async fn=>{
  for(let i=0;i<250;i++){const value=await fn();if(value)return value; await sleep(30);}
  throw Error('UI_TIMEOUT');
};
export async function browser() {
  if(Object.keys(networkInterfaces()).join()!=='lo')throw Error('ISOLATION_REQUIRED');
  const profile=await mkdtemp(join(tmpdir(),'compass-browser-'));
  const chrome=spawn('/opt/google/chrome/chrome',['--headless','--no-first-run','--disable-gpu',
    '--disable-background-networking','--disable-extensions','--disable-sync','--disable-dev-shm-usage',
    '--disable-breakpad','--remote-debugging-pipe','--user-data-dir='+profile,'about:blank'],
    {stdio:['ignore','ignore','ignore','pipe','pipe'],env:{PATH:'/usr/bin:/bin',HOME:profile,LANG:'C.UTF-8'}});
  const waiting=new Map();
  let id=0,buffer='',sessionId;
  chrome.stdio[4].setEncoding('utf8').on('data',chunk=>{
    buffer+=chunk;
    const replies=buffer.split('\0');buffer=replies.pop();
    for(const reply of replies){
      const message=JSON.parse(reply);
      waiting.get(message.id)?.(message);
    }
  });
  function call(method,params={}) {
    const key=++id;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('BROWSER_TIMEOUT '+method)),5000);
      waiting.set(key,msg=>{
        clearTimeout(timer); waiting.delete(key);
        if(msg.error||msg.result?.exceptionDetails)reject(Error('BROWSER_ERROR '+method));
        else resolve(msg.result);
      });
      chrome.stdio[3].write(JSON.stringify({id:key,method,params,sessionId})+'\0');
    });
  }
  const run=async expression=>(await call('Runtime.evaluate',{expression,returnByValue:true})).result.value;
  async function navigate(url) {
      const {targetId}=await call('Target.createTarget',{url:'about:blank'});
      sessionId=(await call('Target.attachToTarget',{targetId,flatten:true})).sessionId;
      await call('Page.navigate',{url});
  }
  return {navigate,
    async load(url, probe, targetISO) {
      await navigate(url);
      if (probe) {
        await until(()=>run("document.getElementById('connection')?.textContent==='Connected'"));
        await run(`window.seen={};new MutationObserver(records=>{
          const touched=new Set(records.map(r=>r.target));
          requestAnimationFrame(()=>{
            const t=Date.now();
            for(const tr of touched)if(tr.dataset?.close && tr.dataset.state==='RECEIVED')
              window.seen[tr.dataset.symbol+'|'+tr.dataset.close]??={api:Number(tr.dataset.delivered),ui:t};
          });
        }).observe(document.querySelector('tbody'),{subtree:true,attributes:true,attributeFilter:['data-close']});true`);
        return;
      }
      await until(()=>run("document.getElementById('coverage')?.textContent==='42 / 42'"));
      // Test instrumentation only. Timestamp the first animation frame which
      // sees each updated table row, without changing dashboard code.
      await run(`window.seen={};new MutationObserver(records=>{
        const touched=new Set(records.map(r=>r.target));
        requestAnimationFrame(()=>{
          const t=Date.now();
          for(const tr of touched)if(tr.dataset?.close==='${targetISO}' && tr.dataset.state!=='UNKNOWN')
            window.seen[tr.dataset.symbol]??={api:Number(tr.dataset.delivered),ui:t};
        });
      }).observe(document.querySelector('tbody'),{subtree:true,attributes:true,attributeFilter:['data-close']});true`);
    },
    run,
    async close() {
      if(chrome.exitCode===null && !chrome.signalCode) {
        const done=once(chrome,'exit');chrome.kill();await done;
      }
      await rm(profile,{recursive:true,force:true,maxRetries:4});
    },
  };
}
