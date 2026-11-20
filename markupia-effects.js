// Shared visual components for Markupia Studio and published games.
// These objects are generic; no game-, map-, or creator-specific behavior.
const EFFECT_CLASSES=new Set(['PointLight','SpotLight','SurfaceLight','ParticleEmitter','Highlight']);
const number=(v,f=0,min=-Infinity,max=Infinity)=>{const n=Number(v);return Number.isFinite(n)?Math.max(min,Math.min(max,n)):f;};
const color=(v,def='#ffffff')=>typeof v==='string'&&/^#[0-9a-f]{6}$/i.test(v)?v:def;
export const isMarkupiaEffect=cls=>EFFECT_CLASSES.has(cls);
export function createMarkupiaEffect(THREE,cls,props={}){
  let obj;
  if(cls==='PointLight')obj=new THREE.PointLight('#ffffff',1,16,2);
  else if(cls==='SpotLight'||cls==='SurfaceLight'){
    obj=new THREE.SpotLight('#ffffff',1,16,Math.PI/3,.25,2);
    // A surface faces downward in local space; the target follows the Part.
    obj.target.position.set(0,-10,0);
    obj.add(obj.target);
  }else if(cls==='Highlight'){
    const edges=new THREE.EdgesGeometry(new THREE.BoxGeometry(1,1,1));
    obj=new THREE.LineSegments(edges,new THREE.LineBasicMaterial({color:'#ffffff',depthTest:false,transparent:true}));
    obj.renderOrder=140;
  }else if(cls==='ParticleEmitter'){
    const positions=new Float32Array(64*3);
    const geometry=new THREE.BufferGeometry();
    geometry.setAttribute('position',new THREE.BufferAttribute(positions,3));
    geometry.setDrawRange(0,0);
    obj=new THREE.Points(geometry,new THREE.PointsMaterial({color:'#ffffff',size:.35,sizeAttenuation:true,transparent:true,opacity:.8,depthWrite:false}));
    obj.userData.markupiaParticles={slots:Array.from({length:64},()=>({age:0,life:0,x:0,y:0,z:0,vx:0,vy:0,vz:0})),carry:0};
  }else return null;
  obj.name='Markupia:'+cls;
  obj.userData.markupiaEffectClass=cls;
  applyMarkupiaEffect(THREE,obj,cls,props);
  return obj;
}
export function applyMarkupiaEffect(THREE,obj,cls,props={}){
  if(!obj)return;
  const enabled=props.Enabled!==false;
  obj.visible=enabled;
  if(obj.isLight){
    obj.color.set(color(props.Color));
    // Three.js uses physical-light units; scale legacy Roblox-like brightness
    // into a range that is visible alongside the scene's ambient illumination.
    obj.intensity=number(props.Brightness,1,0,20)*5;
    obj.distance=number(props.Range,16,0.1,1000);
    obj.decay=2;
    if(obj.isSpotLight){
      const angle=number(props.Angle,cls==='SurfaceLight'?100:75,1,179);
      obj.angle=Math.PI/180*angle/2;
      obj.penumbra=.35;
    }
  }else if(cls==='Highlight'){
    obj.material.color.set(color(props.OutlineColor,'#00ff55'));
    obj.material.opacity=1-number(props.OutlineTransparency,0,0,1);
    obj.material.needsUpdate=true;
  }else if(cls==='ParticleEmitter'){
    obj.material.color.set(color(props.Color,'#ffffff'));
    obj.material.size=number(props.Size,.35,.02,10);
    obj.material.opacity=1-number(props.Transparency,0,0,1);
    obj.material.needsUpdate=true;
  }
  obj.userData.markupiaEffectProps={...props};
}
export function tickMarkupiaEffects(scene,dt){
  const collection=scene?.userData?.markupiaEffects;
  if(!collection?.size)return;
  for(const obj of collection.values()){
    if(!obj?.visible||!obj.parent)continue;
    const cls=obj.userData.markupiaEffectClass;
    if(cls==='Highlight'){
      const owner=obj.parent;
      if(owner.isMesh&&owner.geometry){
        if(!owner.geometry.boundingBox)owner.geometry.computeBoundingBox();
        const sz=owner.geometry.boundingBox.getSize(obj.userData.__markupiaHighlightSize||=new owner.position.constructor());
        obj.scale.set(sz.x*1.025,sz.y*1.025,sz.z*1.025);
      }
    }
    if(cls!=='ParticleEmitter')continue;
    const p=obj.userData.markupiaParticles, props=obj.userData.markupiaEffectProps||{};
    const rate=number(props.Rate,5,0,120),speed=number(props.Speed,5,0,100),life=number(props.Lifetime,2,.1,10);
    const slots=p.slots,pos=obj.geometry.attributes.position;
    const delta=number(dt,0,0,.1);
    for(const slot of slots){
      if(slot.age>=slot.life)continue;
      slot.age+=delta;
      if(slot.age>=slot.life)continue;
      slot.x+=slot.vx*delta;slot.y+=slot.vy*delta;slot.z+=slot.vz*delta;
    }
    p.carry=Math.min(64,p.carry+rate*delta);
    while(p.carry>=1){
      const slot=slots.find(s=>s.age>=s.life);
      if(!slot)break;
      const a=Math.random()*Math.PI*2;
      Object.assign(slot,{age:0,life,x:0,y:0,z:0,vx:Math.cos(a)*speed*.18,vy:speed*(.6+Math.random()*.6),vz:Math.sin(a)*speed*.18});
      p.carry--;
    }
    // Compact live particles before uploading. Expired particles are not drawn
    // at the emitter origin, unlike the older 64-point fixed draw range.
    let alive=0;
    for(const slot of slots){
      if(slot.age>=slot.life)continue;
      pos.setXYZ(alive++,slot.x,slot.y,slot.z);
    }
    pos.needsUpdate=true;
    obj.geometry.setDrawRange(0,alive);
  }
}
export function attachMarkupiaEffects(THREE,scene,data){
  const nodes=Array.isArray(data?.instanceTree)?data.instanceTree:[];
  const byId=new Map(nodes.map(n=>[String(n.id),n]));
  const rendered=new Map();
  const partById=new Map();
  for(const mesh of scene.userData.__markupiaWorldParts||[]){
    if(mesh.userData.partId!=null)partById.set(String(mesh.userData.partId),mesh);
  }
  let count=0;
  for(const entry of nodes){
    if(count>=160)break;
    const cls=entry?.className;
    if(!EFFECT_CLASSES.has(cls))continue;
    let cursor=entry,host=null,point={x:0,y:0,z:0},steps=0,insideWorkspace=false;
    while(cursor && steps++<24){
      if(cursor.className==='Workspace'){insideWorkspace=true;break;}
      if(partById.has(String(cursor.id))){host=partById.get(String(cursor.id));insideWorkspace=true;break;}
      if(cursor.className==='Attachment'){
        const p=cursor.props?.Position||{};
        point={x:point.x+number(p.x),y:point.y+number(p.y),z:point.z+number(p.z)};
      }
      cursor=byId.get(String(cursor.parentId))||null;
    }
    if(!insideWorkspace)continue;
    const obj=createMarkupiaEffect(THREE,cls,entry.props||{});
    if(!obj)continue;
    obj.position.set(point.x,point.y,point.z);
    (host||scene).add(obj);
    rendered.set(String(entry.id),obj);count++;
  }
  scene.userData.markupiaEffects=rendered;
  return rendered;
}
export function updatePublishedEffect(THREE,scene,id,property,value){
  const obj=scene?.userData?.markupiaEffects?.get(String(id));
  if(!obj||typeof property!=='string')return false;
  const next={...obj.userData.markupiaEffectProps,[property]:value};
  applyMarkupiaEffect(THREE,obj,obj.userData.markupiaEffectClass,next);
  return true;
}
export function applyRemoteMarkupiaEffect(THREE,scene,message){
  if(!message||typeof message.id!=='string'&&typeof message.id!=='number')return false;
  const id=String(message.id);
  scene.userData.markupiaEffects||=new Map();
  const effects=scene.userData.markupiaEffects;
  if(message.action==='delete'){
    const prev=effects.get(id);if(prev){prev.parent?.remove(prev);prev.geometry?.dispose?.();prev.material?.dispose?.();effects.delete(id);}
    return true;
  }
  const cls=message.className;
  if(!EFFECT_CLASSES.has(cls))return false;
  let effect=effects.get(id);
  if(!effect){
    const parts=scene.userData.__markupiaWorldParts||[];
    let host=parts.find(m=>String(m.userData.partId)===String(message.parentId));
    if(!host&&typeof message.parentId==='string'&&message.parentId.startsWith('world:')){
      host=scene.userData.__markupiaServerWorldParts?.get(message.parentId.slice(6));
    }
    // Do not expose components in ServerStorage or other non-rendered trees.
    if(!host&&message.parentId!=null)return false;
    effect=createMarkupiaEffect(THREE,cls,message.props||{});
    if(!effect)return false;
    (host||scene).add(effect);
    effects.set(id,effect);
  }
  applyMarkupiaEffect(THREE,effect,cls,message.props||{});
  return true;
}
