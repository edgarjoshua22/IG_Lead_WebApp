// node render.mjs <cdp.mjs url> <outdir> [t,t,...]  no times = all 660 frames
import fs from 'node:fs';import {pathToFileURL} from 'node:url';const[,,lib,out,ts]=process.argv;const{launch}=await import(pathToFileURL(lib).href);fs.mkdirSync(out,{recursive:true});
const b=await launch(1920,1080,1);await b.go('http://127.0.0.1:5182/v/video.html');await b.ev('ready()');
const list=ts?ts.split(',').map(Number):[...Array(660)].map((_,i)=>i/30);
for(const[i,t]of list.entries()){await b.ev(`(async()=>{render(${t});await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))})()`);await b.shot(`${out}/${ts?'t'+t.toFixed(2):String(i).padStart(4,'0')}.png`)}
await b.close();
