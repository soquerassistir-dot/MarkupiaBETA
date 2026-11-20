'use strict';
const fs = require('node:fs');
const vm = require('node:vm');
const readline = require('node:readline');
const crypto = require('node:crypto');
const path = require('node:path');
const definition = JSON.parse(fs.readFileSync(process.env.MARKUPIA_GAME_DEFINITION || path.join(__dirname, 'game_definition.json'), 'utf8'));
const listeners = new Map();
const players = new Map();
const attributes = new Map();
const scripts = Array.isArray(definition.scripts) ? definition.scripts : [];
const runnable = scripts.filter(s => s && s.enabled !== false && s.className === 'Script' && (s.parent === 'ServerScriptService' || String(s.parent).startsWith('Rig:')) && typeof s.source === 'string' && s.source.trim());
const remotes = new Set((definition.remoteEvents || []).filter(n => typeof n === 'string' && /^[a-zA-Z0-9_.-]{1,64}$/.test(n)));
const send = msg => process.stdout.write(JSON.stringify(msg) + '\n');
const event = () => {
  const callbacks = new Set();
  return {
    Connect(fn) { if (typeof fn !== 'function') throw new TypeError('Expected callback'); callbacks.add(fn); return {Disconnect() {callbacks.delete(fn);}}; },
    Once(fn) { const c = this.Connect((...args) => {c.Disconnect();fn(...args);}); return c; },
    Fire(...args) {for (const fn of [...callbacks]) {try {fn(...args);} catch(e) {send({type:'script_error',message:'Event callback: '+String(e)});}}},
    Wait() {return new Promise(resolve => this.Once((...args) => resolve(args.length === 1 ? args[0] : args)));}
  };
};
const playerAdded = event(), playerRemoving = event();
const playerPositions = new Map();
const playerPositionEvents = new Map();
const playerPositionKnown = new Set();
const positionOf = object => {
  if (!object) return null;
  const source = object.Character?.HumanoidRootPart || object.HumanoidRootPart || object;
  const p = source.Position;
  if (!p) return null;
  const x=Number(p.x ?? p.X), y=Number(p.y ?? p.Y), z=Number(p.z ?? p.Z);
  return [x,y,z].every(Number.isFinite) ? {x,y,z} : null;
};
const distanceBetween = (a,b) => {
  const p=positionOf(a),q=positionOf(b);
  return p&&q ? Math.hypot(p.x-q.x,p.y-q.y,p.z-q.z) : Infinity;
};
const availablePlayers = () => [...players.values()].filter(p => playerPositionKnown.has(p.Id));
const playersWithin = (origin,radius=Infinity) => {
  const r=Number(radius);
  if (Number.isNaN(r) || r<0) return [];
  return availablePlayers().filter(p=>distanceBetween(origin,p)<=r);
};
const humanoids = new Map();
const publishHumanoid = (id, state) => send({type:'humanoid_state',target:id,state:{health:state.health,maxHealth:state.maxHealth,walkSpeed:state.walkSpeed,jumpPower:state.jumpPower,dead:state.dead}});
function createHumanoid(id) {
  const state = {health:100,maxHealth:100,walkSpeed:16,jumpPower:50,dead:false};
  const changed=event(), died=event(), respawned=event();
  const humanoid = {
    ClassName:'Humanoid', HealthChanged:changed, Died:died, Respawned:respawned,
    get Health(){return state.health;}, set Health(value){
      const next=clamp(value,0,state.maxHealth);if(next===state.health)return;
      state.health=next;changed.Fire(next);if(next===0&&!state.dead){state.dead=true;died.Fire();}publishHumanoid(id,state);
    },
    get MaxHealth(){return state.maxHealth;}, set MaxHealth(value){state.maxHealth=clamp(value,1,100000);state.health=Math.min(state.health,state.maxHealth);changed.Fire(state.health);publishHumanoid(id,state);},
    get WalkSpeed(){return state.walkSpeed;}, set WalkSpeed(value){state.walkSpeed=clamp(value,0,100);publishHumanoid(id,state);},
    get JumpPower(){return state.jumpPower;}, set JumpPower(value){state.jumpPower=clamp(value,0,200);publishHumanoid(id,state);},
    get Dead(){return state.dead;},
    TakeDamage(amount){if(!Number.isFinite(Number(amount))||Number(amount)<=0||state.dead)return;this.Health=state.health-Number(amount);},
    Heal(amount){if(!Number.isFinite(Number(amount))||Number(amount)<=0||state.dead)return;this.Health=state.health+Number(amount);},
    Respawn(){state.dead=false;state.health=state.maxHealth;respawned.Fire();changed.Fire(state.health);publishHumanoid(id,state);}
  };
  humanoids.set(id,{state,humanoid});return humanoid;
}

// v9.4: Server-owned, per-player GUI tree. Client events are verified by owner and element ID.
const playerGuis = new Map();
const guiClickTimes = new Map();
const GUI_CLASSES = new Set(['ScreenGui','Frame','TextLabel','TextButton','ImageLabel']);
const GUI_FIELDS = new Set(['Name','Visible','Position','Size','BackgroundColor3','BackgroundTransparency','Text','TextColor3','TextSize','TextScaled','ZIndex','BorderRadius','Image','ImageTransparency']);
const guiClean = (key,value) => {
  if(key==='Name')return String(value).slice(0,64);
  if(key==='Text')return String(value).slice(0,500);
  if(key==='Image')return /^https:\/\//.test(String(value))?String(value).slice(0,512):'';
  if(key==='Visible'||key==='TextScaled')return !!value;
  if(key==='BackgroundColor3'||key==='TextColor3')return /^#[0-9a-fA-F]{6}$/.test(String(value))?String(value):'#ffffff';
  if(key==='Position'||key==='Size')return {x:clamp(value?.x,-4096,4096),y:clamp(value?.y,-4096,4096),scaleX:clamp(value?.scaleX,-4,4),scaleY:clamp(value?.scaleY,-4,4)};
  return clamp(value,0,1000);
};
function publishGui(id){const nodes=playerGuis.get(id);if(!nodes)return;send({type:'gui_snapshot',target:id,nodes:[...nodes.values()].map(n=>({id:n.Id,parentId:n.Parent?.Id||null,className:n.ClassName,props:{...n._props}}))});}
function createGui(id,className,parent=null,props={}){
  const nodes=playerGuis.get(id);if(!nodes)throw new Error('Player disconnected');
  if(!GUI_CLASSES.has(className))throw new Error('Unsupported GUI class');
  if(nodes.size>=128)throw new Error('GUI element limit (128)');
  if(parent && (!nodes.has(parent.Id)||parent._owner!==id))throw new Error('Invalid GUI parent');
  if(!parent && className!=='ScreenGui')throw new Error('Root must be ScreenGui');
  const initial={Name:className,Visible:true,Position:{x:0,y:0,scaleX:0,scaleY:0},Size:{x:className==='ScreenGui'?0:220,y:className==='ScreenGui'?0:55,scaleX:className==='ScreenGui'?1:0,scaleY:className==='ScreenGui'?1:0},BackgroundColor3:'#252a38',BackgroundTransparency:className==='TextLabel'?1:0,Text:'',TextColor3:'#ffffff',TextSize:18,TextScaled:false,ZIndex:1,BorderRadius:0,Image:'',ImageTransparency:0};
  const clicked=event();const n={Id:crypto.randomUUID(),ClassName:className,_owner:id,Parent:parent,_props:initial,MouseButton1Click:clicked,Activated:clicked,
    CreateChild(cls,options={}){return createGui(id,cls,this,options);},
    GetChildren(){return [...nodes.values()].filter(e=>e.Parent===this);},
    FindFirstChild(name){return this.GetChildren().find(e=>e.Name===name)||null;},
    Destroy(){for(const child of this.GetChildren())child.Destroy();nodes.delete(this.Id);publishGui(id);},
    IsA(cls){return cls===className||cls==='GuiObject'||cls==='Instance';}};
  for(const field of GUI_FIELDS)Object.defineProperty(n,field,{enumerable:true,get(){return n._props[field];},set(value){n._props[field]=guiClean(field,value);publishGui(id);}});
  nodes.set(n.Id,n);
  for(const [k,v] of Object.entries(props||{}))if(GUI_FIELDS.has(k))n._props[k]=guiClean(k,v);
  publishGui(id);return n;
}
function makePlayerGui(id){return Object.freeze({ClassName:'PlayerGui',Create:(cls,props={})=>createGui(id,cls,null,props),CreateScreenGui:(name='ScreenGui')=>createGui(id,'ScreenGui',null,{Name:name}),GetChildren:()=>[...(playerGuis.get(id)?.values()||[])].filter(n=>!n.Parent)});}

const toolInventories = new Map();
const toolOwners = new Map();
const safeToolName = name => {const value=String(name);if(!/^[a-zA-Z0-9_. -]{1,48}$/.test(value))throw new Error('Invalid tool name');return value;};
function publishTools(id){const inventory=toolInventories.get(id);if(!inventory)return;send({type:'tool_inventory',target:id,tools:[...inventory.values()].map(t=>({name:t.Name,tooltip:t.ToolTip,enabled:t.Enabled,parts:t.Parts,requiresHandle:t.RequiresHandle})),equipped:[...inventory.values()].find(t=>t._equipped)?.Name||null});}
function createTool(owner,name,options={}){
  name=safeToolName(name);const inventory=toolInventories.get(owner);if(!inventory)throw new Error('Player disconnected');
  if(inventory.size>=12&&!inventory.has(name))throw new Error('Inventory limit (12)');
  if(inventory.has(name))throw new Error('Tool already exists');
  const parts=Array.isArray(options.parts)?options.parts.slice(0,12).map(part=>({x:clamp(part.x,-10,10),y:clamp(part.y,-10,10),z:clamp(part.z,-10,10),sx:clamp(part.sx,.05,10),sy:clamp(part.sy,.05,10),sz:clamp(part.sz,.05,10),color:/^#[0-9a-fA-F]{6}$/.test(part.color)?part.color:'#888888'})):[];
  const equipped=event(),unequipped=event(),activated=event();
  const tool={ClassName:'Tool',Name:name,ToolTip:String(options.tooltip||'').slice(0,120),Enabled:options.enabled!==false,RequiresHandle:options.requiresHandle!==false,Parts:parts,Equipped:equipped,Unequipped:unequipped,Activated:activated,_equipped:false,
    Equip(){if(!this.Enabled)return false;for(const other of inventory.values())if(other!==this&&other._equipped){other._equipped=false;other.Unequipped.Fire();}if(!this._equipped){this._equipped=true;this.Equipped.Fire();publishTools(owner);}return true;},
    Unequip(){if(!this._equipped)return false;this._equipped=false;this.Unequipped.Fire();publishTools(owner);return true;},
    Activate(){if(!this._equipped||!this.Enabled)return false;this.Activated.Fire();return true;},
    Destroy(){this.Unequip();inventory.delete(name);publishTools(owner);},IsA:c=>c==='Tool'||c==='Instance'};
  inventory.set(name,tool);publishTools(owner);return tool;
}
function makeBackpack(id){return Object.freeze({ClassName:'Backpack',Name:'Backpack',AddTool:(name,options)=>createTool(id,name,options),FindFirstChild:name=>toolInventories.get(id)?.get(String(name))||null,WaitForChild:name=>toolInventories.get(id)?.get(String(name))||null,GetChildren:()=>[...(toolInventories.get(id)?.values()||[])]});}
const Players = Object.freeze({PlayerAdded:playerAdded, PlayerRemoving:playerRemoving, GetPlayers:() => [...players.values()], GetPlayerById:id => players.get(String(id)) || null, GetPlayersInRadius:(origin,radius)=>playersWithin(origin,radius)});
const ReplicatedStorage = Object.freeze({
  FindFirstChild(name) {if (!remotes.has(name)) {send({type:'script_warning',message:'RemoteEvent '+String(name)+' not found. Create it in Studio ReplicatedStorage and click Sync Server.'});return null;}return getRemote(name);},
  WaitForChild(name) {return this.FindFirstChild(name);},
  GetChildren() {return [...remotes].map(getRemote);}
});
function getRemote(name) {
  if (!listeners.has(name)) listeners.set(name,event());
  return Object.freeze({Name:name, ClassName:'RemoteEvent', OnServerEvent:listeners.get(name), FireClient(player,data) {if (!player || !players.has(player.Id)) return false;send({type:'remote_out',target:player.Id,name,data});return true;}, FireAllClients(data) {send({type:'remote_out',target:null,name,data});return true;}});
}
const worldParts = new Map();
const activeTouches = new Set();
const GRAVITY = 40;
const PHYSICS_STEP = 0.05;
const overlap = (a,b) => ['x','y','z'].every(k => Math.abs(a.position[k]-b.position[k]) < (a.size[k]+b.size[k])/2);

const clamp = (n,low,high) => Math.max(low,Math.min(high,Number(n)||0));
const vec = (v,limit=10000) => ({x:clamp(v?.x,-limit,limit),y:clamp(v?.y,-limit,limit),z:clamp(v?.z,-limit,limit)});
const publishPart = (action, part) => send({type:'world_part',action,part});
const makePart = (name, options={}) => {
  if(typeof name!=='string' || !/^[a-zA-Z0-9_.-]{1,64}$/.test(name)) throw new Error('Invalid part name');
  if(worldParts.size>=256 && !worldParts.has(name)) throw new Error('Workspace part limit reached');
  if(worldParts.has(name)) throw new Error('Part already exists: '+name);
  const state={name,position:vec(options.position),size:vec(options.size||{x:4,y:1,z:4},100),rotation:vec(options.rotation,360),color:/^#[0-9a-fA-F]{6}$/.test(options.color)?options.color:'#999999',transparency:clamp(options.transparency,0,1),anchored:options.anchored!==false,canCollide:options.canCollide!==false,canTouch:options.canTouch!==false,velocity:vec(options.velocity,1000)};
  state.size={x:Math.max(.05,Math.abs(state.size.x)),y:Math.max(.05,Math.abs(state.size.y)),z:Math.max(.05,Math.abs(state.size.z))};
  const touched=event();
  const part={Name:name,ClassName:'Part',Touched:touched,
    get Position(){return {...state.position};},set Position(v){state.position=vec(v);publishPart('upsert',state);},
    get Size(){return {...state.size};},set Size(v){const z=vec(v,100);state.size={x:Math.max(.05,Math.abs(z.x)),y:Math.max(.05,Math.abs(z.y)),z:Math.max(.05,Math.abs(z.z))};publishPart('upsert',state);},
    get Rotation(){return {...state.rotation};},set Rotation(v){state.rotation=vec(v,360);publishPart('upsert',state);},
    get Color(){return state.color;},set Color(v){if(!/^#[0-9a-fA-F]{6}$/.test(v))throw new Error('Color must be #RRGGBB');state.color=v;publishPart('upsert',state);},
    get Transparency(){return state.transparency;},set Transparency(v){state.transparency=clamp(v,0,1);publishPart('upsert',state);},
    get Anchored(){return state.anchored;},set Anchored(v){state.anchored=!!v;publishPart('upsert',state);},
    get CanCollide(){return state.canCollide;},set CanCollide(v){state.canCollide=!!v;publishPart('upsert',state);},
    get CanTouch(){return state.canTouch;},set CanTouch(v){state.canTouch=!!v;publishPart('upsert',state);},
    get Velocity(){return {...state.velocity};},set Velocity(v){state.velocity=vec(v,1000);publishPart('upsert',state);},
    Destroy(){worldParts.delete(name);partStates.delete(name);for(const key of [...activeTouches])if(key.split('|').includes(name))activeTouches.delete(key);publishPart('delete',{name});},
    IsA(c){return c==='Part'||c==='Instance';}
  };
  worldParts.set(name,part);partStates.set(name,state);publishPart('upsert',state);return part;
};
const partStates = new Map();
const originalMakePart = makePart;
const workspace = Object.freeze({Name:'Workspace',ClassName:'Workspace',CreatePart:makePart,FindFirstChild:name=>worldParts.get(String(name))||null,WaitForChild:name=>worldParts.get(String(name))||null,GetChildren:()=>[...worldParts.values()]});
// v9.5: bounded, server-owned NPCs with grid navigation over Workspace obstacles.
const npcs = new Map();
const NPC_STEP = .1;
const npcBlocked = (x,z,npc) => {
  for(const p of partStates.values()) {
    if(!p.anchored || !p.canCollide || p.name.startsWith('__npc_'))continue;
    if(Math.abs(p.position.y - npc.y) > (p.size.y+3)/2)continue;
    if(Math.abs(x-p.position.x)<p.size.x/2+npc.radius && Math.abs(z-p.position.z)<p.size.z/2+npc.radius)return true;
  }
  return false;
};
function npcPath(start,end,npc) {
  const cell=2, sx=Math.round(start.x/cell),sz=Math.round(start.z/cell),tx=Math.round(end.x/cell),tz=Math.round(end.z/cell);
  if(Math.abs(tx-sx)>35||Math.abs(tz-sz)>35)return null;
  const key=(x,z)=>x+','+z, open=[{x:sx,z:sz,g:0,f:Math.abs(tx-sx)+Math.abs(tz-sz)}], visited=new Map(),best=new Map();
  best.set(key(sx,sz),0);
  let loops=0;
  while(open.length && loops++<1400) {
    open.sort((a,b)=>a.f-b.f);const n=open.shift(),k=key(n.x,n.z);
    if(visited.has(k))continue;visited.set(k,n);
    if(n.x===tx&&n.z===tz){const result=[];let cur=n;while(cur){result.push({x:cur.x*cell,y:npc.y,z:cur.z*cell});cur=cur.parent;}result.reverse();result.shift();result.push({...end});return result;}
    for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]]) {
      const x=n.x+dx,z=n.z+dz,kk=key(x,z),g=n.g+1;
      if(Math.abs(x-sx)>35||Math.abs(z-sz)>35||visited.has(kk)||g>best.get(kk))continue;
      if(npcBlocked(x*cell,z*cell,npc))continue;
      best.set(kk,g);open.push({x,z,g,f:g+Math.abs(tx-x)+Math.abs(tz-z),parent:n});
    }
  }
  return null;
}
function createNPC(name,options={}) {
  name=String(name);if(!/^[a-zA-Z0-9_.-]{1,40}$/.test(name))throw new Error('Invalid NPC name');
  if(npcs.size>=24)throw new Error('NPC limit reached (24)');if(npcs.has(name))throw new Error('NPC already exists');
  const position=vec(options.position||{x:0,y:3,z:0},1000),speed=clamp(options.walkSpeed??8,0.5,24),radius=.65;
  const base='__npc_'+name+'_';
  const colors={torso:options.color||'#4d94ff',head:options.headColor||'#f5c68c',arm:options.armColor||'#f5c68c',leg:options.legColor||'#3bba68'};
  const definitions={
    Torso:{offset:{x:0,y:0,z:0},size:{x:2,y:2,z:1},color:colors.torso},
    Head:{offset:{x:0,y:1.5,z:0},size:{x:1,y:1,z:1},color:colors.head},
    RightArm:{offset:{x:1.5,y:0,z:0},size:{x:1,y:2,z:1},color:colors.arm},
    LeftArm:{offset:{x:-1.5,y:0,z:0},size:{x:1,y:2,z:1},color:colors.arm},
    RightLeg:{offset:{x:.5,y:-2,z:0},size:{x:1,y:2,z:1},color:colors.leg},
    LeftLeg:{offset:{x:-.5,y:-2,z:0},size:{x:1,y:2,z:1},color:colors.leg}
  };
  const rig={};
  for(const [partName,def] of Object.entries(definitions)){
    rig[partName]=makePart(base+partName,{position:{x:position.x+def.offset.x,y:position.y+def.offset.y,z:position.z+def.offset.z},size:def.size,color:def.color,anchored:true,canCollide:false,canTouch:false});
  }
  const arrived=event(),blocked=event();
  const state={name,position,speed,radius,y:position.y,rig,definitions,route:[],goal:null,phase:0,MoveToFinished:arrived,PathBlocked:blocked};
  const updateRig=(moving=false)=>{
    const swing=moving?Math.sin(state.phase)*32:0;
    const bounce=moving?Math.abs(Math.sin(state.phase))*.07:0;
    for(const [partName,def] of Object.entries(state.definitions)){
      const part=state.rig[partName];
      part.Position={x:state.position.x+def.offset.x,y:state.position.y+def.offset.y+bounce,z:state.position.z+def.offset.z};
      const angle=partName==='RightArm'||partName==='LeftLeg'?swing:partName==='LeftArm'||partName==='RightLeg'?-swing:0;
      if(partName.endsWith('Arm')||partName.endsWith('Leg'))part.Rotation={x:angle,y:0,z:0};
    }
  };
  state.updateRig=updateRig;
  const npc={Name:name,ClassName:'Model',MoveToFinished:arrived,PathBlocked:blocked,
    get Position(){return {...state.position};},get WalkSpeed(){return state.speed;},set WalkSpeed(v){state.speed=clamp(v,.5,24);},
    MoveTo(target){const end=vec(target,1000);end.y=state.y;const route=npcPath(state.position,end,state);state.goal=end;state.route=route||[];if(!route){blocked.Fire(end);arrived.Fire(false);return false;}return true;},
    Stop(){state.route=[];state.goal=null;state.phase=0;state.updateRig(false);},
    Destroy(){state.route=[];npcs.delete(name);for(const part of Object.values(state.rig))part.Destroy();},
    IsA(c){return c==='Model'||c==='NPC'||c==='Instance';}
  };
  npcs.set(name,{state,npc});return npc;
}
function tickNPCs(dt) {
  for(const {state} of npcs.values()) {
    if(!state.route.length)continue;
    let remaining=state.speed*dt, moved=false;
    while(remaining>0 && state.route.length) {
      const point=state.route[0],dx=point.x-state.position.x,dz=point.z-state.position.z,dist=Math.hypot(dx,dz);
      if(dist<.03){state.route.shift();continue;}
      const step=Math.min(dist,remaining),nx=state.position.x+dx/dist*step,nz=state.position.z+dz/dist*step;
      if(npcBlocked(nx,nz,state)){state.route=[];state.PathBlocked.Fire(state.goal);state.MoveToFinished.Fire(false);break;}
      state.position.x=nx;state.position.z=nz;remaining-=step;moved=true;
      if(step>=dist-.001)state.route.shift();
    }
    if(moved){state.phase+=dt*state.speed*1.6;state.updateRig(true);}else if(state.phase!==0){state.phase=0;state.updateRig(false);}
    if(!state.route.length && state.goal && Math.hypot(state.position.x-state.goal.x,state.position.z-state.goal.z)<.1){state.goal=null;state.phase=0;state.updateRig(false);state.MoveToFinished.Fire(true);}
  }
}
const NPCService = Object.freeze({CreateNPC:createNPC,FindFirstChild:name=>npcs.get(String(name))?.npc||null,GetChildren:()=>[...npcs.values()].map(e=>e.npc)});

// v9.6 rig binding: use the R6 model authored in Studio instead of creating an NPC.
const authoredRigs = new Map();
for (const source of (Array.isArray(definition.rigs) ? definition.rigs : [])) {
  if (!source || !/^[a-zA-Z0-9_. -]{1,40}$/.test(String(source.name)) || authoredRigs.has(source.name)) continue;
  const partEntries=Object.entries(source.parts||{});
  if (!partEntries.length || partEntries.length>24) continue;
  const parts=new Map();
  const prefix='__rig_'+authoredRigs.size+'_';
  for (const [partName,partDef] of partEntries) {
    if(!/^[a-zA-Z0-9_ ]{1,40}$/.test(partName))continue;
    const id=prefix+partName.replace(/ /g,'_');
    const part=makePart(id,{position:{x:partDef.x,y:partDef.y,z:partDef.z},size:{x:partDef.sx||1,y:partDef.sy||1,z:partDef.sz||1},rotation:{x:partDef.rx||0,y:partDef.ry||0,z:partDef.rz||0},color:partDef.color||'#aaaaaa',anchored:true,canCollide:false,canTouch:false});
    parts.set(partName,part);
  }
  const root=parts.get('Torso')||parts.values().next().value;
  if(!root)continue;
  const start=root.Position, offsets=new Map([...parts].map(([name,part])=>[name,{x:part.Position.x-start.x,y:part.Position.y-start.y,z:part.Position.z-start.z}]));
  const finished=event(),died=event(),changed=event();
  const hProps=source.humanoid||{};
  let maxHealth=clamp(hProps.MaxHealth||100,1,100000),health=clamp(hProps.Health??maxHealth,0,maxHealth),speed=clamp(hProps.WalkSpeed||8,0,100);
  const state={position:{...start},goal:null,route:[],speed,radius:.7,y:start.y,phase:0,parts,offsets,MoveToFinished:finished,PathBlocked:event()};
  const update=(moving=false)=>{
    const swing=moving?Math.sin(state.phase)*30:0;
    for(const [name,part] of parts){const offset=offsets.get(name);part.Position={x:state.position.x+offset.x,y:state.position.y+offset.y,z:state.position.z+offset.z};if(/Arm|Leg/.test(name))part.Rotation={x:moving?(name==='RightArm'||name==='LeftLeg'?-swing:swing):0,y:0,z:0};}
  };
  state.updateRig=update;
  const humanoid={ClassName:'Humanoid',Name:'Humanoid',MoveToFinished:finished,HealthChanged:changed,Died:died,
    get Health(){return health;},set Health(v){const next=clamp(v,0,maxHealth);if(next===health)return;health=next;changed.Fire(health);if(!health)died.Fire();},
    get MaxHealth(){return maxHealth;},set MaxHealth(v){maxHealth=clamp(v,1,100000);this.Health=Math.min(health,maxHealth);},
    get WalkSpeed(){return state.speed;},set WalkSpeed(v){state.speed=clamp(v,0,100);},
    TakeDamage(n){if(Number(n)>0)this.Health=health-Number(n);},
    MoveTo(target){const end=vec(target,1000);end.y=state.y;const route=npcPath(state.position,end,state);state.goal=end;state.route=route||[];if(!route){state.PathBlocked.Fire(end);finished.Fire(false);return false;}return true;},
    Stop(){state.route=[];state.goal=null;state.phase=0;update(false);}
  };
  const rig={ClassName:'Model',Name:source.name,Humanoid:humanoid,get Position(){return {...state.position};},MoveTo:target=>humanoid.MoveTo(target),
    get HumanoidRootPart(){return {Name:'HumanoidRootPart',ClassName:'Part',get Position(){return {...state.position};}};},
    get Position(){return {...state.position};},get PrimaryPart(){return root;},
    FindFirstChild(name){return name==='Humanoid'?humanoid:name==='HumanoidRootPart'?this.HumanoidRootPart:parts.get(name)||null;},WaitForChild(name){return this.FindFirstChild(name);},GetChildren(){return [humanoid,...parts.values()];},
    Destroy(){authoredRigs.delete(source.name);for(const part of parts.values())part.Destroy();}};
  authoredRigs.set(source.name,{rig,state});
}
const rigWorkspace=Object.freeze({...workspace,FindFirstChild(name){return authoredRigs.get(String(name))?.rig||workspace.FindFirstChild(name);},WaitForChild(name){return this.FindFirstChild(name);},GetChildren(){return [...workspace.GetChildren(),...[...authoredRigs.values()].map(x=>x.rig)];}});

const RunService = Object.freeze({Heartbeat:event()});
const CollectionService = (() => {const tags=new Map();return Object.freeze({AddTag(id,tag){if(!tags.has(tag))tags.set(tag,new Set());tags.get(tag).add(id);},RemoveTag(id,tag){tags.get(tag)?.delete(id);},HasTag(id,tag){return tags.get(tag)?.has(id)||false;},GetTagged(tag){return [...(tags.get(tag)||[])];}});})();
const HttpService = Object.freeze({JSONEncode:JSON.stringify,JSONDecode:JSON.parse,GenerateGUID:()=>crypto.randomUUID()});
const Attributes = Object.freeze({Set(id,key,value){if(!attributes.has(id))attributes.set(id,new Map());attributes.get(id).set(key,value);},Get(id,key){return attributes.get(id)?.get(key);}});
// Shared spatial queries work with any object exposing Position, including Rig parts and player characters.
const SpatialService = Object.freeze({
  GetPosition:positionOf,
  Distance:distanceBetween,
  GetPlayersInRadius:playersWithin,
  GetNearestPlayer(origin,maxDistance=Infinity){
    let best=null, bestDistance=Number(maxDistance);
    if (Number.isNaN(bestDistance) || bestDistance<0) return null;
    for (const player of availablePlayers()) {
      const d=distanceBetween(origin,player);
      if (d<=bestDistance) {best=player;bestDistance=d;}
    }
    return best;
  },
  GetRigsInRadius(origin,radius=Infinity){
    const r=Number(radius);
    if (Number.isNaN(r)||r<0)return [];
    return [...authoredRigs.values()].map(x=>x.rig).filter(rig=>distanceBetween(origin,rig)<=r);
  }
});
const services = Object.freeze({SpatialService,Players,ReplicatedStorage,RunService,CollectionService,HttpService,Attributes,Workspace:rigWorkspace,NPCService});
const game = Object.freeze({GetService(name){return services[name] || null;}});
const timers = new Set();
const task = Object.freeze({wait:seconds=>new Promise(resolve=>{const t=setTimeout(()=>{timers.delete(t);resolve();},Math.min(60000,Math.max(0,Number(seconds)||0)*1000));timers.add(t);}),delay(seconds,fn){const t=setTimeout(()=>{timers.delete(t);fn();},Math.max(0,Number(seconds)||0)*1000);timers.add(t);return t;},cancel(t){clearTimeout(t);timers.delete(t);}});
const output = (...args) => send({type:'script_log',message:args.map(a=>typeof a==='string'?a:JSON.stringify(a)).join(' ').slice(0,1024)});
const baseContext = {game,workspace,task,wait:task.wait,print:output,warn:output,console:Object.freeze({log:output,warn:output,error:output}),Math,JSON,Promise,Set,Map,Array,Object,String,Number,Boolean,Date,Vector3:Object.freeze({new:(x,y,z)=>({x,y,z})})};
for (const script of scripts) {
  if (!script || script.enabled === false || script.className === 'LocalScript' || (script.parent !== 'ServerScriptService' && !String(script.parent).startsWith('Rig:'))) continue;
  if (typeof script.source !== 'string' || script.source.length > 50000) continue;
  try {
    send({type:'script_started',message:String(script.name||'Script')});
    const parentRig=String(script.parent).startsWith('Rig:')?authoredRigs.get(String(script.parent).slice(4))?.rig:null;
    if(String(script.parent).startsWith('Rig:')&&!parentRig){send({type:'script_warning',message:'Rig not found for '+script.name});continue;}
    const context=vm.createContext({...baseContext,workspace:rigWorkspace,script:Object.freeze({Name:String(script.name||'Script'),Parent:parentRig||{Name:'ServerScriptService',ClassName:'ServerScriptService'}})}, {codeGeneration:{strings:false,wasm:false}});
    const compiled = new vm.Script('(async () => {\n'+script.source+'\n})()', {filename:String(script.name||'Script').replace(/[^\w.-]/g,'_')});
    Promise.resolve(compiled.runInContext(context,{timeout:100})).catch(e=>send({type:'script_error',message:String(script.name||'Script')+': '+String(e)}));
  } catch(e) {send({type:'script_error',message:String(script.name||'Script')+': '+String(e)});}
}
const physicsTick = () => {
  const touchedCollisions=new Set();
  const entries=[...partStates.entries()];
  for(const [name,p] of entries){
    if(p.anchored)continue;
    const old={...p.position};
    const v=p.velocity;
    v.y=Math.max(-150, v.y-GRAVITY*PHYSICS_STEP);
    const next={x:old.x+v.x*PHYSICS_STEP,y:old.y+v.y*PHYSICS_STEP,z:old.z+v.z*PHYSICS_STEP};
    for(const axis of ['x','y','z']){
      p.position[axis]=next[axis];
      if(!p.canCollide)continue;
      for(const [otherName,b] of entries){
        if(otherName===name || !b.canCollide || !overlap(p,b))continue;
        const aPart=worldParts.get(name),bPart=worldParts.get(otherName);
        const pair=[name,otherName].sort().join('|');
        if(!activeTouches.has(pair)){if(p.canTouch)aPart?.Touched.Fire(bPart);if(b.canTouch)bPart?.Touched.Fire(aPart);}
        touchedCollisions.add(pair);
        p.position[axis]=old[axis];
        if(axis==='y' && v.y<0){p.position.y=b.position.y+(b.size.y+p.size.y)/2;}
        v[axis]=0;
        break;
      }
    }
    if(p.position.y < -10000){p.position.y=-10000;v.y=0;}
    if(['x','y','z'].some(k=>Math.abs(old[k]-p.position[k])>0.00001))publishPart('upsert',p);
  }
  const touchedNow=new Set(touchedCollisions);
  for(let i=0;i<entries.length;i++)for(let j=i+1;j<entries.length;j++){
    const [an,a]=entries[i], [bn,b]=entries[j];
    if(!a.canTouch&&!b.canTouch)continue;
    if(!overlap(a,b))continue;
    const key=an+'|'+bn;touchedNow.add(key);
    if(!activeTouches.has(key)){
      if(a.canTouch)worldParts.get(an)?.Touched.Fire(worldParts.get(bn));
      if(b.canTouch)worldParts.get(bn)?.Touched.Fire(worldParts.get(an));
    }
  }
  activeTouches.clear();for(const key of touchedNow)activeTouches.add(key);
};
const heartbeat=setInterval(()=>{physicsTick();tickNPCs(PHYSICS_STEP);for(const {state} of authoredRigs.values()){if(!state.route.length)continue;let remaining=state.speed*PHYSICS_STEP;while(remaining>0&&state.route.length){const point=state.route[0],dx=point.x-state.position.x,dz=point.z-state.position.z,dist=Math.hypot(dx,dz);if(dist<.03){state.route.shift();continue;}const step=Math.min(dist,remaining);state.position.x+=dx/dist*step;state.position.z+=dz/dist*step;remaining-=step;if(step>=dist-.001)state.route.shift();}state.phase+=PHYSICS_STEP*state.speed*1.6;state.updateRig(!!state.route.length);if(!state.route.length&&state.goal){state.goal=null;state.phase=0;state.updateRig(false);state.MoveToFinished.Fire(true);}}RunService.Heartbeat.Fire(PHYSICS_STEP);},50);
readline.createInterface({input:process.stdin,crlfDelay:Infinity}).on('line',line=>{
  let msg;try{msg=JSON.parse(line);}catch{return;}
  if(msg.type==='join') {const id=String(msg.id);playerPositions.set(id,{x:0,y:0,z:0});playerPositionEvents.set(id,event());toolInventories.set(id,new Map());playerGuis.set(id,new Map());const humanoid=createHumanoid(id);const player=Object.freeze({Id:id,UserId:id,Name:String(msg.name).slice(0,32),Backpack:makeBackpack(id),PlayerGui:makePlayerGui(id),Character:Object.freeze({Humanoid:humanoid,HumanoidRootPart:Object.freeze({Name:'HumanoidRootPart',ClassName:'Part',get Position(){return playerPositionKnown.has(id)?{...playerPositions.get(id)}:null;},get PositionKnown(){return playerPositionKnown.has(id);},PositionChanged:playerPositionEvents.get(id)}),FindFirstChild(n){return n==='Humanoid'?this.Humanoid:n==='HumanoidRootPart'?this.HumanoidRootPart:null;}}),GetHumanoid:()=>humanoid});players.set(id,player);playerAdded.Fire(player);publishHumanoid(id,humanoids.get(id).state);publishTools(id);publishGui(id);}
  else if(msg.type==='player_state') {const id=String(msg.id);if(players.has(id)){const pos=msg.position||{};const x=Number(pos.x),y=Number(pos.y),z=Number(pos.z);if([x,y,z].every(Number.isFinite)){const next={x:clamp(x,-1e6,1e6),y:clamp(y,-1e6,1e6),z:clamp(z,-1e6,1e6)};playerPositions.set(id,next);playerPositionKnown.add(id);playerPositionEvents.get(id)?.Fire(next);}}}
  else if(msg.type==='leave') {playerPositions.delete(String(msg.id));playerPositionKnown.delete(String(msg.id));playerPositionEvents.delete(String(msg.id));const p=players.get(String(msg.id));if(p){players.delete(p.Id);playerRemoving.Fire(p);humanoids.delete(p.Id);toolInventories.delete(p.Id);playerGuis.delete(p.Id);guiClickTimes.delete(p.Id);}}
  else if(msg.type==='tool_action') {const id=String(msg.sender);const inventory=toolInventories.get(id);const tool=inventory?.get(String(msg.name));if(tool&&['equip','unequip','activate'].includes(msg.action)){if(msg.action==='equip')tool.Equip();else if(msg.action==='unequip')tool.Unequip();else tool.Activate();}}
  else if(msg.type==='gui_click'){const id=String(msg.sender);const now=Date.now();const last=guiClickTimes.get(id)||0;if(now-last<125)return;guiClickTimes.set(id,now);const node=playerGuis.get(id)?.get(String(msg.id));if(node&&node.ClassName==='TextButton'&&node.Visible)node.MouseButton1Click.Fire();}
  else if(msg.type==='snapshot_request') {send({type:'world_snapshot',parts:[...worldParts.keys()].map(name=>{const p=worldParts.get(name);return {name,position:p.Position,size:p.Size,rotation:p.Rotation,color:p.Color,transparency:p.Transparency,anchored:p.Anchored,canCollide:p.CanCollide,canTouch:p.CanTouch,velocity:p.Velocity};})});}
  else if(msg.type==='remote_in' && remotes.has(msg.name)) {const p=players.get(String(msg.sender));if(p)listeners.get(msg.name)?.Fire(p,msg.data);}
  else if(msg.type==='shutdown') {clearInterval(heartbeat);for(const t of timers)clearTimeout(t);process.exit(0);}
});
send({type:'runtime_ready',scripts:runnable.length,remotes:remotes.size});
