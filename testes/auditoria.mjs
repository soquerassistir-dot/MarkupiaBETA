// Runs with Node.js alone. Checks the shared visual Instance bridge without a browser.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname,resolve} from 'node:path';
import {createMarkupiaEffect,attachMarkupiaEffects,applyRemoteMarkupiaEffect,tickMarkupiaEffects} from '../markupia-effects.js';
const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const game=readFileSync(resolve(root,'game.js'),'utf8');
const studio=readFileSync(resolve(root,'studio.html'),'utf8');
for(const term of ['attachMarkupiaEffects','_applyServerWorldPart','__physicsBox','instance_effect_snapshot'])assert.ok(game.includes(term),`game.js missing ${term}`);
for(const term of ['isMarkupiaLockedInstance','canExplorerReparent','tickMarkupiaEffects','_buildDynamicParts'])assert.ok(studio.includes(term),`studio.html missing ${term}`);
class Vector3 {constructor(x=0,y=0,z=0){this.set(x,y,z);}set(x,y,z){this.x=x;this.y=y;this.z=z;return this;}}
class Color {constructor(value){this.value=value;}set(v){this.value=v;}}
class Object3D {constructor(){this.children=[];this.parent=null;this.userData={};this.position=new Vector3();this.scale=new Vector3(1,1,1);this.color=new Color('#ffffff');this.visible=true;}add(x){this.children.push(x);x.parent=this;}remove(x){this.children=this.children.filter(c=>c!==x);x.parent=null;}}
class PointLight extends Object3D {constructor(){super();this.isLight=true;}}
class SpotLight extends PointLight {constructor(){super();this.isSpotLight=true;this.target=new Object3D();}}
class BufferAttribute {constructor(arr){this.array=arr;}setXYZ(i,x,y,z){this.array[i*3]=x;this.array[i*3+1]=y;this.array[i*3+2]=z;}}
class BufferGeometry {constructor(){this.attributes={};this.drawCount=0;}setAttribute(name,val){this.attributes[name]=val;}setDrawRange(_start,count){this.drawCount=count;}dispose(){}}
class PointsMaterial {constructor(options){Object.assign(this,options);this.color=new Color(options.color);}dispose(){}}
class Points extends Object3D {constructor(geometry,material){super();this.geometry=geometry;this.material=material;}}
class EdgesGeometry {constructor(){this.boundingBox={getSize:target=>target.set(1,1,1)};}dispose(){}}
class BoxGeometry {constructor(){} }
class LineBasicMaterial extends PointsMaterial {}
class LineSegments extends Points {}
const THREE={PointLight,SpotLight,BufferGeometry,BufferAttribute,PointsMaterial,Points,EdgesGeometry,BoxGeometry,LineBasicMaterial,LineSegments};
for(const cls of ['PointLight','SpotLight','SurfaceLight','ParticleEmitter','Highlight'])assert.ok(createMarkupiaEffect(THREE,cls,{}),cls+' not creatable');
const scene=new Object3D();scene.userData.__markupiaWorldParts=[];
const host=new Object3D();host.userData.partId=10;scene.add(host);scene.userData.__markupiaWorldParts.push(host);
const data={instanceTree:[
 {id:10,className:'Part',parentId:1,props:{}},
 {id:11,className:'PointLight',parentId:10,props:{Color:'#ffaa00',Brightness:3,Range:25,Enabled:true}},
 {id:12,className:'ParticleEmitter',parentId:10,props:{Rate:30,Speed:5,Lifetime:.5,Enabled:true}},
]};
const created=attachMarkupiaEffects(THREE,scene,data);
assert.equal(created.size,2);
assert.equal(created.get('11').parent,host);
assert.equal(created.get('11').color.value,'#ffaa00');
assert.equal(created.get('11').intensity,15);
tickMarkupiaEffects(scene,.1);
assert.ok(created.get('12').geometry.drawCount>0,'ParticleEmitter emits live particles');
assert.ok(applyRemoteMarkupiaEffect(THREE,scene,{id:'13',className:'SpotLight',parentId:10,props:{Color:'#ff0000',Angle:30}}));
assert.equal(created.get('13').parent,host);
assert.equal(created.get('13').color.value,'#ff0000');
assert.ok(applyRemoteMarkupiaEffect(THREE,scene,{id:'13',action:'delete'}));
assert.ok(!created.has('13'));
console.log('PASS: services static guards, authored lights, dynamic effects, particle emission, remote effect removal.');
