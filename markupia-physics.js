/* Markupia shared physics — generic OBB contacts and bounded rigid-body impulses.
   Browser global: MarkupiaPhysics; Node: require('./markupia-physics.js').
   Units: studs, seconds, degrees in XYZ Euler order (same as THREE.Euler).
   Box colliders are approximations for non-box mesh geometry. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;root.MarkupiaPhysics=api;})(typeof globalThis==='object'?globalThis:this,function(){
'use strict';
const EPS=1e-8, RAD=Math.PI/180;
const v=(x=0,y=0,z=0)=>({x,y,z});
const add=(a,b)=>v(a.x+b.x,a.y+b.y,a.z+b.z);
const sub=(a,b)=>v(a.x-b.x,a.y-b.y,a.z-b.z);
const mul=(a,s)=>v(a.x*s,a.y*s,a.z*s);
const dot=(a,b)=>a.x*b.x+a.y*b.y+a.z*b.z;
const cross=(a,b)=>v(a.y*b.z-a.z*b.y,a.z*b.x-a.x*b.z,a.x*b.y-a.y*b.x);
const length=a=>Math.hypot(a.x,a.y,a.z);
const norm=a=>{const n=length(a);return n>EPS?mul(a,1/n):v(0,1,0);};
const val=(n,d=0)=>Number.isFinite(Number(n))?Number(n):d;
const read=(a,d=0)=>v(val(a?.x,d),val(a?.y,d),val(a?.z,d));
const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
function axes(rotation){
  // XYZ Euler, rotation axes in world coordinates, matches THREE.Euler('XYZ').
  const x=val(rotation?.x)*RAD/2,y=val(rotation?.y)*RAD/2,z=val(rotation?.z)*RAD/2;
  const c1=Math.cos(x),c2=Math.cos(y),c3=Math.cos(z),s1=Math.sin(x),s2=Math.sin(y),s3=Math.sin(z);
  const qx=s1*c2*c3+c1*s2*s3,qy=c1*s2*c3-s1*c2*s3,qz=c1*c2*s3+s1*s2*c3,qw=c1*c2*c3-s1*s2*s3;
  return [v(1-2*(qy*qy+qz*qz),2*(qx*qy+qw*qz),2*(qx*qz-qw*qy)),
          v(2*(qx*qy-qw*qz),1-2*(qx*qx+qz*qz),2*(qy*qz+qw*qx)),
          v(2*(qx*qz+qw*qy),2*(qy*qz-qw*qx),1-2*(qx*qx+qy*qy))];
}
function box(body){
  const e=read(body.size,1);e.x=Math.max(.025,Math.abs(e.x)/2);e.y=Math.max(.025,Math.abs(e.y)/2);e.z=Math.max(.025,Math.abs(e.z)/2);
  return {position:read(body.position),axes:axes(body.rotation),half:[e.x,e.y,e.z]};
}
function projected(b,axis){return Math.abs(dot(b.axes[0],axis))*b.half[0]+Math.abs(dot(b.axes[1],axis))*b.half[1]+Math.abs(dot(b.axes[2],axis))*b.half[2];}
function aabb(body){const b=box(body),r=v(projected(b,v(1,0,0)),projected(b,v(0,1,0)),projected(b,v(0,0,1)));
  return {min:sub(b.position,r),max:add(b.position,r)};}
function contact(a,b){
  const A=box(a),B=box(b),d=sub(A.position,B.position);let depth=Infinity,normal=null;
  const candidates=[...A.axes,...B.axes];
  for(let i=0;i<3;i++)for(let j=0;j<3;j++)candidates.push(cross(A.axes[i],B.axes[j]));
  for(let i=0;i<candidates.length;i++){
    const axis=candidates[i],len=length(axis);if(len<1e-6)continue;
    const n=mul(axis,1/len),separation=Math.abs(dot(d,n)),penetration=projected(A,n)+projected(B,n)-separation;
    if(penetration < -1e-5)return null;
    // Favor face normals for stable resting contacts; edge normals are still tested.
    const weighted=penetration+(i>=6?.008:0);
    if(weighted<depth){depth=weighted;normal=dot(d,n)>=0?n:mul(n,-1);}
  }
  if(!normal)return null;
  return {normal,depth:Math.max(0,depth)};
}
function mass(body){if(body.anchored)return Infinity;const s=read(body.size,1);return clamp(Math.abs(s.x*s.y*s.z)*clamp(val(body.density,1),.05,100),.1,1e7);}
function ensure(body){if(!body.velocity)body.velocity=v();if(!body.angularVelocity)body.angularVelocity=v();if(!body.rotation)body.rotation=v();}
function impulse(body,force,offset){if(body.anchored)return;ensure(body);const inv=1/mass(body);for(const k of ['x','y','z'])body.velocity[k]+=force[k]*inv;
  const s=read(body.size,1),I=Math.max(.1,mass(body)*(s.x*s.x+s.y*s.y+s.z*s.z)/12),t=cross(offset,force);
  for(const k of ['x','y','z'])body.angularVelocity[k]=clamp(body.angularVelocity[k]+t[k]/I,-8,8);
}
function solve(a,b,c,options={}){
  const ia=a.anchored?0:1/mass(a),ib=b.anchored?0:1/mass(b),sum=ia+ib;if(sum<=0)return;
  ensure(a);ensure(b);const n=c.normal,depth=c.depth;
  // Baumgarte positional correction: proportionate displacement by inverse mass.
  const correction=Math.max(0,depth-.0005)*.72/sum;
  if(!a.anchored)for(const k of ['x','y','z'])a.position[k]+=n[k]*correction*ia;
  if(!b.anchored)for(const k of ['x','y','z'])b.position[k]-=n[k]*correction*ib;
  // Approximate a stable contact location using the midpoint of projected centers.
  const pa=read(a.position),pb=read(b.position),point=mul(add(pa,pb),.5);
  if(Math.abs(n.y)>.65){point.x=clamp(pa.x,pb.x-Math.abs(val(b.size?.x,1))/2,pb.x+Math.abs(val(b.size?.x,1))/2);point.z=clamp(pa.z,pb.z-Math.abs(val(b.size?.z,1))/2,pb.z+Math.abs(val(b.size?.z,1))/2);}
  const ra=sub(point,pa),rb=sub(point,pb);
  const va=add(read(a.velocity),cross(read(a.angularVelocity),ra)),vb=add(read(b.velocity),cross(read(b.angularVelocity),rb));
  const rel=sub(va,vb),vn=dot(rel,n);if(vn>=0)return;
  const angularFactor=(body,r,axis)=>{if(body.anchored)return 0;const s=read(body.size,1),I=Math.max(.1,mass(body)*(s.x*s.x+s.y*s.y+s.z*s.z)/12);const rxn=cross(r,axis);return dot(rxn,rxn)/I;};
  const denom=sum+angularFactor(a,ra,n)+angularFactor(b,rb,n);
  const restitution=Math.min(clamp(val(a.restitution,.05),0,.95),clamp(val(b.restitution,.05),0,.95));
  const j=-(1+(vn< -3?restitution:0))*vn/Math.max(denom,EPS);
  const jVec=mul(n,j);impulse(a,jVec,ra);impulse(b,mul(jVec,-1),rb);
  const velA=add(read(a.velocity),cross(read(a.angularVelocity),ra)),velB=add(read(b.velocity),cross(read(b.angularVelocity),rb));
  const dv=sub(velA,velB),t=sub(dv,mul(n,dot(dv,n))),tl=length(t);
  if(tl>EPS){const tn=mul(t,1/tl),friction=Math.sqrt(clamp(val(a.friction,.65),0,2)*clamp(val(b.friction,.65),0,2));
    const tDenom=sum+angularFactor(a,ra,tn)+angularFactor(b,rb,tn);const jt=clamp(-dot(dv,tn)/Math.max(tDenom,EPS),-friction*j,friction*j);const f=mul(tn,jt);impulse(a,f,ra);impulse(b,mul(f,-1),rb);}
}
function step(bodies,dt,{gravity=196.2,iterations=5,onContact=null}={}){
  const fixed=Math.min(.05,Math.max(0,Number(dt)||0));if(!fixed)return;
  const dynamics=[];
  for(const p of bodies){if(!p||p.anchored)continue;ensure(p);dynamics.push(p);
    p.velocity.y=clamp(p.velocity.y-gravity*fixed,-180,180);
    for(const k of ['x','y','z']){
      p.position[k]+=clamp(val(p.velocity[k]),-180,180)*fixed;
      p.rotation[k]+=clamp(val(p.angularVelocity[k]),-8,8)*fixed*180/Math.PI;
      if(Math.abs(p.rotation[k])>3600)p.rotation[k]%=360;
      p.angularVelocity[k]*=Math.max(0,1-.7*fixed);
      p.velocity[k]*=Math.max(0,1-.03*fixed);
    }
  }
  const pairs=[],bs=bodies.filter(p=>p&&p.canCollide!==false);
  const bounds=bs.map(aabb);
  for(let i=0;i<bs.length;i++)for(let j=i+1;j<bs.length;j++){
    const a=bs[i],b=bs[j];if(a.anchored&&b.anchored)continue;
    const A=bounds[i],B=bounds[j];if(A.min.x>B.max.x+.1||B.min.x>A.max.x+.1||A.min.y>B.max.y+.1||B.min.y>A.max.y+.1||A.min.z>B.max.z+.1||B.min.z>A.max.z+.1)continue;
    pairs.push([a,b]);
  }
  const active=new Set();
  for(let it=0;it<iterations;it++)for(const [a,b] of pairs){const c=contact(a,b);if(!c)continue;
    if(it===0){const id=[String(a.name||a.id),String(b.name||b.id)].sort().join('|');if(!active.has(id)){active.add(id);onContact?.(a,b,id);}}
    solve(a,b,c);
  }
  for(const p of dynamics){
    for(const k of ['x','y','z']){if(!Number.isFinite(p.position[k]))p.position[k]=0;if(!Number.isFinite(p.velocity[k]))p.velocity[k]=0;if(!Number.isFinite(p.rotation[k]))p.rotation[k]=0;if(!Number.isFinite(p.angularVelocity[k]))p.angularVelocity[k]=0;}
  }
  return active;
}
return Object.freeze({aabb,contact,mass,step,impulse,read});
});
