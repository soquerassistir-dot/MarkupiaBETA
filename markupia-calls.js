// Markupia calls — WebRTC media, Neon Data API signaling.
// Signaling rows are RLS-restricted to sender and recipient. No media is stored in Neon.
const bridge = window.markupiaNeonBridge;
const ICE_SERVERS = [{ urls: 'stun:stun.l.google.com:19302' }];
let getMe = () => null;
let active = null, timer = null, busy = false, lastSeen = new Date().toISOString();
let overlay = null;
const ui = () => {
  if (overlay) return overlay;
  const css = document.createElement('style');
  css.textContent = `.dm-call-start{border:1px solid #555;background:#202020;color:white;border-radius:8px;padding:9px 12px;cursor:pointer;margin-right:6px}.dm-call-start:hover{background:#393939}.markupia-call-overlay{position:fixed;inset:0;z-index:100000;background:#000a;display:flex;align-items:center;justify-content:center}.markupia-call-panel{background:#171717;color:#fff;border:1px solid #444;border-radius:18px;width:min(94vw,510px);padding:22px;text-align:center;box-shadow:0 20px 70px #000a}.markupia-call-panel h3{margin:0 0 12px}.markupia-call-panel p{color:#ccc}.markupia-call-videos{display:flex;gap:10px;justify-content:center;min-height:90px}.markupia-call-videos video{background:#090909;border-radius:10px;max-width:48%;max-height:240px}.markupia-call-actions{display:flex;flex-wrap:wrap;gap:10px;justify-content:center;margin-top:18px}.markupia-call-actions button{background:#333;color:white;border:1px solid #555;padding:10px 16px;border-radius:10px;cursor:pointer}.markupia-call-actions button.danger{background:#8d2020}`;
  document.head.append(css);
  overlay = document.createElement('div'); overlay.className='markupia-call-overlay'; overlay.hidden=true; overlay.style.display='none';
  overlay.innerHTML='<div class="markupia-call-panel" role="dialog" aria-modal="true" aria-label="Markupia call"><h3 id="markupia-call-title">Call</h3><p id="markupia-call-status"></p><div class="markupia-call-videos"><video id="markupia-call-local" autoplay muted playsinline></video><video id="markupia-call-remote" autoplay playsinline></video></div><div class="markupia-call-actions" id="markupia-call-actions"></div></div>';
  document.body.append(overlay);
  return overlay;
};
function show(title,status,actions=[]) {
  ui(); overlay.hidden=false; overlay.style.display='flex';
  overlay.querySelector('#markupia-call-title').textContent=title;
  overlay.querySelector('#markupia-call-status').textContent=status;
  const buttons=overlay.querySelector('#markupia-call-actions'); buttons.replaceChildren();
  for(const [label,handler,danger] of actions){const b=document.createElement('button');b.textContent=label;if(danger)b.className='danger';b.onclick=handler;buttons.append(b)}
}
function hide(){if(overlay){overlay.hidden=true;overlay.style.display='none';overlay.querySelector('#markupia-call-local').srcObject=null;overlay.querySelector('#markupia-call-remote').srcObject=null}}
function me(){return getMe()?.id ?? null}
async function send(to,callId,type,payload={}){
  const from=me();if(!from)throw Error('Sign in first');
  const {error}=await bridge.from('call_signals').insert({call_id:callId,sender_id:from,receiver_id:to,event_type:type,payload});
  if(error)throw Error(error.message||'Call signaling failed');
}
function status(text){const el=overlay?.querySelector('#markupia-call-status');if(el)el.textContent=text}
async function media(video){return navigator.mediaDevices.getUserMedia({audio:true,video:video?{width:{ideal:640},height:{ideal:480}}:false})}
async function setup(c){
  c.pc=new RTCPeerConnection({iceServers:ICE_SERVERS});
  c.pc.onicecandidate=e=>{if(e.candidate)send(c.peer,c.id,'ice',{candidate:e.candidate.toJSON()}).catch(console.warn)};
  c.pc.ontrack=e=>{const v=overlay?.querySelector('#markupia-call-remote');if(v)v.srcObject=e.streams[0];};
  c.pc.onconnectionstatechange=()=>{if(active!==c)return;if(c.pc.connectionState==='connected')status('Connected');if(['failed','closed'].includes(c.pc.connectionState)){if(c.pc.connectionState==='failed')status('Connection failed. A TURN server may be required.')}};
  c.stream=await media(c.video);
  for(const track of c.stream.getTracks())c.pc.addTrack(track,c.stream);
  const v=overlay.querySelector('#markupia-call-local');v.srcObject=c.stream;v.style.display=c.video?'block':'none';
  overlay.querySelector('#markupia-call-remote').style.display=c.video?'block':'none';
}
function controls(c){
  show('Markupia call',c.incoming?'Connecting...':'Calling...', [
    ['Mute',()=>{const tracks=c.stream?.getAudioTracks()||[];for(const t of tracks)t.enabled=!t.enabled;const b=overlay.querySelector('#markupia-call-actions button');if(b)b.textContent=tracks[0]?.enabled?'Mute':'Unmute'}],
    ...(c.video?[['Camera',()=>{for(const t of c.stream?.getVideoTracks()||[])t.enabled=!t.enabled}]]:[]),
    ['Hang up',()=>end(true),true]
  ]);
}
async function start(peer,video){
  if(!me())return alert('Sign in to call');
  if(active)return alert('You are already in a call');
  if(!window.RTCPeerConnection||!navigator.mediaDevices?.getUserMedia)return alert('Calls require HTTPS and WebRTC support');
  const c={id:crypto.randomUUID(),peer,video,incoming:false,pc:null,stream:null,ice:[]};active=c;
  try{
    controls(c);status('Requesting microphone permission...');
    await setup(c);
    const offer=await c.pc.createOffer();await c.pc.setLocalDescription(offer);
    await send(peer,c.id,'offer',{sdp:c.pc.localDescription.toJSON(),video});
    status('Ringing...');
  }catch(e){console.error('[Markupia calls]',e);alert('Could not start call: '+e.message);await end(false)}
}
async function accept(){
  const c=active;if(!c||!c.incoming)return;
  try{
    controls(c);status('Requesting microphone permission...');
    await setup(c);
    await c.pc.setRemoteDescription(c.offer);
    const answer=await c.pc.createAnswer();await c.pc.setLocalDescription(answer);
    await send(c.peer,c.id,'answer',{sdp:c.pc.localDescription.toJSON()});
    await flushIce(c);status('Connecting...');
  }catch(e){alert('Could not accept call: '+e.message);await end(true)}
}
async function flushIce(c){if(!c.pc?.remoteDescription)return;for(const ice of c.ice.splice(0)){try{await c.pc.addIceCandidate(ice)}catch(e){console.warn(e)}}}
async function end(notify=true){
  const c=active;active=null;
  if(c){if(notify)send(c.peer,c.id,'hangup').catch(console.warn);c.pc?.close();c.stream?.getTracks().forEach(t=>t.stop())}
  hide();
}
async function receive(row){
  const id=me();if(!id||row.receiver_id!==id||row.sender_id===id)return;
  const type=row.event_type, data=row.payload||{};
  if(type==='offer'){
    if(active){await send(row.sender_id,row.call_id,'reject').catch(console.warn);return}
    const c={id:row.call_id,peer:row.sender_id,video:!!data.video,incoming:true,offer:data.sdp,pc:null,stream:null,ice:[]};active=c;
    show('Incoming '+(c.video?'video':'voice')+' call','A friend is calling you', [['Accept',accept],['Decline',()=>end(true),true]]);
    return;
  }
  const c=active;if(!c||c.id!==row.call_id||c.peer!==row.sender_id)return;
  if(type==='answer'&&!c.incoming&&c.pc){await c.pc.setRemoteDescription(data.sdp);await flushIce(c);status('Connecting...')}
  if(type==='ice'&&data.candidate){if(c.pc?.remoteDescription)await c.pc.addIceCandidate(data.candidate).catch(console.warn);else c.ice.push(data.candidate)}
  if(type==='hangup'||type==='reject'){status(type==='reject'?'Call declined':'Call ended');await end(false)}
}
async function poll(){
  if(busy||!me())return;busy=true;
  try{
    const {data,error}=await bridge.from('call_signals').select('*').eq('receiver_id',me()).gt('created_at',lastSeen).order('created_at',{ascending:true}).limit(100);
    if(error)throw Error(error.message);
    for(const row of data||[]){if(row.created_at>lastSeen)lastSeen=row.created_at;await receive(row)}
  }catch(e){console.warn('[Markupia calls] signaling poll:',e.message)}finally{busy=false}
}
function begin(){if(timer)return;lastSeen=new Date().toISOString();timer=setInterval(poll,1300);poll()}
function stop(){if(timer)clearInterval(timer);timer=null;end(false)}
export const markupiaCalls={begin,stop,start};
export function setMarkupiaCallUser(fn){getMe=fn}
