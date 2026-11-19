import {createClient} from '@neon/neon-js';
const client=createClient({auth:{url:'https://ep-solitary-silence-b6rps4y5.neonauth.c-2.sa-east-1.aws.neon.tech/neondb/auth'},dataApi:{url:'https://ep-solitary-silence-b6rps4y5.apirest.c-2.sa-east-1.aws.neon.tech/neondb/rest/v1'}});
window.markupiaNeon=client;
const $=id=>document.getElementById(id),status=s=>{$('status').textContent=typeof s==='string'?s:JSON.stringify(s,null,2)};
const colors=['head','torso','leftArm','rightArm','leftLeg','rightLeg'];
const names={head:'Head',torso:'Torso',leftArm:'Left arm',rightArm:'Right arm',leftLeg:'Left leg',rightLeg:'Right leg'};
let profile=null;
async function rpc(name,args){const r=await client.rpc(name,args);if(r.error)throw new Error(r.error.message||JSON.stringify(r.error));return r.data}
async function safe(fn){try{await fn()}catch(e){status('Erro: '+(e?.message||String(e)))}}
function txt(parent,tag,value){const el=document.createElement(tag);el.textContent=String(value??'');parent.append(el);return el}
async function session(){const r=await client.auth.getSession();if(r.error)throw r.error;const logged=!!r.data?.session;$('login').hidden=logged;$('app').hidden=!logged;if(logged)await refresh();else status('Entre com sua conta Neon. Somente contas legadas vinculadas podem usar a loja.');}
async function refresh(){profile=await rpc('markupia_my_profile');if(!profile){$('profile').textContent='Neon account has no linked profile. Automatic linking is disabled for security.';$('daily').disabled=true;$('save-avatar').disabled=true;status('Account not linked.');return}
$('daily').disabled=false;$('save-avatar').disabled=false;
$('profile').textContent=`${profile.username} — ${profile.blox} Blox — ${(profile.owned_items||[]).length} itens — UUID: ${profile.id}`;
const c=$('colors');c.replaceChildren();for(const k of colors){const label=document.createElement('label');txt(label,'span',names[k]);const input=document.createElement('input');input.type='color';input.dataset.color=k;input.value=/^#[0-9a-f]{6}$/i.test(profile.avatar_colors?.[k]||'')?profile.avatar_colors[k]:'#888888';label.append(input);c.append(label)}
const [catalog,notes,users]=await Promise.all([rpc('markupia_catalog_publicado'),rpc('markupia_my_notifications'),rpc('markupia_public_profiles')]);
const list=$('catalog');list.replaceChildren();for(const item of catalog||[]){const card=document.createElement('article');card.className='item';txt(card,'h3',item.name||'Item');txt(card,'p',`${item.price} Blox`);const own=item.user_id===profile.id,owned=(profile.owned_items||[]).includes(item.id);const b=txt(card,'button',owned?'Already owned':own?'Your item':'Buy');b.disabled=own||owned;b.onclick=()=>safe(async()=>{if(!confirm(`Buy ${item.name} por ${item.price} Blox na branch de testes?`))return;const result=await rpc('markupia_buy_item',{item_id_param:item.id});status(result);await refresh()});list.append(card)}
const n=$('notifications');n.replaceChildren();for(const note of notes||[]){const p=document.createElement('p');txt(p,'strong',`${note.title||'Aviso'}: `);p.append(document.createTextNode(note.message||''));n.append(p)}
const u=$('users');u.replaceChildren();for(const person of users||[]){const card=document.createElement('div');card.className='item';txt(card,'strong',person.username||person.display_name||'Jogador');u.append(card)}
status('Profile, store, notifications, and public profiles updated in Neon.');}
$('signin').onclick=()=>safe(async()=>{const r=await client.auth.signIn.email({email:$('email').value.trim(),password:$('password').value});if(r.error)throw r.error;await session()});
$('signout').onclick=()=>safe(async()=>{const r=await client.auth.signOut();if(r.error)throw r.error;await session()});
$('refresh').onclick=()=>safe(refresh);
$('daily').onclick=()=>safe(async()=>{if(!confirm('Resgatar 25 Blox na branch de testes?'))return;status(await rpc('markupia_claim_daily'));await refresh()});
$('save-avatar').onclick=()=>safe(async()=>{const obj={};for(const input of document.querySelectorAll('[data-color]'))obj[input.dataset.color]=input.value;const result=await rpc('markupia_update_my_avatar',{p_colors:obj});status(result);await refresh()});
safe(session);
