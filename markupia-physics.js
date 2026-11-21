/* Markupia shared box physics (browser + Node). Generic, no game-specific logic.
   Rotated boxes use the same OBB for rendering contacts and physics.
   This is a small approximate impulse solver, not a replacement for Rapier.
   Units: studs, seconds; Euler XYZ in degrees; angular velocity in rad/s. */
(function(root,factory){const api=factory();if(typeof module==='object'&&module.exports)module.exports=api;root.MarkupiaPhysics=api;})(typeof globalThis==='object'?globalThis:this,function(){
'use strict';
const EPS=1e-8,RAD=Math.PI/180;
const v=(x=0,y=0,z=0)=>({x,y,z});
const add=(a,b)=>v(a.x+b.x,a.y+b.y,a.z+b.z);
const sub=(a,b)=>v(a.x-b.x,a.y-b.y,a.z-b.z);
const mul=(a,s)=>v(a.x*s,a.y*s,a.z*s);
const dot=(a,b)=>a.x*b.x+a.y*b.y+a.z*b.z;
const cross=(a,b)=>v(a.y*b.z-a.z*b.y,a.z*b.x-a.x*b.z,a.x*b.y-a.y*b.x);
const length=a=>Math.hypot(a.x,a.y,a.z);
const val=(n,d=0)=>Number.isFinite(Number(n))?Number(n):d;
const read=(a,d=0)=>v(val(a?.x,d),val(a?.y,d),val(a?.z,d));
const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
function axes(rotation){
  // Quaternion for XYZ intrinsic Euler order, as used by THREE.Euler.
  const x=val(rotation?.x)*RAD/2,y=val(rotation?.y)*RAD/2,z=val(rotation?.z)*RAD/2;
  const c1=Math.cos(x),c2=Math.cos(y),c3=Math.cos(z),s1=Math.sin(x),s2=Math.sin(y),s3=Math.sin(z);
  const qx=s1*c2*c3+c1*s2*s3,qy=c1*s2*c3-s1*c2*s3,qz=c1*c2*s3+s1*s2*c3,qw=c1*c2*c3-s1*s2*s3;
  return [v(1-2*(qy*qy+qz*qz),2*(qx*qy+qw*qz),2*(qx*qz-qw*qy)),
          v(2*(qx*qy-qw*qz),1-2*(qx*qx+qz*qz),2*(qy*qz+qw*qx)),
          v(2*(qx*qz+qw*qy),2*(qy*qz-qw*qx),1-2*(qx*qx+qy*qy))];
}
function box(body){
  const s=read(body.size,1);
  return {position:read(body.position),axes:axes(body.rotation),half:[Math.max(.025,Math.abs(s.x)/2),Math.max(.025,Math.abs(s.y)/2),Math.max(.025,Math.abs(s.z)/2)]};
}
function projected(b,axis){return Math.abs(dot(b.axes[0],axis))*b.half[0]+Math.abs(dot(b.axes[1],axis))*b.half[1]+Math.abs(dot(b.axes[2],axis))*b.half[2];}
function aabb(body){const b=box(body),r=v(projected(b,v(1,0,0)),projected(b,v(0,1,0)),projected(b,v(0,0,1)));
  return {min:sub(b.position,r),max:add(b.position,r)};}
function support(b,direction){
  // Average coincident extreme vertices: face-to-face contact has NO arbitrary lever arm.
  let p=read(b.position);
  for(let i=0;i<3;i++){
    const d=dot(b.axes[i],direction);
    if(Math.abs(d)*b.half[i]>.015)p=add(p,mul(b.axes[i],(d>0?1:-1)*b.half[i]));
  }
  return p;
}
function contact(a,b){
  const A=box(a),B=box(b),delta=sub(A.position,B.position);
  let best=Infinity,penetrationBest=Infinity,normal=null;
  const tests=[...A.axes,...B.axes];
  for(let i=0;i<3;i++)for(let j=0;j<3;j++)tests.push(cross(A.axes[i],B.axes[j]));
  for(let i=0;i<tests.length;i++){
    const axis=tests[i],mag=length(axis);
    if(mag<1e-6)continue;
    const n=mul(axis,1/mag);
    const depth=projected(A,n)+projected(B,n)-Math.abs(dot(delta,n));
    if(depth< -1e-5)return null;
    // Use edge axes for separation, but prefer face axes for stable rest contacts.
    const score=depth+(i>=6?.01:0);
    if(score<best){best=score;penetrationBest=depth;normal=dot(delta,n)>=0?n:mul(n,-1);}
  }
  if(!normal)return null;
  let point;
  if(a.anchored && !b.anchored)point=support(B,normal);
  else if(b.anchored && !a.anchored)point=support(A,mul(normal,-1));
  else point=mul(add(support(A,mul(normal,-1)),support(B,normal)),.5);
  // normal always points from B toward A. 'point' is on the contacting surface,
  // never the midpoint of object centers (a major source of artificial torque).
  return {normal,depth:Math.max(0,penetrationBest),point};
}
function mass(body){if(body.anchored)return Infinity;const s=read(body.size,1);return clamp(Math.abs(s.x*s.y*s.z)*clamp(val(body.density,1),.05,100),.1,1e7);}
function ensure(body){if(!body.velocity)body.velocity=v();if(!body.angularVelocity)body.angularVelocity=v();if(!body.rotation)body.rotation=v();if(!body.position)body.position=v();}
function wake(body){if(!body||body.anchored)return;ensure(body);body._sleeping=false;body._sleepTime=0;}
function inertia(body){const s=read(body.size,1),m=mass(body);
  // Diagonal approximation in world space: stable for boxes rotated in XYZ.
  return v(Math.max(.01,m*(s.y*s.y+s.z*s.z)/12),
           Math.max(.01,m*(s.x*s.x+s.z*s.z)/12),
           Math.max(.01,m*(s.x*s.x+s.y*s.y)/12));
}
function inverseAngular(body,lever,axis){
  if(body.anchored||body._sleeping)return 0;
  const r=cross(lever,axis),I=inertia(body);
  return r.x*r.x/I.x+r.y*r.y/I.y+r.z*r.z/I.z;
}
function impulse(body,force,offset){
  if(body.anchored)return;
  wake(body);
  const inv=1/mass(body);
  for(const k of ['x','y','z'])body.velocity[k]=clamp(val(body.velocity[k])+val(force[k])*inv,-180,180);
  const I=inertia(body),t=cross(read(offset),read(force));
  for(const k of ['x','y','z'])body.angularVelocity[k]=clamp(val(body.angularVelocity[k])+t[k]/I[k],-2.5,2.5);
}
function applyContactImpulse(body,force,r){
  // A contact must never awaken a sleeping body because of tiny float roundoff.
  if(body.anchored||body._sleeping)return;
  const im=1/mass(body),I=inertia(body),t=cross(r,force);
  for(const k of ['x','y','z']){
    body.velocity[k]+=force[k]*im;
    body.angularVelocity[k]=clamp(body.angularVelocity[k]+t[k]/I[k],-3.5,3.5);
  }
}
function speed(body){return length(read(body.velocity))+length(read(body.angularVelocity))*2;}
function solve(a,b,c){
  ensure(a);ensure(b);
  const n=c.normal;
  // Resting bodies act like statics until a significant collision wakes them.
  if(a._sleeping && (!b.anchored&&!b._sleeping&&speed(b)>.5 || c.depth>.075))wake(a);
  if(b._sleeping && (!a.anchored&&!a._sleeping&&speed(a)>.5 || c.depth>.075))wake(b);
  const ia=a.anchored||a._sleeping?0:1/mass(a),ib=b.anchored||b._sleeping?0:1/mass(b),sum=ia+ib;
  if(sum<=0)return;
  // Slop prevents the engine from injecting large corrections every step.
  const correction=Math.min(.5,Math.max(0,c.depth-.001)*.65)/sum;
  if(ia)for(const k of ['x','y','z'])a.position[k]+=n[k]*correction*ia;
  if(ib)for(const k of ['x','y','z'])b.position[k]-=n[k]*correction*ib;
  const point=c.point,ra=sub(point,a.position),rb=sub(point,b.position);
  const va=add(read(a.velocity),cross(read(a.angularVelocity),ra));
  const vb=add(read(b.velocity),cross(read(b.angularVelocity),rb));
  const relative=sub(va,vb),vn=dot(relative,n);
  if(vn>=-.001)return;
  const restitution=Math.min(clamp(val(a.restitution,.05),0,.95),clamp(val(b.restitution,.05),0,.95));
  const denom=sum+inverseAngular(a,ra,n)+inverseAngular(b,rb,n);
  const j=-(1+(vn< -2?restitution:0))*vn/Math.max(denom,EPS);
  const normalImpulse=mul(n,j);
  applyContactImpulse(a,normalImpulse,ra);applyContactImpulse(b,mul(normalImpulse,-1),rb);
  // Against an anchored floor, apply tangential friction through the centre
  // of mass. This is deliberately a stable sliding approximation: using the
  // single face-centre support point as a real friction lever arm creates
  // artificial rocking/rolling in a one-contact OBB solver (no manifolds).
  const floorContact=Math.abs(n.y)>.85&&(a.anchored||b.anchored);
  const dv=floorContact?sub(read(a.velocity),read(b.velocity)):
    sub(add(read(a.velocity),cross(read(a.angularVelocity),ra)),
        add(read(b.velocity),cross(read(b.angularVelocity),rb)));
  const tangent=sub(dv,mul(n,dot(dv,n))),tl=length(tangent);
  if(tl>1e-6){
    const t=mul(tangent,1/tl);
    const fr=Math.sqrt(clamp(val(a.friction,.65),0,2)*clamp(val(b.friction,.65),0,2));
    const denomT=floorContact?sum:sum+inverseAngular(a,ra,t)+inverseAngular(b,rb,t);
    const jt=clamp(-dot(dv,t)/Math.max(denomT,EPS),-fr*j,fr*j);
    const f=mul(t,jt);
    const ar=floorContact?v():ra,br=floorContact?v():rb;
    applyContactImpulse(a,f,ar);applyContactImpulse(b,mul(f,-1),br);
  }
}
function step(bodies,dt,{gravity=196.2,iterations=6,onContact=null}={}){
  const fixed=Math.min(.05,Math.max(0,Number(dt)||0));if(!fixed)return new Set();
  const dynamics=[],supports=new Set();
  for(const p of bodies){if(!p||p.anchored)continue;ensure(p);dynamics.push(p);
    if(p._sleeping){
      // Scripting a velocity on a sleeping part must wake it.
      if(speed(p)>.12)wake(p);else continue;
    }
    p.velocity.y=clamp(val(p.velocity.y)-gravity*fixed,-180,180);
    for(const k of ['x','y','z']){
      p.position[k]+=clamp(val(p.velocity[k]),-180,180)*fixed;
      p.rotation[k]+=clamp(val(p.angularVelocity[k]),-8,8)*fixed*180/Math.PI;
      if(Math.abs(p.rotation[k])>3600)p.rotation[k]%=360;
      p.angularVelocity[k]*=Math.exp(-2.7*fixed);
      p.velocity[k]*=Math.exp(-.15*fixed);
    }
  }
  const active=new Set(),bs=bodies.filter(p=>p&&p.canCollide!==false);
  const bounds=bs.map(aabb),pairs=[];
  for(let i=0;i<bs.length;i++)for(let j=i+1;j<bs.length;j++){
    const a=bs[i],b=bs[j];if(a.anchored&&b.anchored)continue;
    const A=bounds[i],B=bounds[j];
    if(A.min.x>B.max.x+.03||B.min.x>A.max.x+.03||A.min.y>B.max.y+.03||B.min.y>A.max.y+.03||A.min.z>B.max.z+.03||B.min.z>A.max.z+.03)continue;
    pairs.push([a,b]);
  }
  for(let it=0;it<iterations;it++)for(const [a,b] of pairs){
    const c=contact(a,b);if(!c)continue;
    if(it===0){
      const id=[String(a.name||a.id),String(b.name||b.id)].sort().join('|');
      if(!active.has(id)){active.add(id);onContact?.(a,b,id);}
      if(!a.anchored&&c.normal.y>.6)supports.add(a);
      if(!b.anchored&&c.normal.y<-.6)supports.add(b);
    }
    solve(a,b,c);
  }
  for(const p of dynamics){
    for(const k of ['x','y','z']){
      if(!Number.isFinite(p.position[k]))p.position[k]=0;
      if(!Number.isFinite(p.velocity[k]))p.velocity[k]=0;
      if(!Number.isFinite(p.rotation[k]))p.rotation[k]=0;
      if(!Number.isFinite(p.angularVelocity[k]))p.angularVelocity[k]=0;
    }
    if(p._sleeping)continue;
    const linear=length(read(p.velocity)),angular=length(read(p.angularVelocity));
    if(supports.has(p)&&linear<.75&&angular<.55){
      p._sleepTime=(p._sleepTime||0)+fixed;
      if(p._sleepTime>.5){p.velocity=v();p.angularVelocity=v();p._sleeping=true;}
    }else p._sleepTime=0;
  }
  return active;
}
return Object.freeze({aabb,contact,mass,step,impulse,read,wake});
});
