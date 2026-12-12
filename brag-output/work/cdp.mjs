import {spawn} from 'node:child_process'; import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
export async function launch(w,h,scale=1,port=9333){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cdp-'));
 const p=spawn('C:/Program Files/Google/Chrome/Application/chrome.exe',['--headless=new',`--remote-debugging-port=${port}`,`--user-data-dir=${dir}`,'--no-first-run','--hide-scrollbars','--force-color-profile=srgb','--allow-file-access-from-files',`--window-size=${w},${h}`,'about:blank'],{stdio:'ignore'});
 let t; for(let i=0;i<60;i++){try{t=(await(await fetch(`http://127.0.0.1:${port}/json`)).json()).find(x=>x.type==='page');if(t)break}catch{} await new Promise(r=>setTimeout(r,200))}
 const ws=new WebSocket(t.webSocketDebuggerUrl); await new Promise(r=>ws.onopen=r);
 let id=0;const m=new Map(); ws.onmessage=e=>{const d=JSON.parse(e.data);if(d.id){const q=m.get(d.id);m.delete(d.id);d.error?q[1](new Error(JSON.stringify(d.error))):q[0](d.result)}else if(d.method==='Runtime.exceptionThrown')console.log('EXC',d.params.exceptionDetails.exception?.description||d.params.exceptionDetails.text)};
 const send=(method,params={})=>new Promise((a,b)=>{m.set(++id,[a,b]);ws.send(JSON.stringify({id,method,params}))});
 await send('Page.enable');await send('Runtime.enable');
 const size=(w,h,scale,mobile=false)=>send('Emulation.setDeviceMetricsOverride',{width:w,height:h,deviceScaleFactor:scale,mobile});
 await size(w,h,scale);
 const ev=async x=>{const r=await send('Runtime.evaluate',{expression:x,awaitPromise:true,returnByValue:true});if(r.exceptionDetails)throw new Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value};
 return{send,ev,size,sleep:ms=>new Promise(r=>setTimeout(r,ms)),go:async u=>{await send('Page.navigate',{url:u});await new Promise(r=>setTimeout(r,1800))},
  shot:async(f,o={format:'png'})=>{const r=await send('Page.captureScreenshot',o);const b=Buffer.from(r.data,'base64');if(f)fs.writeFileSync(f,b);return b},
  close:async()=>{try{await send('Browser.close')}catch{} p.kill()}};
}
