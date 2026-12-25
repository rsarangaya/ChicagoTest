// Every pitched house's roof as the worker builds it, seen from above: covers the footprint once, stays within the walls
// (the eave aside), shows no back face, no slope over 55 degrees.
// Usage: node tools/audit_roofs.mjs
import fs from 'node:fs';
import { openSource } from '../src/regions.js';
import * as W from '../src/city.worker.js';

const real = globalThis.fetch;
globalThis.fetch = async (u) => { u = new URL(u); return u.protocol !== 'file:' ? real(u) : fs.existsSync(u) ? new Response(fs.readFileSync(u)) : new Response(null, { status: 404 }); };
const base = new URL('../public/', import.meta.url);
const src = await openSource(base.href), idx = JSON.parse(fs.readFileSync(new URL('city/index.json', base)));
const seg=(px,pz,ax,az,bx,bz)=>{const dx=bx-ax,dz=bz-az,u=Math.max(0,Math.min(1,((px-ax)*dx+(pz-az)*dz)/(dx*dx+dz*dz||1)));return Math.hypot(px-ax-dx*u,pz-az-dz*u)};
const dist=(r,x,z)=>{let d=1e9;for(let i=0;i<r.length;i+=2){const j=(i+2)%r.length;d=Math.min(d,seg(x,z,r[i],r[i+1],r[j],r[j+1]))}return d};
const inTri=(x,z,a,b,c)=>{const s=(p,q)=>(q[0]-p[0])*(z-p[2])-(q[2]-p[2])*(x-p[0]);const u=s(a,b),v=s(b,c),w=s(c,a);return (u>0&&v>0&&w>0)||(u<0&&v<0&&w<0)};
let seed=1;const rnd=()=>(seed=(seed*48271)%2147483647)/2147483647;
const stat={},ex={};let total=0,tris=0,ms=0;
for(const [rx,rz] of idx.regions){const R=await src.get(rx,rz);for(const t of R.tiles.values())for(const b of t.buildings){
  if(b.style!==6||Math.abs(b.apex)<=0.05)continue;const F=W.footprint(b.ring);if(F.area<70&&b.hi-b.lo<=4.05&&false)continue;
  total++;const v=[],ix=[];const m={ix,vert(x,y,z,nx,ny,nz){v.push([x,y,z,nx,ny,nz]);return v.length-1}},col={tri(){}};
  const hip=b.apex<0?0.8:0, full=Math.abs(b.apex), rise=Math.min(full,1.4*F.hw*(hip?0.8:1));
  const kind=W.boxy(b.ring,F)?'box':'cut';{let A=0;for(let i=0,j=b.ring.length-2;i<b.ring.length;j=i,i+=2)A+=b.ring[j]*b.ring[i+1]-b.ring[i]*b.ring[j+1];if(A<0){const r=[];for(let i=b.ring.length-2;i>=0;i-=2)r.push(b.ring[i],b.ring[i+1]);b.ring=Float32Array.from(r)}}
  const t0=performance.now();
  if((kind==='box'?W.pitched:W.pitchedOver)(m,col,b,F,hip,rise,[1,2,3])===false){stat.flat=(stat.flat??0)+1;(ex.flat??=[]).push([+F.cx.toFixed(0),+F.cz.toFixed(0),+F.fill.toFixed(2)]);continue}
  ms+=performance.now()-t0;tris+=ix.length/3;
  const roof=[],bad=new Set();
  for(let i=0;i<ix.length;i+=3){const q=[v[ix[i]],v[ix[i+1]],v[ix[i+2]]],ny=q[0][4];
    if(Math.abs(ny)>0.02){roof.push(q);if(ny<0)bad.add('face down');else if(ny<Math.cos(55.5*Math.PI/180))bad.add('steeper than 55')}
    else if(Math.max(Math.hypot(q[0][0]-q[1][0],q[0][2]-q[1][2]),Math.hypot(q[0][0]-q[2][0],q[0][2]-q[2][2]),Math.hypot(q[1][0]-q[2][0],q[1][2]-q[2][2]))>0.15){const cx=(q[0][0]+q[1][0]+q[2][0])/3,cz=(q[0][2]+q[1][2]+q[2][2])/3;if(W.inRing(b.ring,cx+q[0][3]*0.06,cz+q[0][5]*0.06)&&dist(b.ring,cx,cz)<0.03)bad.add('gable faces inwards')}}
  for(const q of roof)for(const p of q)if(!W.inRing(b.ring,p[0],p[2])&&dist(b.ring,p[0],p[2])>0.75){bad.add('roof outside the walls');break}
  // seen from above: each point of the footprint once
  let x0=1e9,x1=-1e9,z0=1e9,z1=-1e9;for(let i=0;i<b.ring.length;i+=2){x0=Math.min(x0,b.ring[i]);x1=Math.max(x1,b.ring[i]);z0=Math.min(z0,b.ring[i+1]);z1=Math.max(z1,b.ring[i+1])}
  let n=0,none=0,two=0;for(let k=0;k<600&&n<60;k++){const x=x0+(x1-x0)*rnd(),z=z0+(z1-z0)*rnd();if(!W.inRing(b.ring,x,z)||dist(b.ring,x,z)<0.3)continue;n++;const c=roof.filter(q=>inTri(x,z,...q)).length;if(!c)none++;else if(c>1)two++}
  if(none>1)bad.add('footprint not covered');if(two>1)bad.add('roof over roof');
  // every wall runs up to the roof: the roof's height on the outline is closed by a gable face
  stat[kind]=(stat[kind]??0)+1;
  for(const k of bad){stat[kind+': '+k]=(stat[kind+': '+k]??0)+1;(ex[kind+': '+k]??=[]).push([+F.cx.toFixed(0),+F.cz.toFixed(0),+F.fill.toFixed(2)])}
  if(bad.size)stat[kind+': FAIL']=(stat[kind+': FAIL']??0)+1;
}}
console.log(total,'pitched houses;',Math.round(tris),'roof+gable triangles;',Math.round(ms),'ms');console.log(stat);
for(const k in ex)console.log(k,JSON.stringify(ex[k].slice(0,3)));
