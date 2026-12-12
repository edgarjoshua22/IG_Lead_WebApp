// Soundtrack: 120 BPM, F major / C, every event on the 1/16 grid from frame 0. node audio.mjs out.wav
import fs from 'node:fs';
const SR=48000,T=22,N=SR*T,B=.5,L=new Float32Array(N),Rr=new Float32Array(N),sL=new Float32Array(N),sR=new Float32Array(N),duck=new Float32Array(N).fill(1);
let seed=7;const rnd=()=>(seed=(seed*16807)%2147483647)/1073741823.5-1;const hz=m=>440*2**((m-69)/12),TAU=Math.PI*2;
const add=(t,d,f,{g=1,p=0,rev=0,dk=false}={})=>{const s=Math.round(t*SR),n=Math.min(N-s,Math.round(d*SR));for(let i=0;i<n;i++){let v=f(i/SR,i)*g*Math.min(1,(n-i)/240);if(dk)v*=duck[s+i];const l=v*Math.sqrt((1-p)/2)*1.414,r=v*Math.sqrt((1+p)/2)*1.414;L[s+i]+=l;Rr[s+i]+=r;sL[s+i]+=l*rev;sR[s+i]+=r*rev}};
const kick=(t,g=.8)=>{const s=Math.round(t*SR);for(let i=0;i<SR*.28&&s+i<N;i++)duck[s+i]=Math.min(duck[s+i],.35+.65*(i/(SR*.28)));return()=>add(t,.32,x=>Math.sin(TAU*(48*x+ (110/28)*(1-Math.exp(-28*x))))*Math.exp(-9*x),{g})};
const noise=(t,d,dec,hp,o)=>{let a=0;add(t,d,x=>{const n=rnd();a+=(n-a)*hp;return(n-a)*Math.exp(-dec*x)},o)};
const clap=t=>noise(t,.2,24,.25,{g:.2,rev:.35});const hat=(t,g=.06,d=70)=>noise(t,.09,d,.75,{g,p:.2});
const pluck=(t,m,g=.16,p=0,d=.5,rev=.35)=>{const f=hz(m);add(t,d,x=>(Math.sin(TAU*f*x)+.35*Math.sin(TAU*2*f*x)*Math.exp(-10*x)+.12*Math.sin(TAU*4*f*x)*Math.exp(-22*x))*Math.exp(-7*x)*Math.min(1,x*400),{g,p,rev,dk:true})};
const stab=(t,ms,g=.06,d=.34)=>ms.forEach((m,i)=>{const f=hz(m);let lp=0;add(t,d,x=>{let v=0;for(let h=1;h<9;h++)v+=Math.sin(TAU*f*h*x*(1+(i-1.5)*.0008))/h;lp+=(v-lp)*(.05+.22*Math.exp(-12*x));return lp*Math.exp(-5*x)*Math.min(1,x*250)},{g,p:(i-1.5)*.35,rev:.3,dk:true})});
const pad=(t,d,ms,g=.03)=>ms.forEach((m,i)=>{const f=hz(m);add(t,d,x=>(Math.sin(TAU*f*x)+.4*Math.sin(TAU*f*1.004*x)+.2*Math.sin(TAU*2*f*x))*Math.min(1,x*3)*Math.min(1,(d-x)*4),{g,p:(i-1.5)*.4,rev:.4,dk:true})});
const bass=(t,m,d=.22,g=.3)=>{const f=hz(m);add(t,d,x=>(Math.sin(TAU*f*x)+.3*Math.sin(TAU*2*f*x)+.1*Math.sin(TAU*3*f*x))*Math.min(1,x*200)*Math.exp(-3*x),{g,dk:true})};
const CH={F:[41,[57,60,64,65]],G:[43,[59,62,65,67]],A:[45,[57,60,64,67]],C:[36,[55,60,64,67]]};
// duck envelope first (kicks), so everything else sees it
const kicks=[];for(let t=3;t<17.9;t+=B)kicks.push(kick(t));kicks.push(kick(18.5,.9));for(let t=19.5;t<21;t+=B)kicks.push(kick(t,.6));kicks.push(kick(21,.7));kicks.forEach(f=>f());
// 0-3: a pluck per notification (the cards' own times), clock hats, riser into the drop
[60,64,67,69,72,67,74,76,79,81].forEach((m,i)=>pluck(i*.25,m,.15,i%2?.35:-.35));pad(0,2.95,[53,57,60,64],.035);for(let t=0;t<2.6;t+=B)hat(t+.25,.04);
{let a=0;add(2,1,x=>{const n=rnd();a+=(n-a)*(.03+.3*x);return a*x*x},{g:.22,rev:.3})}
// 3-18: the groove, one chord a bar
const prog=['F','G','A','C','F','G','A','C'];
for(let b=0;b<8;b++){const t0=3+b*2,[r,c]=CH[prog[b]];if(t0>=18)break;const end=Math.min(18,t0+2);
 const on=(dt,f)=>{if(t0+dt<end-.01)f(t0+dt)};
 [0,.75,1.5].forEach(x=>on(x,t=>stab(t,c)));[0,.375,.75,1.25,1.5,1.75].forEach((x,i)=>on(x,t=>bass(t,r+(i===4?12:0))));
 [.5,1.5].forEach(x=>on(x,clap));for(let x=.25;x<2;x+=.5)on(x,t=>hat(t,.075,45));for(let x=0;x<2;x+=.125)if(b>1)on(x,t=>hat(t,.022));
 pad(t0,end-t0,c,.016)}
// melody: rests under the first Today bar, returns for the phone and the numbers
[[3,72],[3.5,76],[3.75,79],[4.25,76],[4.5,77],[5,74],[5.5,79],[8.5,76],[9,79],[9.5,76],[10,72],[10.5,74],[11,72],[11.5,76],[11.75,79],[13,74],[13.25,79],[13.75,83],[14.25,79],[15,76],[15.5,79],[16,84],[16.5,79],[17,76],[17.25,79],[17.5,84]].forEach(([t,m],i)=>pluck(t,m,.12,i%2?.25:-.25,.6));
// effects: same scale, same reverb, low
const sw=(t,g=.07)=>{let a=0;add(t-.05,.5,x=>{const n=rnd();a+=(n-a)*(.04+.25*Math.sin(Math.PI*x/.5));return a*Math.sin(Math.PI*x/.5)},{g,rev:.4})};[3,6,11,15].forEach(t=>sw(t));sw(18,.1);
const tick=(t,m)=>{add(t,.05,x=>Math.sin(TAU*hz(m)*x)*Math.exp(-90*x),{g:.13,rev:.2})};tick(8,84);tick(12.5,84);pluck(12.75,88,.07,.2,.4);
for(let i=0;i<8;i++)pluck(15.5+i*.125,[72,74,76,79,81,84,86,88][i],.035,-.3+i*.08,.25);
// 18: drums drop out; 18.5 "It's Anna."; soft return, final chord at 21
stab(18.5,[41+12,57,60,64],.11,.9);pluck(18.5,77,.15,0,.9);bass(18.5,41,.8,.32);
pad(18.5,1,CH.F[1],.03);pad(19.5,1.5,CH.G[1],.03);[[19.5,74],[19.75,79],[20,83],[20.5,79]].forEach(([t,m])=>pluck(t,m,.12));[19.5,20,20.5].forEach(t=>bass(t,43));[19.75,20.25,20.75].forEach(t=>hat(t,.05));
stab(21,[48,60,64,67],.1,.98);pluck(21,84,.13,0,1);pluck(21,72,.1,0,1);bass(21,36,.95,.32);
// shared room
const verb=(x,ds)=>{const o=new Float32Array(N);for(const d of ds){const b=new Float32Array(d);let k=0,lp=0;for(let i=0;i<N;i++){const y=b[k];lp+=(y-lp)*.45;b[k]=x[i]+lp*.74;k=(k+1)%d;o[i]+=y*.25}}for(const d of[241,613]){const b=new Float32Array(d);let k=0;for(let i=0;i<N;i++){const y=b[k],v=o[i]+y*.5;b[k]=v;o[i]=y-v*.5;k=(k+1)%d}}return o};
const a=verb(sL,[1687,1601,2053,2251]),c=verb(sR,[1699,1613,2069,2267]);
let pk=0;for(let i=0;i<N;i++){const f=Math.min(1,(N-i)/(SR*.35));L[i]=Math.tanh((L[i]+a[i]*.5)*1.1)*f;Rr[i]=Math.tanh((Rr[i]+c[i]*.5)*1.1)*f;pk=Math.max(pk,Math.abs(L[i]),Math.abs(Rr[i]))}
const g=.84/pk,buf=Buffer.alloc(44+N*4);buf.write('RIFF',0);buf.writeUInt32LE(36+N*4,4);buf.write('WAVEfmt ',8);buf.writeUInt32LE(16,16);buf.writeUInt16LE(1,20);buf.writeUInt16LE(2,22);buf.writeUInt32LE(SR,24);buf.writeUInt32LE(SR*4,28);buf.writeUInt16LE(4,32);buf.writeUInt16LE(16,34);buf.write('data',36);buf.writeUInt32LE(N*4,40);
for(let i=0;i<N;i++){buf.writeInt16LE(Math.round(L[i]*g*32767),44+i*4);buf.writeInt16LE(Math.round(Rr[i]*g*32767),46+i*4)}fs.writeFileSync(process.argv[2],buf);console.log('peak in',pk.toFixed(2));
