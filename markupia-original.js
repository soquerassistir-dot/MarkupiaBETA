(function checkEnvironment() {
  const hostname = window.location.hostname;
  
  if (hostname.includes('netlify.app')) {
    const textNoDeprecated = 'Markupia: <span style="color:#04BFB8">Netlify</span> Edition';
    const textWithDeprecated = 'Markupia: <span style="color:#04BFB8">Netlify</span> Edition<br><span style="color:#e74c3c">(Deprecated)</span>';
    
    document.title = 'Markupia: Netlify Edition';

    const brandEl = document.querySelector('.brand');
    if (brandEl) {
      brandEl.innerHTML = textNoDeprecated;
      brandEl.style.fontSize = '18px'; 
    }

    const heroLogoEl = document.querySelector('.logo-box .logo');
    if (heroLogoEl) {
      heroLogoEl.innerHTML = textWithDeprecated;
      heroLogoEl.style.fontSize = '42px';
      heroLogoEl.style.whiteSpace = 'normal';
      heroLogoEl.style.lineHeight = '1.1'; 
    }

    const appLogoEl = document.querySelector('#logo-btn span');
    if (appLogoEl) {
      appLogoEl.innerHTML = textNoDeprecated;
      appLogoEl.style.fontSize = '14px'; 
    }
  }
})();

const sb = window.markupiaNeonBridge;

const DAILY_BLOX = 25;

const state = {
  user: null, profile: null, privateBirthdate: null, privateBirthdateLoaded: false, currentPage: 'home',
  playerCount: 0, gameCounts: {}, presenceByUser: {},
  presenceChannel: null,
  gamesCache: [], friendsCache: [], incomingCache: [], outgoingCache: [],
  avatarViewers: new Map(),
  currentGameDetail: null,
  blox: 0, ownedItems: new Set(), equipped: {},
  catalogFilter: 'all',
  allStoreItems: [],
  dmConversations: {}, dmLastMessage: {}, dmUnread: {},
  dmActiveFriend: null, dmChannel: null, dmFriendCache: {},
  pendingPurchase: null,
  currentItemDetail: null,
  currentUserProfileId: null,
  tryOnActive: false,
  _itemThumbDisposers: [],
  friendChannel: null,
  _sentMsgIds: new Set(),
  _friendRefreshTimer: null,
  outfits: [], outfitsError: null,
  dmDay: null,
  dmCal: { open: false, friendId: null, year: 0, month: 0, marks: new Set(), loading: false },
};

const DEFAULT_AVATAR={head:'#f5cd30',torso:'#0d69ac',leftArm:'#f5cd30',rightArm:'#f5cd30',leftLeg:'#4b974b',rightLeg:'#4b974b'};

const DEFAULT_FACE = {
  id: 'default_face',
  name: 'Default Face',
  category: 'face',
  texture_url: null,
  price: 0,
  is_default: true,
  user_id: null,
  author_name: 'Markupia',
  is_published: true,
  is_public: true
};

const ATTACH_SLOTS = ['Head', 'Torso', 'Back', 'LeftArm', 'RightArm', 'LeftLeg', 'RightLeg'];
const FACE_SLOT = 'face';

function $(id){return document.getElementById(id)}
function $$(s){return document.querySelectorAll(s)}
function esc(s){return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c])}
function fmtDate(d){if(!d)return '-';try{return new Date(d).toLocaleDateString('en-US',{year:'numeric',month:'short',day:'numeric'})}catch{return '-'}}
function fmtTime(d){if(!d)return '';try{return new Date(d).toLocaleTimeString('en-US',{hour:'2-digit',minute:'2-digit'})}catch{return ''}}
function fmtAgo(d){if(!d)return '';const s=Math.floor((Date.now()-new Date(d).getTime())/1000);if(s<60)return 'now';if(s<3600)return Math.floor(s/60)+'m';if(s<86400)return Math.floor(s/3600)+'h';if(s<604800)return Math.floor(s/86400)+'d';return fmtDate(d)}
function showToast(msg,type=''){const t=$('toast');t.textContent=msg;t.className='show '+type;clearTimeout(t._timer);t._timer=setTimeout(()=>{t.className=''},2600)}

function sanitizeNum(v, def, min, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.max(min, Math.min(max, n));
}
function sanitizeScale(v, def=1, min=0.01, max=50) {
  const n = Number(v);
  if (!Number.isFinite(n) || n === 0) return def;
  return Math.max(min, Math.min(max, Math.abs(n)));
}
function sanitizeDeg(v, def=0) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.max(-3600, Math.min(3600, n));
}
function safeColor(v, def='#888888') {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(v.trim())) return v.trim();
  return def;
}

function normalizeAvatarColors(a){
  if(!a)return Object.assign({},DEFAULT_AVATAR);
  if(a.arms&&!a.leftArm){return{head:a.head||DEFAULT_AVATAR.head,torso:a.torso||DEFAULT_AVATAR.torso,leftArm:a.arms,rightArm:a.arms,leftLeg:a.legs||DEFAULT_AVATAR.leftLeg,rightLeg:a.legs||DEFAULT_AVATAR.rightLeg}}
  return{head:a.head||DEFAULT_AVATAR.head,torso:a.torso||DEFAULT_AVATAR.torso,leftArm:a.leftArm||DEFAULT_AVATAR.leftArm,rightArm:a.rightArm||DEFAULT_AVATAR.rightArm,leftLeg:a.leftLeg||DEFAULT_AVATAR.leftLeg,rightLeg:a.rightLeg||DEFAULT_AVATAR.rightLeg};
}
function admBadge(cls){return '<span class="adm-badge'+(cls?' '+cls:'')+'">ADM</span>'}
function cssUrlSafe(url){return String(url).replace(/["\\\n\r]/g, ch => ({'"':'%22','\\':'%5C','\n':'','\r':''})[ch] || ch);}

const CL_ATLAS_LAYOUT = [
  { col: 1, row: 1 },
  { col: 0, row: 1 },
  { col: 0, row: 0 },
  { col: 1, row: 0 },
  { col: 0, row: 2 },
  { col: 1, row: 2 },
];

function applyClothingAtlasUV(geo){
  const uv = geo.attributes.uv;
  if (!uv) return;
  const cols = 2, rows = 3;
  for (let f = 0; f < 6; f++) {
    const base = f * 4;
    const { col, row } = CL_ATLAS_LAYOUT[f];
    const u0 = col / cols, u1 = (col + 1) / cols;
    const v0 = (2 - row) / rows, v1 = (3 - row) / rows;
    for (let i = 0; i < 4; i++) {
      const origU = uv.getX(base + i);
      const origV = uv.getY(base + i);
      uv.setXY(base + i, origU < 0.5 ? u0 : u1, origV < 0.5 ? v0 : v1);
    }
  }
  uv.needsUpdate = true;
}

function faceSlotsFor(shape, g) {
  const c = g.children;
  const T = (mesh, i) => ({ mesh, i });
  const BOX = [['right', 'Right'], ['left', 'Left'], ['top', 'Top'], ['bottom', 'Bottom'], ['front', 'Front'], ['back', 'Back']];
  const box = (m, pre) => BOX.map(([n], i) => ({ id: pre + n, targets: [T(m, i)] }));
  const cyl = (m, pre) => [
    { id: pre + 'side', targets: [T(m, 0)] },
    { id: pre + 'top', targets: [T(m, 1)] },
    { id: pre + 'bottom', targets: [T(m, 2)] }
  ];
  switch (shape) {
    case 'sphere': case 'torus': case 'cape':
      return [{ id: 'surface', targets: [T(c[0], 0)] }];
    case 'cylinder': return cyl(c[0], '');
    case 'cone': return [{ id: 'side', targets: [T(c[0], 0)] }, { id: 'bottom', targets: [T(c[0], 1)] }];
    case 'hat_top': return [...cyl(c[0], 'crown_'), ...cyl(c[1], 'brim_')];
    case 'cap': return [
      { id: 'dome', targets: [T(c[0], 0)] },
      { id: 'visor', targets: [0, 1, 2, 3, 4, 5].map(i => T(c[1], i)) }
    ];
    case 'crown': return [
      ...cyl(c[0], 'band_'),
      { id: 'spikes', targets: c.slice(1, 7).flatMap(m => [T(m, 0), T(m, 1)]) }
    ];
    case 'glasses': return [
      { id: 'lens_front', targets: [T(c[0], 4), T(c[1], 4)] },
      { id: 'lens_back', targets: [T(c[0], 5), T(c[1], 5)] }
    ];
    default: return box(c[0], '');
  }
}

function ensureMultiMaterial(root) {
  root.traverse(o => {
    if (o.isMesh && o.geometry && o.geometry.groups.length > 1 && !Array.isArray(o.material)) {
      const base = o.material;
      o.material = o.geometry.groups.map(() => base.clone());
    }
  });
}

const __faceTexCache = new Map();
function loadFaceTexture(THREE, url) {
  if (!url || !/^https?:\/\//i.test(url)) return Promise.resolve(null);
  if (__faceTexCache.has(url)) return __faceTexCache.get(url);
  const p = new Promise(resolve => {
    const l = new THREE.TextureLoader();
    l.setCrossOrigin('anonymous');
    l.load(url, t => { t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; resolve(t); },
      undefined, () => { __faceTexCache.delete(url); resolve(null); });
  });
  __faceTexCache.set(url, p);
  return p;
}

async function applyShapeFaces(THREE, shape, g, faces) {
  ensureMultiMaterial(g);
  if (!faces || typeof faces !== 'object') return g;
  let slots;
  try { slots = faceSlotsFor(shape, g); } catch { return g; }
  await Promise.all(slots.map(async (s) => {
    const f = faces[s.id];
    if (!f || typeof f.url !== 'string') return;
    const base = await loadFaceTexture(THREE, f.url);
    if (!base) return;
    const rot = Number(f.rot) || 0;
    for (const t of s.targets) {
      if (!t.mesh) continue;
      const mats = Array.isArray(t.mesh.material) ? t.mesh.material : [t.mesh.material];
      const m = mats[t.i];
      if (!m) continue;
      const tex = base.clone();
      tex.center.set(0.5, 0.5);
      tex.rotation = THREE.MathUtils.degToRad(rot);
      if (f.flip) tex.repeat.x = -1;
      tex.needsUpdate = true;
      m.map = tex;
      m.color.set(0xffffff);
      m.alphaTest = 0.5;
      m.needsUpdate = true;
    }
  }));
  return g;
}

function buildShapeMesh(THREE, shape, color){
  const mat = new THREE.MeshStandardMaterial({ color: new THREE.Color(safeColor(color)), roughness: 0.55, metalness: 0.05 });
  const g = new THREE.Group();
  switch (shape) {
    case 'box': g.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat)); break;
    case 'sphere': g.add(new THREE.Mesh(new THREE.SphereGeometry(0.6, 24, 16), mat)); break;
    case 'cylinder': g.add(new THREE.Mesh(new THREE.CylinderGeometry(0.5, 0.5, 1, 24), mat)); break;
    case 'cone': g.add(new THREE.Mesh(new THREE.ConeGeometry(0.55, 1.1, 20), mat)); break;
    case 'torus': g.add(new THREE.Mesh(new THREE.TorusGeometry(0.5, 0.2, 12, 24), mat)); break;
    case 'hat_top': {
      const b = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.6, 1.3, 16), mat); b.position.y = 0.75; g.add(b);
      const br = new THREE.Mesh(new THREE.CylinderGeometry(1.05, 1.05, 0.1, 16), mat); br.position.y = 0.1; g.add(br);
      break;
    }
    case 'cap': {
      g.add(new THREE.Mesh(new THREE.SphereGeometry(0.78, 20, 12, 0, Math.PI*2, 0, Math.PI/2), mat));
      const bl = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.1, 0.72), mat); bl.position.set(0, -0.02, -0.55); g.add(bl);
      break;
    }
    case 'crown': {
      const base = new THREE.Mesh(new THREE.CylinderGeometry(0.72, 0.72, 0.45, 20), mat); base.position.y = 0.22; g.add(base);
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        const sp = new THREE.Mesh(new THREE.ConeGeometry(0.15, 0.55, 8), mat);
        sp.position.set(Math.cos(a) * 0.6, 0.72, Math.sin(a) * 0.6); g.add(sp);
      }
      break;
    }
    case 'glasses': {
      const m = new THREE.MeshStandardMaterial({ color: new THREE.Color(safeColor(color, '#333333')), roughness: .3, metalness: .4 });
      const lL = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.3, 0.06), m); lL.position.set(-0.35, 0, 0); g.add(lL);
      const rL = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.3, 0.06), m); rL.position.set(0.35, 0, 0); g.add(rL);
      const bg = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.06, 0.06), m); g.add(bg);
      break;
    }
    case 'cape': {
      const plane = new THREE.Mesh(new THREE.PlaneGeometry(1.6, 2.4),
        new THREE.MeshStandardMaterial({ color: new THREE.Color(safeColor(color, '#cc0000')), roughness: .85, side: THREE.DoubleSide }));
      plane.position.set(0, 1.2, 0); g.add(plane);
      break;
    }
    default: g.add(new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat));
  }
  g.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  return g;
}

async function buildAccessoryGroup(THREE, item, GLTFLoader) {
  const group = new THREE.Group();
  if (!item) return group;
  if (['shirt','tshirt','pants','face'].includes(item.category)) return group;

  let parts = item.parts;
  if (typeof parts === 'string') { try { parts = JSON.parse(parts); } catch { parts = null; } }
  if (!Array.isArray(parts) || !parts.length) {
    if (item.shape || item.model_url) {
      parts = [{
        shape: item.shape,
        color: item.color,
        model_url: item.model_url,
        position: { x: 0, y: 0, z: 0 },
        rotation: { x: 0, y: 0, z: 0 },
        scale: 1
      }];
    } else {
      parts = [];
    }
  }

  for (const p of parts) {
    if (!p || typeof p !== 'object') continue;
    let partGroup = null;

    if (p.model_url) {
      try {
        const loader = new GLTFLoader();
        const gltf = await new Promise((res, rej) => { loader.load(p.model_url, res, undefined, rej); });
        const model = gltf.scene || gltf.scenes[0];
        if (model) {
          model.updateMatrixWorld(true);
          const box = new THREE.Box3().setFromObject(model);
          const size = box.getSize(new THREE.Vector3());
          const maxDim = Math.max(size.x, size.y, size.z);
          if (Number.isFinite(maxDim) && maxDim > 1e-4) {
            model.scale.multiplyScalar(1.5 / maxDim);
          }
          model.updateMatrixWorld(true);
          const box2 = new THREE.Box3().setFromObject(model);
          const center = box2.getCenter(new THREE.Vector3());
          if (Number.isFinite(center.x) && Number.isFinite(center.y) && Number.isFinite(center.z)) {
            model.position.sub(center);
          }
          if (p.color) {
            const col = safeColor(p.color);
            model.traverse(o => {
              if (o.isMesh && o.material && o.material.color && !o.material.map) {
                if (Array.isArray(o.material)) o.material.forEach(m => m.color?.set(col));
                else o.material.color.set(col);
              }
            });
          }
          model.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
          partGroup = new THREE.Group();
          partGroup.add(model);
        }
      } catch (e) {
        console.warn('[thumb] GLTF load falhou, usando shape', p.model_url, e);
      }
    }

    if (!partGroup) {
      const shapeName = p.shape || 'box';
      partGroup = buildShapeMesh(THREE, shapeName, p.color);
      await applyShapeFaces(THREE, shapeName, partGroup, p.faces);
    }

    const sBase = sanitizeScale(p.scale, 1, 0.01, 50);
    const sx = p.scale_x != null ? sanitizeScale(p.scale_x, sBase, 0.01, 50) : sBase;
    const sy = p.scale_y != null ? sanitizeScale(p.scale_y, sBase, 0.01, 50) : sBase;
    const sz = p.scale_z != null ? sanitizeScale(p.scale_z, sBase, 0.01, 50) : sBase;

    partGroup.position.set(
      sanitizeNum(p.position?.x, 0, -50, 50),
      sanitizeNum(p.position?.y, 0, -50, 50),
      sanitizeNum(p.position?.z, 0, -50, 50)
    );
    partGroup.rotation.set(
      THREE.MathUtils.degToRad(sanitizeDeg(p.rotation?.x)),
      THREE.MathUtils.degToRad(sanitizeDeg(p.rotation?.y)),
      THREE.MathUtils.degToRad(sanitizeDeg(p.rotation?.z))
    );
    partGroup.scale.set(sx, sy, sz);
    group.add(partGroup);
  }

  return group;
}

function getClothingAtlasForPart(item, partName) {
  if (!item) return null;
  const parts = item.parts;
  if (Array.isArray(parts)) {
    const hit = parts.find(p => (p.part || '').toLowerCase() === partName.toLowerCase());
    if (hit) return hit.atlas_url || hit.texture_url || null;
  } else if (parts && typeof parts === 'object') {
    const v = parts[partName];
    if (typeof v === 'string') return v;
    if (v && typeof v === 'object') return v.atlas_url || v.texture_url || null;
  }
  return item.texture_url || null;
}

function mapAttachToSlot(attach){
  switch(attach){
    case 'Head': return 'Head';
    case 'Torso': return 'Torso';
    case 'Back': return 'Back';
    case 'LeftArm': return 'LeftArm';
    case 'RightArm': return 'RightArm';
    case 'LeftLeg': return 'LeftLeg';
    case 'RightLeg': return 'RightLeg';
    default: return 'Head';
  }
}

function isAttachmentSlot(slot){ return ATTACH_SLOTS.includes(slot); }

function slotForItem(item) {
  if (['shirt','tshirt','pants'].includes(item.category)) return item.category;
  if (item.category === 'face') return FACE_SLOT;
  return mapAttachToSlot(item.attach_part);
}

function getStoreItem(id) {
  if (id === 'default_face') return DEFAULT_FACE;
  return state.allStoreItems.find(i => i.id === id) || null;
}

function isOwned(itemId) {
  if (itemId === 'default_face') return true;
  if (state.ownedItems.has(itemId)) return true;
  const item = getStoreItem(itemId);
  return !!(item && state.user && item.user_id === state.user.id);
}

function isEquipped(itemId) {
  for (const slot in state.equipped) {
    const v = state.equipped[slot];
    if (Array.isArray(v)) { if (v.includes(itemId)) return true; }
    else if (v === itemId) return true;
  }
  return false;
}

function migrateEquipped(raw) {
  const out = {
    Head: [], Torso: [], Back: [],
    LeftArm: [], RightArm: [], LeftLeg: [], RightLeg: [],
    face: 'default_face',
    shirt: null, tshirt: null, pants: null
  };
  if (!raw || typeof raw !== 'object') return out;

  const legacyMap = {
    hat: 'Head', torso_acc: 'Torso', cape: 'Back',
    leftarm_acc: 'LeftArm', rightarm_acc: 'RightArm',
    leftleg_acc: 'LeftLeg', rightleg_acc: 'RightLeg',
    acc: 'Head'
  };

  for (const key of Object.keys(raw)) {
    const val = raw[key];
    if (!val) continue;

    if (key === 'face') {
      out.face = (typeof val === 'string' && val) ? val : 'default_face';
    } else if (['shirt', 'tshirt', 'pants'].includes(key)) {
      out[key] = typeof val === 'string' ? val : null;
    } else if (legacyMap[key]) {
      const target = legacyMap[key];
      if (typeof val === 'string') out[target].push(val);
      else if (Array.isArray(val)) out[target] = out[target].concat(val.filter(x => typeof x === 'string'));
    } else if (ATTACH_SLOTS.includes(key)) {
      if (typeof val === 'string') out[key].push(val);
      else if (Array.isArray(val)) out[key] = out[key].concat(val.filter(x => typeof x === 'string'));
    }
  }

  if (!out.face) out.face = 'default_face';
  for (const slot of ATTACH_SLOTS) out[slot] = [...new Set(out[slot])];
  return out;
}

async function mountAvatar3D(container, colors, opts={}) {
  if (!container) return null;
  const generation = (container._markupiaViewerGeneration || 0) + 1;
  container._markupiaViewerGeneration = generation;
  const prev = state.avatarViewers.get(container);
  if (prev) { try { prev.dispose(); } catch(e){} state.avatarViewers.delete(container); }
  const THREE = await import('three');
  const GLTFLoader = (await import('three/addons/loaders/GLTFLoader.js')).GLTFLoader;

  if (container._markupiaViewerGeneration !== generation || !container.isConnected) return null;
  container.innerHTML = '';
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'width:100%;height:100%;display:block';
  if (opts.interactive) canvas.style.cursor = 'grab';
  container.appendChild(canvas);

  // Prevent WebView2/Chromium from discarding arbitrary WebGL contexts.
  const MAX_AVATAR_CONTEXTS = 6;
  while (state.avatarViewers.size >= MAX_AVATAR_CONTEXTS) {
    const [oldElement, oldViewer] = state.avatarViewers.entries().next().value;
    try { oldViewer.dispose(); } catch (e) { console.warn('[Markupia] Avatar cleanup:', e); }
    state.avatarViewers.delete(oldElement);
    if (oldElement?.isConnected) {
      oldElement.style.backgroundColor = oldElement.style.backgroundColor || '#a7d9ef';
      oldElement.dataset.viewerSuspended = 'true';
    }
  }
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  let contextLost = false;
  const onContextLost = e => { e.preventDefault(); contextLost = true; };
  const onContextRestored = () => { contextLost = false; renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2)); resize(); };
  canvas.addEventListener('webglcontextlost', onContextLost);
  canvas.addEventListener('webglcontextrestored', onContextRestored);
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 100);
  camera.position.set(0, 0.4, 12);
  camera.lookAt(0, 0.4, 0);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x404050, 1));
  const dl1 = new THREE.DirectionalLight(0xffffff, 0.9); dl1.position.set(5, 8, 6); scene.add(dl1);
  const dl2 = new THREE.DirectionalLight(0xffffff, 0.35); dl2.position.set(-6, 5, -4); scene.add(dl2);

  const baseColors = normalizeAvatarColors(colors);
  const c = Object.assign({}, baseColors);
  const equipped = opts.equipped || state.equipped || {};

  async function compositeClothingTexture(url, baseColorCss) {
    if (!url) return null;
    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = 512;
          canvas.height = 512;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = baseColorCss || '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          const tex = new THREE.CanvasTexture(canvas);
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.minFilter = THREE.LinearFilter;
          tex.magFilter = THREE.LinearFilter;
          tex.generateMipmaps = false;
          resolve(tex);
        } catch (e) {
          console.warn('Clothing composite failed (CORS?)', e);
          resolve(null);
        }
      };
      img.onerror = () => {
        console.warn('Clothing image load failed:', url);
        resolve(null);
      };
      img.src = url;
    });
  }

  async function compositeFaceTexture(faceUrl, headColorCss) {
    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = 256;
          canvas.height = 256;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = headColorCss || '#f5cd30';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          const tex = new THREE.CanvasTexture(canvas);
          tex.colorSpace = THREE.SRGBColorSpace;
          tex.minFilter = THREE.LinearFilter;
          tex.magFilter = THREE.LinearFilter;
          tex.generateMipmaps = false;
          resolve(tex);
        } catch (e) {
          console.warn('Face composite failed (CORS?)', e);
          resolve(null);
        }
      };
      img.onerror = () => {
        console.warn('Face image load failed:', faceUrl);
        resolve(null);
      };
      img.src = faceUrl;
    });
  }

  const hex = (s) => typeof s === 'number' ? s : parseInt(String(s).replace('#',''), 16);

  const geoLeg = new THREE.BoxGeometry(1, 2, 1); applyClothingAtlasUV(geoLeg);
  const geoArm = new THREE.BoxGeometry(1, 2, 1); applyClothingAtlasUV(geoArm);
  const geoTorso = new THREE.BoxGeometry(2, 2, 1); applyClothingAtlasUV(geoTorso);
  const geoHead = new THREE.BoxGeometry(1.25, 1.25, 1.25);

  function matFor(hexColor, texture) {
    const m = new THREE.MeshStandardMaterial({ color: hexColor, roughness: 0.75 });
    if (texture) {
      m.map = texture;
      m.color.set('#ffffff');
      m.needsUpdate = true;
    }
    return m;
  }

  const shirtId = equipped.shirt;
  const tshirtId = equipped.tshirt;
  const pantsId = equipped.pants;
  const shirtItem  = shirtId  ? state.allStoreItems.find(i => i.id === shirtId)  : null;
  const tshirtItem = tshirtId ? state.allStoreItems.find(i => i.id === tshirtId) : null;
  const pantsItem  = pantsId  ? state.allStoreItems.find(i => i.id === pantsId)  : null;

  let torsoTex = null, armLTex = null, armRTex = null, legLTex = null, legRTex = null;

  if (tshirtItem) {
    torsoTex = await compositeClothingTexture(getClothingAtlasForPart(tshirtItem, 'torso'), c.torso);
  } else if (shirtItem) {
    torsoTex = await compositeClothingTexture(getClothingAtlasForPart(shirtItem, 'torso'), c.torso);
    armLTex = await compositeClothingTexture(getClothingAtlasForPart(shirtItem, 'leftArm'), c.leftArm);
    armRTex = await compositeClothingTexture(getClothingAtlasForPart(shirtItem, 'rightArm'), c.rightArm);
  }

  if (pantsItem) {
    legLTex = await compositeClothingTexture(getClothingAtlasForPart(pantsItem, 'leftLeg'), c.leftLeg);
    legRTex = await compositeClothingTexture(getClothingAtlasForPart(pantsItem, 'rightLeg'), c.rightLeg);
  }

  const faceId = equipped.face;
  const faceItem = (faceId && faceId !== 'default_face')
    ? state.allStoreItems.find(i => i.id === faceId)
    : null;
  let faceCompositeTex = null;
  if (faceItem && faceItem.texture_url) {
    faceCompositeTex = await compositeFaceTexture(faceItem.texture_url, c.head);
  }

  const matLegL = matFor(hex(c.leftLeg), legLTex);
  const matLegR = matFor(hex(c.rightLeg), legRTex);
  const matTorso = matFor(hex(c.torso), torsoTex);
  const matArmL = matFor(hex(c.leftArm), armLTex);
  const matArmR = matFor(hex(c.rightArm), armRTex);
  const matHead = new THREE.MeshStandardMaterial({ color: hex(c.head), roughness: 0.7 });

  let matFace;
  let faceTex = null;
  if (faceCompositeTex) {
    matFace = new THREE.MeshStandardMaterial({ map: faceCompositeTex, roughness: 0.7 });
  } else {
    const fc = document.createElement('canvas'); fc.width = fc.height = 128;
    const fx = fc.getContext('2d');
    fx.fillStyle = c.head; fx.fillRect(0, 0, 128, 128);
    fx.fillStyle = '#1a1a1a';
    fx.beginPath(); fx.ellipse(44, 52, 8, 11, 0, 0, Math.PI*2); fx.fill();
    fx.beginPath(); fx.ellipse(84, 52, 8, 11, 0, 0, Math.PI*2); fx.fill();
    fx.strokeStyle = '#1a1a1a'; fx.lineWidth = 7; fx.lineCap = 'round';
    fx.beginPath(); fx.arc(64, 60, 28, 0.14*Math.PI, 0.86*Math.PI); fx.stroke();
    faceTex = new THREE.CanvasTexture(fc);
    faceTex.colorSpace = THREE.SRGBColorSpace;
    matFace = new THREE.MeshStandardMaterial({ map: faceTex, roughness: 0.7 });
  }

  const group = new THREE.Group();
  const legL = new THREE.Mesh(geoLeg, matLegL); legL.position.set(-0.5, 1, 0); group.add(legL);
  const legR = new THREE.Mesh(geoLeg, matLegR); legR.position.set(0.5, 1, 0); group.add(legR);
  const torso = new THREE.Mesh(geoTorso, matTorso); torso.position.set(0, 3, 0); group.add(torso);
  const armL = new THREE.Mesh(geoArm, matArmL); armL.position.set(-1.5, 3, 0); group.add(armL);
  const armR = new THREE.Mesh(geoArm, matArmR); armR.position.set(1.5, 3, 0); group.add(armR);
  const head = new THREE.Mesh(geoHead, [matHead, matHead, matHead, matHead, matFace, matHead]);
  head.position.set(0, 4.625, 0); group.add(head);

  function getPart(name) {
    switch (name) {
      case 'Head': return head;
      case 'Torso': return torso;
      case 'LeftArm': return armL;
      case 'RightArm': return armR;
      case 'LeftLeg': return legL;
      case 'RightLeg': return legR;
      case 'Back': return torso;
      default: return head;
    }
  }

  for (const slot of ATTACH_SLOTS) {
    const raw = equipped[slot];
    const ids = Array.isArray(raw) ? raw : (raw ? [raw] : []);
    for (const itemId of ids) {
      if (!itemId) continue;
      const item = state.allStoreItems.find(i => i.id === itemId);
      if (!item) continue;
      if (['shirt', 'tshirt', 'pants', 'face'].includes(item.category)) continue;
      try {
        const accGroup = await buildAccessoryGroup(THREE, item, GLTFLoader);
        if (!accGroup.children.length) continue;

        accGroup.position.set(
          sanitizeNum(item.offset_x, 0, -50, 50),
          sanitizeNum(item.offset_y, 0, -50, 50),
          sanitizeNum(item.offset_z, 0, -50, 50)
        );
        accGroup.rotation.set(
          THREE.MathUtils.degToRad(sanitizeDeg(item.rot_x)),
          THREE.MathUtils.degToRad(sanitizeDeg(item.rot_y)),
          THREE.MathUtils.degToRad(sanitizeDeg(item.rot_z))
        );
        const gs = sanitizeScale(item.scale, 1, 0.05, 20);
        const gsx = item.scale_x != null ? sanitizeScale(item.scale_x, gs, 0.05, 20) : gs;
        const gsy = item.scale_y != null ? sanitizeScale(item.scale_y, gs, 0.05, 20) : gs;
        const gsz = item.scale_z != null ? sanitizeScale(item.scale_z, gs, 0.05, 20) : gs;
        accGroup.scale.set(gsx, gsy, gsz);

        const parent = getPart(item.attach_part || slot);
        if (parent) parent.add(accGroup);
      } catch (e) {
        console.warn('Failed to add accessory', itemId, e);
      }
    }
  }

  if (container._markupiaViewerGeneration !== generation || !container.isConnected) {
    renderer.dispose();
    renderer.forceContextLoss();
    canvas.remove();
    return null;
  }
  group.position.y = -2.625;
  scene.add(group);

  const resize = () => {
    const r = container.getBoundingClientRect();
    if (!r.width || !r.height) return;
    renderer.setSize(r.width, r.height, false);
    camera.aspect = r.width / r.height;
    camera.updateProjectionMatrix();
  };
  const ro = new ResizeObserver(resize);
  ro.observe(container); resize();
  setTimeout(resize, 60);

  let rotY = opts.initialRotation || 0, targetRotY = rotY, dragging = false, lastX = 0;
  const onDown = (e) => { if (!opts.interactive) return; dragging = true; lastX = e.clientX; canvas.style.cursor = 'grabbing'; e.preventDefault(); };
  const onMove = (e) => { if (!dragging) return; const dx = e.clientX - lastX; lastX = e.clientX; targetRotY += dx * 0.012; };
  const onUp = () => { if (!opts.interactive) return; dragging = false; canvas.style.cursor = 'grab'; };
  canvas.addEventListener('pointerdown', onDown);
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);

  let alive = true, raf = 0;
  const tick = () => {
    if (!alive) return;
    if (!container.isConnected || container._markupiaViewerGeneration !== generation) {
      inst.dispose();
      if (state.avatarViewers.get(container) === inst) state.avatarViewers.delete(container);
      return;
    }
    raf = requestAnimationFrame(tick);
    if (document.hidden || !container.getClientRects().length) return;
    if (opts.autoRotate && !dragging) targetRotY += 0.006;
    rotY += (targetRotY - rotY) * 0.18;
    group.rotation.y = rotY;
    if (!contextLost) renderer.render(scene, camera);
  };
  tick();

  const inst = {
    dispose() {
      alive = false;
      cancelAnimationFrame(raf);
      ro.disconnect();
      canvas.removeEventListener('webglcontextlost', onContextLost);
      canvas.removeEventListener('webglcontextrestored', onContextRestored);
      canvas.removeEventListener('pointerdown', onDown);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      try { renderer.forceContextLoss(); } catch (e) {}
      renderer.dispose();
      geoLeg.dispose(); geoArm.dispose(); geoTorso.dispose(); geoHead.dispose();
      const materials = new Set();
      const textures = new Set();
      group.traverse(obj => {
        if (!obj.isMesh) return;
        for (const mat of (Array.isArray(obj.material) ? obj.material : [obj.material])) {
          if (!mat || materials.has(mat)) continue;
          materials.add(mat);
          for (const key of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'alphaMap']) {
            if (mat[key]) textures.add(mat[key]);
          }
          mat.dispose();
        }
      });
      for (const tex of textures) tex.dispose();
      if (faceTex) faceTex.dispose();
      if (state.avatarViewers.get(container) === inst) state.avatarViewers.delete(container);
      try { canvas.remove(); } catch (e) {}
    }
  };
  state.avatarViewers.set(container, inst);
  return inst;
}

const _avatarViewerSweep = setInterval(() => {
  for (const [element, viewer] of state.avatarViewers) {
    if (!element.isConnected) {
      try { viewer.dispose(); } catch (e) {}
      state.avatarViewers.delete(element);
    }
  }
}, 5000);
window.addEventListener('pagehide', () => {
  clearInterval(_avatarViewerSweep);
  for (const viewer of state.avatarViewers.values()) {
    try { viewer.dispose(); } catch (e) {}
  }
  state.avatarViewers.clear();
});

function refreshAllAvatars(){
  if (!state.profile) return;
  mountAvatar3D($('header-avatar'), state.profile.avatar_colors, { autoRotate: true, equipped: state.equipped });
  const hv = $('home-welcome-avatar');
  if (hv) mountAvatar3D(hv, state.profile.avatar_colors, { autoRotate: true, interactive: true, equipped: state.equipped });
  const pv = $('profile-avatar-3d');
  if (pv && state.currentPage === 'profile') mountAvatar3D(pv, state.profile.avatar_colors, { autoRotate: true, interactive: true, equipped: state.equipped });
  const ev = $('edit-avatar-3d');
  if (ev && state.currentPage === 'avatar') {
    const c = getEditorColors();
    mountAvatar3D(ev, c, { interactive: true, autoRotate: false, equipped: state.equipped });
  }
}

function setBlox(n){
  state.blox = Math.max(0, Math.floor(n));
  $('blox-count').textContent = state.blox;
  const pb = $('profile-blox'); if (pb) pb.textContent = state.blox;
  const hb = $('home-blox-stat'); if (hb) hb.textContent = state.blox;
}

async function persistItems(){
  if (!state.user) return;
  try {
    await sb.from('profiles').update({
      equipped_items: state.equipped,
    }).eq('id', state.user.id);
  } catch (e) { console.warn('persistItems failed', e); }
}

async function tryClaimDaily() {
  try {
    const { data, error } = await sb.rpc('claim_daily_blox');
    if (error) { console.warn('Daily RPC error', error); return null; }
    return data;
  } catch (e) { console.warn(e); return null; }
}

async function handleDailyOnLogin() {
  const result = await tryClaimDaily();
  if (!result) return;
  if (result.success) {
    state.blox = result.blox;
    if (state.profile) { state.profile.blox = result.blox; state.profile.daily_streak = result.streak; }
    setBlox(state.blox);
    const ps = $('profile-streak'); if (ps) ps.textContent = result.streak;
    showToast('Daily reward: +' + result.amount + ' Blox (streak ' + result.streak + ')', 'success');
  } else if (result.error === 'already_claimed') {
    state.blox = result.blox;
    if (state.profile) { state.profile.blox = result.blox; state.profile.daily_streak = result.streak; }
    setBlox(state.blox);
    const ps = $('profile-streak'); if (ps) ps.textContent = result.streak || 0;
  }
  updateBloxButton();
}

function updateBloxButton() {
  const btn = $('header-blox');
  if (!btn) return;
  btn.classList.remove('claimable');
  btn.title = 'Click to claim daily Blox or view Catalog';
}

function openPurchaseModal(itemId) {
  const item = getStoreItem(itemId);
  if (!item) return;
  if (item.id === 'default_face') return;
  if (item.user_id === state.user.id) return;
  if (isOwned(itemId)) { showToast('You already own this'); return; }
  const price = Number(item.price || 0);
  const remaining = state.blox - price;
  if (remaining < 0) { showToast('Not enough Blox!', 'error'); return; }
  state.pendingPurchase = { itemId, autoEquip: false };
  $('purchase-name').textContent = item.name || 'Item';
  $('purchase-type').textContent = String(item.category || 'accessory').toUpperCase();
  $('purchase-price').textContent = price + ' Blox';
  $('purchase-current').textContent = state.blox + ' Blox';
  $('purchase-remaining').textContent = remaining + ' Blox';
  $('purchase-auto-equip').checked = false;
  const thumb = $('purchase-thumb'); thumb.innerHTML = '';
  mountItemThumb(thumb, item);
  $('purchase-modal').classList.add('show');
}

function closePurchaseModal() {
  $('purchase-modal').classList.remove('show');
  state.pendingPurchase = null;
}

async function confirmPurchase() {
  const pending = state.pendingPurchase;
  if (!pending) return;
  const item = getStoreItem(pending.itemId);
  if (!item) return closePurchaseModal();

  const autoEquip = $('purchase-auto-equip').checked;
  const btn = $('purchase-confirm');
  btn.disabled = true;
  btn.textContent = 'Processing...';

  try {
    const { data, error } = await sb.rpc('buy_item', { item_id_param: item.id });

    if (error) throw error;

    if (!data || !data.success) {
      const errMap = {
        not_authenticated: 'You are not logged in',
        item_not_found: 'Item not found',
        item_not_published: 'Item is no longer for sale',
        cannot_buy_own_item: "You can't buy your own item",
        already_owned: 'You already own this item',
        not_enough_blox: 'Not enough Blox!',
        profile_not_found: 'Profile not found',
      };
      const msg = errMap[data && data.error] || 'Purchase failed';
      showToast(msg, 'error');
      closePurchaseModal();
      return;
    }

    state.blox = Number(data.new_balance);
    setBlox(state.blox);

    const ownedArr = Array.isArray(data.owned_items) ? data.owned_items : [];
    state.ownedItems = new Set(ownedArr);

    if (autoEquip) {
      const slot = slotForItem(item);
      if (isAttachmentSlot(slot)) {
        if (!Array.isArray(state.equipped[slot])) state.equipped[slot] = [];
        if (!state.equipped[slot].includes(item.id)) state.equipped[slot].push(item.id);
      } else if (slot === FACE_SLOT) {
        state.equipped.face = item.id;
      } else {
        state.equipped[slot] = item.id;
      }
      try {
        await sb.from('profiles').update({
          equipped_items: state.equipped
        }).eq('id', state.user.id);
      } catch (e) { console.warn('persistEquipped failed', e); }
    }

    closePurchaseModal();
    showToast(
      autoEquip ? 'Purchased and equipped: ' + item.name : 'Purchased: ' + item.name,
      'success'
    );

    renderCatalog();
    renderOwnedItems();
    renderEquippedList();
    refreshAllAvatars();
    renderDMFriendList();

    if (state.currentPage === 'itemdetail' && state.currentItemDetail && state.currentItemDetail.id === item.id) {
      renderItemDetail();
    }
  } catch (e) {
    console.error(e);
    showToast('Purchase failed: ' + (e.message || 'unknown error'), 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Confirm Purchase';
  }
}

async function equipItem(itemId){
  const item = getStoreItem(itemId);
  if (!item) return;
  if (!isOwned(itemId)) { showToast('You do not own this', 'error'); return; }
  const slot = slotForItem(item);

  if (isAttachmentSlot(slot)) {
    if (!Array.isArray(state.equipped[slot])) state.equipped[slot] = [];
    const arr = state.equipped[slot];
    const idx = arr.indexOf(itemId);
    if (idx >= 0) {
      arr.splice(idx, 1);
      showToast('Unequipped: ' + item.name);
    } else {
      arr.push(itemId);
      showToast('Equipped: ' + item.name, 'success');
    }
  } else if (slot === FACE_SLOT) {
    if (itemId === 'default_face') {
      showToast('The default face is always worn');
      return;
    }
    if (state.equipped.face === itemId) {
      state.equipped.face = 'default_face';
      showToast('Reverted to Default Face');
    } else {
      state.equipped.face = itemId;
      showToast('Equipped: ' + item.name, 'success');
    }
  } else {
    const current = state.equipped[slot];
    if (current === itemId) {
      state.equipped[slot] = null;
      showToast('Unequipped: ' + item.name);
    } else {
      state.equipped[slot] = itemId;
      showToast('Equipped: ' + item.name, 'success');
    }
  }

  await persistItems();
  renderOwnedItems();
  renderEquippedList();
  refreshAllAvatars();
  if (state.currentPage === 'itemdetail' && state.currentItemDetail && state.currentItemDetail.id === itemId) {
    renderItemDetail();
  }
}

function renderEquippedList(){
  renderOutfits();
  const el = $('equipped-list');
  if (!el) return;

  const rows = [];

  const faceId = state.equipped.face || 'default_face';
  const faceItem = getStoreItem(faceId);
  if (faceItem) {
    rows.push({
      slot: 'Face',
      name: faceItem.name,
      id: faceItem.id,
      isDefault: faceItem.is_default === true
    });
  }

  for (const slot of ATTACH_SLOTS) {
    const arr = Array.isArray(state.equipped[slot]) ? state.equipped[slot] : [];
    for (const id of arr) {
      const it = getStoreItem(id);
      if (it) rows.push({ slot, name: it.name, id: it.id });
    }
  }

  for (const slot of ['shirt', 'tshirt', 'pants']) {
    const id = state.equipped[slot];
    if (!id) continue;
    const it = getStoreItem(id);
    if (it) rows.push({ slot, name: it.name, id: it.id });
  }

  const count = $('equipped-count');
  if (count) count.textContent = rows.length;

  if (!rows.length) { el.textContent = 'Nothing equipped.'; return; }

  el.innerHTML = rows.map(r => {
    const label = r.slot.charAt(0).toUpperCase() + r.slot.slice(1);
    const unequipBtn = r.isDefault
      ? '<span style="color:#8899aa;font-size:10px;font-style:italic">always on</span>'
      : '<button data-unequip="' + esc(r.id) + '" style="background:none;border:none;color:#c0392b;cursor:pointer;font-weight:bold;font-size:14px;line-height:1">&times;</button>';
    return '<div style="display:flex;justify-content:space-between;align-items:center;padding:3px 0">' +
      '<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-right:8px"><b>' + esc(label) + ':</b> ' + esc(r.name) + '</span>' +
      unequipBtn +
      '</div>';
  }).join('');

  el.querySelectorAll('[data-unequip]').forEach(b => {
    b.addEventListener('click', () => equipItem(b.dataset.unequip));
  });
}

function catalogBadge(item, owned){
  const mine = state.user && item.user_id === state.user.id;
  if (mine) return '<div class="item-badge mine">' + (item.is_published ? 'MINE' : 'MINE &middot; PRIVATE') + '</div>';
  return owned ? '<div class="item-badge">OWNED</div>' : '';
}

function renderCatalog(){
  const grid = $('catalog-grid');
  if (!grid) return;

  if (state._itemThumbDisposers) {
    for (const fn of state._itemThumbDisposers) { try { fn(); } catch (e) {} }
    state._itemThumbDisposers = [];
  }
  grid.innerHTML = '';

  const myId = state.user?.id;
  const items = state.allStoreItems;
  const filter = state.catalogFilter;
  let filtered;
  if (filter === 'all') filtered = items;
  else if (filter === 'owned') filtered = items.filter(i => isOwned(i.id));
  else if (filter === 'mine') filtered = items.filter(i => i.user_id === myId);
  else filtered = items.filter(i => i.category === filter);

  $('catalog-count').textContent = filtered.length + (filtered.length === 1 ? ' item' : ' items');

  if (!filtered.length) {
    const emptyMsg = filter === 'mine' ? 'You have not created any items yet. Use the Creator to make one.'
      : filter === 'owned' ? 'You do not own any items yet.'
      : 'No published items are available yet.';
    grid.innerHTML = '<div class="empty-note" style="grid-column:1/-1">' + emptyMsg + '</div>';
    return;
  }

  for (const item of filtered) {
    const owned = isOwned(item.id);
    const card = document.createElement('div');
    card.className = 'item-card' + (owned ? ' owned' : '');
    card.style.cursor = 'pointer';

    card.innerHTML =
      '<div class="item-thumb"></div>' +
      catalogBadge(item, owned) +
      '<div class="item-info">' +
        '<div class="item-type">' + esc(item.category || 'accessory') + '</div>' +
        '<div class="item-name">' + esc(item.name) + '</div>' +
        '<div class="item-author">by ' + esc(item.author_name || 'unknown') + '</div>' +
        '<div class="item-price"><span class="blox-glyph"></span>' + (item.price || 0) + '</div>' +
      '</div>' +
      '<div class="item-actions"></div>';

    mountItemThumb(card.querySelector('.item-thumb'), item);

    const actions = card.querySelector('.item-actions');

    if (!owned) {
      const buyBtn = document.createElement('button');
      buyBtn.className = 'ibuy';
      const price = Number(item.price || 0);
      buyBtn.textContent = state.blox >= price ? ('Buy ' + price) : 'Not enough';
      buyBtn.disabled = state.blox < price;
      buyBtn.addEventListener('click', (e) => { e.stopPropagation(); openPurchaseModal(item.id); });
      actions.appendChild(buyBtn);
    } else {
      const eqBtn = document.createElement('button');
      const equipped = isEquipped(item.id);
      eqBtn.className = equipped ? 'iequipped' : 'iequip';
      eqBtn.textContent = equipped ? 'Equipped' : 'Equip';
      eqBtn.addEventListener('click', (e) => { e.stopPropagation(); equipItem(item.id); });
      actions.appendChild(eqBtn);
    }

    card.addEventListener('click', (e) => {
      if (e.target.closest('button')) return;
      openItemDetail(item.id);
    });

    grid.appendChild(card);
  }
}

async function mountItemThumb(container, item) {
  if (!container || !item) return;
  container.innerHTML = '';

  if (item.category === 'face') {
    if (item.texture_url) {
      const headColor = (state.profile && state.profile.avatar_colors && state.profile.avatar_colors.head) || '#f5cd30';
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = 256; canvas.height = 256;
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = headColor;
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          const outImg = document.createElement('img');
          outImg.src = canvas.toDataURL('image/png');
          outImg.alt = item.name;
          outImg.style.cssText = 'width:100%;height:100%;object-fit:cover;display:block';
          container.appendChild(outImg);
        } catch (e) {
          const img2 = document.createElement('img');
          img2.src = item.texture_url;
          img2.alt = item.name;
          img2.style.cssText = 'width:100%;height:100%;object-fit:cover;display:block';
          container.appendChild(img2);
        }
      };
      img.onerror = () => {
        const img2 = document.createElement('img');
        img2.src = item.texture_url;
        img2.alt = item.name;
        img2.style.cssText = 'width:100%;height:100%;object-fit:cover;display:block';
        container.appendChild(img2);
      };
      img.src = item.texture_url;
    } else {
      const headColor = (state.profile && state.profile.avatar_colors && state.profile.avatar_colors.head) || '#f5cd30';
      const wrap = document.createElement('div');
      wrap.style.cssText = 'width:100%;height:100%;background:' + headColor + ';display:flex;align-items:center;justify-content:center';
      wrap.innerHTML =
        '<svg viewBox="0 0 128 128" style="width:70%;height:70%">' +
        '<ellipse cx="44" cy="52" rx="8" ry="11" fill="#1a1a1a"/>' +
        '<ellipse cx="84" cy="52" rx="8" ry="11" fill="#1a1a1a"/>' +
        '<path d="M36 78 Q64 100 92 78" stroke="#1a1a1a" stroke-width="7" fill="none" stroke-linecap="round"/>' +
        '</svg>';
      container.appendChild(wrap);
    }
    return;
  }

  if (['shirt','tshirt','pants'].includes(item.category) && item.texture_url) {
    const img = document.createElement('img');
    img.src = item.texture_url;
    img.alt = item.name;
    container.appendChild(img);
    return;
  }

  const THREE = await import('three');
  const GLTFLoader = (await import('three/addons/loaders/GLTFLoader.js')).GLTFLoader;
  const canvas = document.createElement('canvas');
  canvas.style.cssText = 'width:100%;height:100%;display:block';
  container.appendChild(canvas);
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xe8f2ff);
  const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 100);
  camera.position.set(2.5, 2.5, 3.5); camera.lookAt(0, 0.5, 0);
  scene.add(new THREE.HemisphereLight(0xffffff, 0x404050, 1.1));
  const dl = new THREE.DirectionalLight(0xffffff, 0.85); dl.position.set(5, 6, 4); scene.add(dl);

  const group = await buildAccessoryGroup(THREE, item, GLTFLoader);
  group.position.set(
    sanitizeNum(item.offset_x, 0, -50, 50),
    sanitizeNum(item.offset_y, 0, -50, 50),
    sanitizeNum(item.offset_z, 0, -50, 50)
  );
  group.rotation.set(
    THREE.MathUtils.degToRad(sanitizeDeg(item.rot_x)),
    THREE.MathUtils.degToRad(sanitizeDeg(item.rot_y)),
    THREE.MathUtils.degToRad(sanitizeDeg(item.rot_z))
  );
  const gs = sanitizeScale(item.scale, 1, 0.05, 20);
  const gsx = item.scale_x != null ? sanitizeScale(item.scale_x, gs, 0.05, 20) : gs;
  const gsy = item.scale_y != null ? sanitizeScale(item.scale_y, gs, 0.05, 20) : gs;
  const gsz = item.scale_z != null ? sanitizeScale(item.scale_z, gs, 0.05, 20) : gs;
  group.scale.set(gsx, gsy, gsz);

  scene.add(group);
  const resize = () => {
    const r = container.getBoundingClientRect();
    if (!r.width) return;
    renderer.setSize(r.width, r.height, false);
    camera.aspect = r.width / r.height;
    camera.updateProjectionMatrix();
  };
  setTimeout(resize, 30);
  const ro = new ResizeObserver(resize);
  ro.observe(container);
  let alive = true, t = 0, thumbRaf = 0;
  const tick = () => {
    if (!alive) return;
    if (!container.isConnected) { cleanup(); return; }
    thumbRaf = requestAnimationFrame(tick);
    if (document.hidden || !container.getClientRects().length) return;
    t += 0.015;
    group.rotation.y = t;
    renderer.render(scene, camera);
  };
  tick();
  const cleanup = () => {
    if (!alive) return;
    alive = false;
    cancelAnimationFrame(thumbRaf);
    ro.disconnect();
    group.traverse(o => {
      if (!o.isMesh) return;
      o.geometry?.dispose();
      for (const m of (Array.isArray(o.material) ? o.material : [o.material])) m?.dispose();
    });
    try { renderer.forceContextLoss(); } catch (e) {}
    renderer.dispose();
  };
  state._itemThumbDisposers.push(cleanup);
  container._thumbCleanup = cleanup;
}

function renderOwnedItems(){
  const grid = $('avatar-items-grid');
  if (!grid) return;
  if (state._itemThumbDisposers) {
    for (const fn of state._itemThumbDisposers) { try { fn(); } catch (e) {} }
    state._itemThumbDisposers = [];
  }
  grid.innerHTML = '';

  const owned = Array.from(state.ownedItems).map(id => getStoreItem(id)).filter(Boolean);
  const allItems = [DEFAULT_FACE, ...owned];

  const count = $('inventory-count');
  if (count) count.textContent = allItems.length + (allItems.length === 1 ? ' item' : ' items');

  for (const item of allItems) {
    const equipped = isEquipped(item.id);
    const isDefaultFace = item.id === 'default_face';
    const card = document.createElement('div');
    card.className = 'item-card owned' + (equipped ? ' equipped' : '') + (isDefaultFace ? ' default-face' : '');
    card.innerHTML =
      '<div class="item-thumb"></div>' +
      (equipped ? '<div class="item-badge equipped">EQUIPPED</div>' : '') +
      (isDefaultFace ? '<div class="item-badge mine">DEFAULT</div>' : '') +
      '<div class="item-info">' +
        '<div class="item-type">' + esc(item.category || 'accessory') + '</div>' +
        '<div class="item-name">' + esc(item.name) + '</div>' +
      '</div>' +
      '<div class="item-actions"></div>';
    mountItemThumb(card.querySelector('.item-thumb'), item);

    const actions = card.querySelector('.item-actions');
    const eqBtn = document.createElement('button');

    if (isDefaultFace && equipped) {
      eqBtn.className = 'iequipped';
      eqBtn.textContent = 'Equipped';
      eqBtn.disabled = true;
    } else {
      eqBtn.className = equipped ? 'iequipped' : 'iequip';
      eqBtn.textContent = equipped ? 'Unequip' : 'Equip';
      eqBtn.addEventListener('click', () => equipItem(item.id));
    }

    actions.appendChild(eqBtn);
    grid.appendChild(card);
  }
}

$('purchase-close').addEventListener('click', closePurchaseModal);
$('purchase-cancel').addEventListener('click', closePurchaseModal);
$('purchase-confirm').addEventListener('click', confirmPurchase);
$('purchase-modal').addEventListener('click', e => { if (e.target === $('purchase-modal')) closePurchaseModal(); });

(function(){
  var toggle=$('menu-toggle'), lf=$('landing-login-form');
  toggle.addEventListener('click',function(){
    var open=lf.classList.toggle('open'); toggle.setAttribute('aria-expanded',open);
  });

  var month=$('su-month'),day=$('su-day'),year=$('su-year');
  var months=['January','February','March','April','May','June','July','August','September','October','November','December'];
  function fill(sel,label,items){
    sel.innerHTML='<option value="" disabled selected>'+label+'</option>'+items.map(function(i){return '<option value="'+i[0]+'">'+i[1]+'</option>';}).join('');
  }
  fill(month,'Month',months.map(function(m,i){return [i+1,m];}));
  var d=[];for(var i=1;i<=31;i++)d.push([i,String(i).padStart(2,'0')]);fill(day,'Day',d);
  var y=[],now=new Date().getFullYear();for(var j=now;j>=now-110;j--)y.push([j,j]);fill(year,'Year',y);

  var form=$('landing-signup-form');
  function setState(name, error){
    var f = form.querySelector('[data-for="'+name+'"]');
    if(!f) return !error;
    f.classList.toggle('invalid', !!error);
    f.classList.toggle('valid', !error);
    var msgEl = f.querySelector('.msg');
    if(msgEl) msgEl.textContent = error || '';
    return !error;
  }

  function validateBirthday() {
    var m = month.value, d = day.value, y = year.value;
    if(!m || !d || !y) {
      setState('birthday', 'Enter your full birthday.');
      return false;
    }
    var birthDate = new Date(y, m - 1, d);
    if(birthDate.getMonth() !== m - 1) {
      setState('birthday', 'Invalid birthday.');
      return false;
    }
    
    var today = new Date();
    var age = today.getFullYear() - birthDate.getFullYear();
    var monthDiff = today.getMonth() - birthDate.getMonth();
    if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birthDate.getDate())) {
      age--;
    }

    if(age < 5) {
      setState('birthday', 'You must be at least 5 years old.');
      return false;
    }
    setState('birthday', '');
    return true;
  }

  month.addEventListener('change', validateBirthday);
  day.addEventListener('change', validateBirthday);
  year.addEventListener('change', validateBirthday);

  var userCheckTimer;
  form.elements.username.addEventListener('input', function() {
    clearTimeout(userCheckTimer);
    var val = this.value;
    if(!/^[A-Za-z0-9_]{3,20}$/.test(val)) {
      setState('username', 'Use 3-20 letters, numbers or _.');
      return;
    }
    setState('username', 'Checking...'); 
    userCheckTimer = setTimeout(async function() {
      try {
        const { data, error } = await sb.rpc('markupia_username_available', { p_username: val });
        if (error) throw error;
        if (data === false) {
          setState('username', 'This username is already taken.');
        } else {
          setState('username', '');
        }
      } catch (e) {
        console.warn('Error checking username:', e);
        setState('username', 'Username availability could not be checked.');
      }
    }, 500);
  });

  form.elements.email.addEventListener('input', function() {
    if(this.value.length === 0) { setState('email', ''); return; }
    setState('email', /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(this.value) ? '' : 'Enter a valid email address.');
  });

  form.elements.password.addEventListener('input', function() {
    if(this.value.length === 0) { setState('password', ''); return; }
    setState('password', this.value.length >= 8 ? '' : 'Password must be at least 8 characters.');
    if(form.elements.confirm.value.length > 0) {
      form.elements.confirm.dispatchEvent(new Event('input'));
    }
  });

  form.elements.confirm.addEventListener('input', function() {
    if(this.value.length === 0) { setState('confirm', ''); return; }
    setState('confirm', (this.value === form.elements.password.value) ? '' : 'Passwords do not match.');
  });

  form.addEventListener('submit', async function(e){
    e.preventDefault();
    var general = $('su-general');
    general.className='general';
    
    var ok = true;
    ok = setState('username', /^[A-Za-z0-9_]{3,20}$/.test(form.elements.username.value) ? '' : 'Use 3-20 letters, numbers or _.') && ok;
    ok = setState('email', /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.elements.email.value) ? '' : 'Enter a valid email address.') && ok;
    ok = setState('password', form.elements.password.value.length >= 8 ? '' : 'Password must be at least 8 characters.') && ok;
    ok = setState('confirm', form.elements.confirm.value === form.elements.password.value ? '' : 'Passwords do not match.') && ok;
    ok = validateBirthday() && ok;
    if(!ok) return;

    var turnstileToken = form.querySelector('[name="cf-turnstile-response"]')?.value || '';
    var turnstileMsg = $('turnstile-msg');
    if (!turnstileToken) {
      turnstileMsg.textContent = 'Please complete the CAPTCHA.';
      turnstileMsg.style.color = '#d9322b';
      return;
    } else {
      turnstileMsg.textContent = '';
    }

    var btn=form.querySelector('.btn-signup');
    btn.disabled=true;
    btn.textContent = 'Creating account...';

    try {
      const { data: taken } = await sb.rpc('markupia_username_available', { p_username: form.elements.username.value });
      if (taken === false) {
        setState('username', 'This username is already taken.');
        btn.disabled = false;
        btn.textContent = 'Sign Up';
        if (typeof turnstile !== 'undefined') turnstile.reset();
        return;
      }
    } catch (e) {
      console.warn(e);
    }

    const birthdate = year.value + '-' + String(month.value).padStart(2,'0') + '-' + String(day.value).padStart(2,'0');
    const { data, error } = await sb.auth.signUp({
      email: form.elements.email.value,
      password: form.elements.password.value,
      options: {
        data: { username: form.elements.username.value, birthdate: birthdate },
        captchaToken: turnstileToken
      }
    });

    if (typeof turnstile !== 'undefined') turnstile.reset();

    if (error) {
      general.textContent = error.message;
      general.className = 'general err';
      btn.disabled = false;
      btn.textContent = 'Sign Up';
      return;
    }

    if (data.session) {
      await onLoggedIn(data.user);
    } else {
      const login = await sb.auth.signInWithPassword({ 
        email: form.elements.email.value, 
        password: form.elements.password.value 
      });
      if (!login.error && login.data.user) {
        await onLoggedIn(login.data.user);
      } else {
        general.textContent = 'Account created! Check your email and log in.';
        general.className = 'general ok';
        form.reset();
        form.querySelectorAll('.field').forEach(f => f.classList.remove('valid', 'invalid'));
        turnstileMsg.textContent = '';
      }
    }
    btn.disabled = false;
    btn.textContent = 'Sign Up';
  });

  $('landing-login-form').addEventListener('submit', async function(e) {
    e.preventDefault();
    const email = this.querySelector('input[name="email"]').value;
    const password = this.querySelector('input[name="password"]').value;
    const btn = this.querySelector('button');
    
    const loginTurnstileToken = document.querySelector('#login-turnstile [name="cf-turnstile-response"]')?.value;

    btn.disabled = true;
    btn.textContent = 'Logging in...';
    
    const { data, error } = await sb.auth.signInWithPassword({
      email,
      password,
      options: {
        captchaToken: loginTurnstileToken
      }
    });
    
    btn.disabled = false;
    btn.textContent = 'Log In';
    
    if (typeof turnstile !== 'undefined') turnstile.reset();

    if (error) {
      showToast('Login failed: ' + error.message, 'error');
      return;
    }
    await onLoggedIn(data.user);
  });
})();

async function onLoggedIn(user){
  try {
  state.user=user;
  $('loading-screen').classList.remove('hidden');
  
  state.privateBirthdate=null;
  state.privateBirthdateLoaded=false;
  let {data,error:profileError}=await sb.from('profiles').select('*').eq('id',user.id).maybeSingle();
  if(profileError){
    console.error('Cannot read profile:',profileError);
    showToast('Unable to load your profile. Please try again.','error');
    $('loading-screen').classList.add('hidden');
    return;
  }
  if(!data){
    console.error('[Markupia] Authenticated account without a linked legacy profile:', { linked: user.legacy_linked });
    $('loading-screen').classList.add('hidden');
    if (!user.legacy_linked && !window.__markupiaProfileRecoveryRunning) {
      const initialName = user.user_metadata?.username || user.user_metadata?.name || '';
      // Never invent a username or replace an existing/legacy profile.
      // The server RPC must enforce ownership and refuse overwriting existing profiles.
      const chosenName = String(user.user_metadata?.username || '').trim();
      if (!/^[A-Za-z0-9_]{3,20}$/.test(chosenName)) {
        console.warn('[Markupia] Missing profile without a verified signup username. Manual migration required.');
        showToast('Account profile needs recovery. Contact support; your existing account was not changed.', 'error');
        return;
      }
      window.__markupiaProfileRecoveryRunning = true;
      try {
        const result = await sb.rpc('markupia_complete_signup', { p_username: chosenName, p_birthdate: null });
        if (result.error) throw result.error;
        const refreshed = await sb.auth.getSession();
        const refreshedUser = refreshed.data?.session?.user;
        if (!refreshedUser) throw new Error('Please sign in again to finish profile setup.');
        await onLoggedIn(refreshedUser);
      } catch (recoveryError) {
        console.error('[Markupia] Profile completion failed:', recoveryError);
        showToast('Could not complete your profile automatically. Contact support if this was an older account.', 'error');
      } finally { window.__markupiaProfileRecoveryRunning = false; }
      return;
    }
    showToast('Neon account has no linked profile. Contact the administrator.','error');
    return;
  }
  if(data)data.avatar_colors=normalizeAvatarColors(data.avatar_colors);
  state.profile=data;
  // The private birthdate is never read from the public profile.
  try {
    const ensured=await sb.rpc('markupia_ensure_birthdate');
    if(ensured.error) console.warn('Birthdate recovery:',ensured.error);
    const result=await sb.from('profile_private').select('birthdate').eq('user_id',user.id).maybeSingle();
    if(result.error) throw result.error;
    if(state.user?.id===user.id){
      state.privateBirthdate=result.data?.birthdate||null;
      state.privateBirthdateLoaded=true;
    }
  }catch(e){
    console.warn('Private birthdate unavailable:',e);
  }
  state.blox = (data && typeof data.blox === 'number') ? data.blox : 500;
  state.ownedItems = new Set(Array.isArray(data?.owned_items) ? data.owned_items : []);
  state.equipped = migrateEquipped(data && data.equipped_items);
  await loadStoreItems();
  
  $('landing-page').style.display = 'none';
  document.body.style.overflow = 'hidden';
  $('app').classList.add('active');
  document.body.classList.add('logged-in');
  
  await updateHeaderUI();
  setBlox(state.blox);
  renderEquippedList();
  renderOwnedItems();
  updateBloxButton();
  const ps = $('profile-streak'); if (ps) ps.textContent = state.profile?.daily_streak || 0;
  await loadGameCards();
  await refreshFriendsData();
  await renderHome();
  if (state.presenceChannel) {
    try { await sb.removeChannel(state.presenceChannel); } catch (e) {}
    state.presenceChannel = null;
  }
  joinPresence();
  await loadAllDMs();
  initDMChannel();
  initFriendRealtime();
  renderDMFriendList();
  updateDMBadge();
  if (!handleUrlOnLoad()) {
    navigate('home');
    setUrl('/', true);
  }
  setTimeout(() => handleDailyOnLogin(), 400);
  } catch (error) {
    console.error('[Markupia] Falha na inicializacao da conta:', error);
    showToast('Falha ao carregar a conta: ' + (error?.message || error), 'error');
  } finally {
    $('loading-screen')?.classList.add('hidden');
  }
}

async function loadStoreItems() {
  const me = state.user && state.user.id;
  let data = null, error = null;
  if (me) {
    ({ data, error } = await sb.from('custom_accessories')
      .select('*').or('is_published.eq.true,user_id.eq.' + me).order('created_at', { ascending: false }));
  }
  if (!me || error) {
    ({ data, error } = await sb.from('custom_accessories')
      .select('*').eq('is_published', true).order('created_at', { ascending: false }));
  }
  if (error) { console.warn('loadStoreItems', error); return; }
  const authorIds = Array.from(new Set((data || []).map(i => i.user_id).filter(Boolean)));
  let authorMap = {};
  if (authorIds.length) {
    const { data: profs } = await sb.from('profiles').select('id,username').in('id', authorIds);
    for (const p of (profs || [])) authorMap[p.id] = p.username;
  }
  state.allStoreItems = (data || []).map(i => ({ ...i, author_name: authorMap[i.user_id] || 'unknown' }));
  if (state.user) {
    for (const item of state.allStoreItems) if (item.user_id === state.user.id) state.ownedItems.add(item.id);
  }
}

$('logout-btn').addEventListener('click',async()=>{
  if(!confirm('Log out of Markupia?'))return;
  await sb.auth.signOut();
  if(state.presenceChannel){try{await sb.removeChannel(state.presenceChannel)}catch{}state.presenceChannel=null}
  if(state.dmChannel){try{await sb.removeChannel(state.dmChannel)}catch{}state.dmChannel=null}
  if(state.friendChannel){try{await sb.removeChannel(state.friendChannel)}catch{}state.friendChannel=null}
  state._sentMsgIds = new Set();
  state._friendRefreshTimer = null;
  state.user=null;state.profile=null;state.privateBirthdate=null;state.privateBirthdateLoaded=false;state.outfits=[];state.outfitsError=null;state.dmDay=null;state.dmCal.open=false;
  state.avatarViewers.forEach(v=>{try{v.dispose()}catch(e){}});state.avatarViewers.clear();
  if (state._itemThumbDisposers) { for (const fn of state._itemThumbDisposers) { try { fn(); } catch(e){} } state._itemThumbDisposers = []; }
  
  $('app').classList.remove('active');
  document.body.classList.remove('logged-in');
  document.body.style.overflow = 'auto';
  $('landing-page').style.display = 'block';
  window.scrollTo(0, 0);
});

async function checkSession(){
  const{data:{session}}=await sb.auth.getSession();
  if(session&&session.user){await onLoggedIn(session.user);return true}
  return false;
}
sb.auth.onAuthStateChange((event,session)=>{if(event==='SIGNED_IN'&&session){if(state.user?.id!==session.user.id)onLoggedIn(session.user)}});

async function updateHeaderUI(){
  if(!state.profile)return;
  const uname=$('header-username');
  uname.innerHTML='<span>'+esc(state.profile.username)+'</span>'+(state.profile.is_adm?admBadge():'');
  await mountAvatar3D($('header-avatar'),state.profile.avatar_colors,{autoRotate:true, equipped: state.equipped});
}

let createActiveTab = 'games';
async function renderCreatePage(){
  const gamesGrid = $('create-games'), itemsGrid = $('create-items');
  if (!gamesGrid || !itemsGrid || !state.user) return;
  const me = state.user.id;
  const games = (state.gamesCache || []).filter(g => g.author_id === me);
  const gameResult = await sb.from('games').select('*').eq('author_id', me);
  const mineGames = gameResult.error ? games : (gameResult.data || []);
  const itemResult = await sb.from('custom_accessories').select('*').eq('user_id', me);
  const mineItems = itemResult.error ? (state.allStoreItems || []).filter(i=>i.user_id===me) : (itemResult.data || []);
  if (gameResult.error) console.warn('[Create] Games:', gameResult.error);
  if (itemResult.error) console.warn('[Create] Items:', itemResult.error);
  $('create-count').textContent = `${mineGames.length} places · ${mineItems.length} items`;
  gamesGrid.replaceChildren(); itemsGrid.replaceChildren();
  for (const game of mineGames) {
    const card = document.createElement('div'); card.className='create-entry';
    const body = document.createElement('div'); body.className='create-entry-body';
    const title = document.createElement('div'); title.className='create-entry-title'; title.textContent=game.name || 'Untitled Place';
    const meta = document.createElement('div'); meta.className='create-entry-meta'; meta.textContent=game.is_public===false?'Private':'Public';
    const open=document.createElement('button');open.textContent='View Place';open.onclick=()=>{const known=(state.gamesCache||[]).find(g=>g.id===game.id);if(known){state.currentGameDetail=known;navigate('gamedetail');}else{navigate('games');}};
    body.append(title,meta,open);card.append(body);gamesGrid.append(card);
  }
  for (const item of mineItems) {
    const card=document.createElement('div');card.className='create-entry';
    if (item.thumbnail_url || item.image_url) {const img=document.createElement('img');img.src=item.thumbnail_url || item.image_url;img.loading='lazy';img.alt='';card.append(img);}
    const body=document.createElement('div');body.className='create-entry-body';
    const title=document.createElement('div');title.className='create-entry-title';title.textContent=item.name || 'Untitled Item';
    const meta=document.createElement('div');meta.className='create-entry-meta';meta.textContent=item.is_published?'Published':'Private';
    body.append(title,meta);card.append(body);itemsGrid.append(card);
  }
  if (!mineGames.length) gamesGrid.innerHTML='<div class="empty-note">No places created yet. Open Studio to get started.</div>';
  if (!mineItems.length) itemsGrid.innerHTML='<div class="empty-note">No catalog items created yet.</div>';
  setCreateTab(createActiveTab);
}
function setCreateTab(tab){
  createActiveTab=tab==='items'?'items':'games';
  if($('create-games'))$('create-games').style.display=createActiveTab==='games'?'grid':'none';
  if($('create-items'))$('create-items').style.display=createActiveTab==='items'?'grid':'none';
  $$('#create-tabs button').forEach(b=>b.classList.toggle('active',b.dataset.createTab===createActiveTab));
}
$$('#create-tabs button').forEach(b=>b.addEventListener('click',()=>setCreateTab(b.dataset.createTab)));

function navigate(page){
  state.currentPage=page;
  $$('.page').forEach(p=>p.classList.remove('active'));
  const el=$('page-'+page);if(el)el.classList.add('active');
  $$('.sidebar-menu button').forEach(b=>b.classList.toggle('active',b.dataset.nav===page));
  $$('.header-nav button').forEach(b=>b.classList.toggle('active',b.dataset.nav===page));
  $('sidebar').classList.remove('open');$('overlay-backdrop').classList.remove('show');
  if(page==='home')renderHome();
  if(page==='create')renderCreatePage();
  if(page==='profile')renderProfilePage();
  if(page==='avatar')renderAvatarEditor();
  if(page==='friends')renderFriendsPage();
  if(page==='catalog'){ loadStoreItems().then(() => renderCatalog()); }
  if(page==='messages'){
    renderDMFriendList();
    if(state.dmActiveFriend) renderDMConversation(state.dmActiveFriend);
  }
  if(page==='itemdetail') renderItemDetail();
  if(page==='userprofile' && state.currentUserProfileId) renderUserProfilePage(state.currentUserProfileId, false);
}
$$('.sidebar-menu button, .header-nav button').forEach(btn=>btn.addEventListener('click',()=>{
  const t = btn.dataset.nav;
  if (!t) return;
  const wasDeep = state.currentPage === 'userprofile' || state.currentPage === 'itemdetail' || state.currentPage === 'gamedetail';
  if (state.currentPage === 'userprofile') state.currentUserProfileId = null;
  if (state.currentPage === 'itemdetail') state.currentItemDetail = null;
  navigate(t);
  if (wasDeep) setUrl('/', true);
}));

$('logo-btn').addEventListener('click',()=>{ state.currentUserProfileId = null; state.currentItemDetail = null; navigate('home'); setUrl('/', true); });
$('header-user').addEventListener('click',()=>navigate('profile'));
$('header-blox').addEventListener('click', async () => {
  const result = await tryClaimDaily();
  if (result && result.success) {
    state.blox = result.blox;
    setBlox(state.blox);
    if (state.profile) { state.profile.blox = result.blox; state.profile.daily_streak = result.streak; }
    const ps = $('profile-streak'); if (ps) ps.textContent = result.streak;
    showToast('Daily reward: +' + result.amount + ' Blox (streak ' + result.streak + ')', 'success');
  } else {
    navigate('catalog');
  }
  updateBloxButton();
});
$('profile-edit-btn')&&$('profile-edit-btn').addEventListener('click',()=>navigate('avatar'));
$('profile-catalog-btn')&&$('profile-catalog-btn').addEventListener('click',()=>navigate('catalog'));
$('mobile-menu-btn').addEventListener('click',()=>{$('sidebar').classList.toggle('open');$('overlay-backdrop').classList.toggle('show')});
$('overlay-backdrop').addEventListener('click',()=>{$('sidebar').classList.remove('open');$('overlay-backdrop').classList.remove('show')});

$$('.catalog-tab').forEach(tab => {
  tab.addEventListener('click', () => {
    $$('.catalog-tab').forEach(t => t.classList.remove('active'));
    tab.classList.add('active');
    state.catalogFilter = tab.dataset.cat;
    renderCatalog();
  });
});

async function loadGameCards(){
  let games=[];
  const{data,error}=await sb.from('games').select('*').order('created_at');
  if (error) {
    console.error('[Markupia] Falha ao carregar games do Neon:', error.code || '', error.message || error);
    const warning = '<div class="empty-note">Games could not be loaded. See the browser console for the Neon error.</div>';
    const homeGrid = $('home-game-grid'), gamesGrid = $('games-grid');
    if (homeGrid) homeGrid.innerHTML = warning;
    if (gamesGrid) gamesGrid.innerHTML = warning;
    return;
  }
  if (Array.isArray(data)) games = data;
  else console.warn('[Markupia] Resposta inesperada de games:', typeof data);
  const myId = state.user ? state.user.id : null;
  if (myId) games = games.filter(g => g.is_public !== false || g.author_id === myId);
  else games = games.filter(g => g.is_public !== false);
  state.gamesCache=games;
  const homeGrid=$('home-game-grid'),gamesGrid=$('games-grid'),profileGrid=$('profile-games-grid');
  if (homeGrid) homeGrid.innerHTML='';
  if (gamesGrid) gamesGrid.innerHTML='';
  if (profileGrid) profileGrid.innerHTML='';
  const featured = games.filter(g => g.featured);
  const list = featured.length ? featured : games;
  if (homeGrid) list.forEach(g => homeGrid.appendChild(buildGameCard(g)));
  if (gamesGrid) games.forEach(g => gamesGrid.appendChild(buildGameCard(g)));
  $('home-count').textContent = list.length + (list.length === 1 ? ' game' : ' games');
  $('games-count').textContent = games.length + (games.length === 1 ? ' game' : ' games');
  updatePlayerCounts();
}

function buildGameCard(game){
  const card=document.createElement('button');
  card.className='game-card';card.type='button';
  const hasThumb = game.thumbnail_url && String(game.thumbnail_url).trim();
  const thumbHTML = hasThumb ? '<div class="game-thumb-img"></div>' : '<canvas></canvas>';
  card.innerHTML=
    '<div class="game-thumb">' + (game.featured?'<div class="game-badge">FEATURED</div>':'') + thumbHTML + '</div>' +
    '<div class="game-info">' +
      '<div class="game-name">'+esc(game.name)+'</div>' +
      '<div class="game-author">by '+esc(game.author_name||'unknown')+'</div>' +
      '<div class="game-stats">' +
        '<span class="game-online" data-online-count data-game="' + esc(game.slug) + '">0 online</span>' +
        '<span class="game-play">VIEW</span>' +
      '</div>' +
    '</div>';
  card.addEventListener('click',()=>openGameDetail(game));
  if (hasThumb) {
    const imgDiv = card.querySelector('.game-thumb-img');
    imgDiv.style.backgroundImage = 'url("' + cssUrlSafe(game.thumbnail_url) + '")';
  } else {
    setTimeout(()=>{const cv=card.querySelector('canvas');if(cv)drawGamePreview(cv)},10);
  }
  return card;
}

function drawGamePreview(canvas){
  const dpr=window.devicePixelRatio||1;
  const rect=canvas.getBoundingClientRect();if(!rect.width)return;
  canvas.width=rect.width*dpr;canvas.height=rect.height*dpr;
  const ctx=canvas.getContext('2d');ctx.scale(dpr,dpr);
  const w=rect.width,h=rect.height;
  const sky=ctx.createLinearGradient(0,0,0,h);
  sky.addColorStop(0,'#87ceeb');sky.addColorStop(.6,'#c9e7ff');sky.addColorStop(1,'#a0d860');
  ctx.fillStyle=sky;ctx.fillRect(0,0,w,h);
  ctx.fillStyle='#6ab04c';ctx.fillRect(0,h*.7,w,h*.3);
  ctx.fillStyle='#5a9b3d';for(let i=0;i<w;i+=24)ctx.fillRect(i,h*.7,1,h*.3);
  ctx.fillStyle='#a3a2a5';
  ctx.fillRect(w*.15,h*.55,30,30);ctx.fillRect(w*.55,h*.4,40,40);ctx.fillRect(w*.7,h*.55,25,25);
}

function updatePlayerCounts() {
  document.querySelectorAll('[data-online-count]').forEach(el => {
    const slug = el.dataset.game;
    const c = (slug && state.gameCounts[slug]) || 0;
    el.textContent = c === 1 ? '1 online' : c + ' online';
    el.style.color = c > 0 ? '#4a9948' : '#999';
  });
}

function openGameDetail(game){
  state.currentGameDetail=game;
  $('detail-panel-title').textContent=game.name;
  $('detail-title').textContent=game.name;
  $('detail-author').textContent=game.author_name||'unknown';
  $('detail-genre').textContent=game.genre||'Sandbox';
  $('detail-created').textContent=game.created_at?new Date(game.created_at).getFullYear():'-';
  $('detail-desc').textContent=game.description||'No description.';
  $('detail-players').textContent = state.gameCounts[game.slug] || 0;
  $('detail-online').textContent = (state.gameCounts[game.slug] || 0) + ' online';
  const hero = $('detail-hero'); hero.innerHTML = '';
  const hasThumb = game.thumbnail_url && String(game.thumbnail_url).trim();
  if (hasThumb) {
    const div = document.createElement('div');
    div.className = 'game-detail-hero-img';
    div.style.backgroundImage = 'url("' + cssUrlSafe(game.thumbnail_url) + '")';
    hero.appendChild(div);
  } else {
    const cv=document.createElement('canvas');
    hero.appendChild(cv);
    setTimeout(()=>drawGamePreview(cv),10);
  }
  navigate('gamedetail');
}

$('detail-back').addEventListener('click',()=>{ navigate('games'); setUrl('/', true); });
$('detail-play').addEventListener('click',()=>{
  const g=state.currentGameDetail; if(!g)return;
  window.location.href='/game.html?game='+encodeURIComponent(g.slug);
});

const BADGE_DEFINITIONS = {
  administrator: {
    name: 'Administrator',
    description: 'Official Markupia administrator',
    icon: '/badges/administrator.png'
  },
  official: {
    name: 'Official',
    description: 'Official Markupia team member',
    icon: '/badges/official.png'
  },
  veteran: {
    name: 'Veteran',
    description: 'Member of Markupia for 1 year',
    icon: '/badges/veteran.png'
  },
  famous: {
    name: 'Famous',
    description: 'A game reached 100+ visits',
    icon: '/badges/famous.png'
  },
  developer: {
    name: 'Developer',
    description: 'Published at least one game',
    icon: '/badges/developer.png'
  }
};

function renderProfileBadges(containerId,countId,badges){
  const container=$(containerId);
  const countEl=$(countId);
  if(!container)return;

  const earned=Object.entries(BADGE_DEFINITIONS)
    .filter(([key])=>badges && badges[key]===true);

  if(countEl){
    countEl.textContent=earned.length+' '+(earned.length===1?'badge':'badges');
  }

  if(!earned.length){
    container.innerHTML='<div class="profile-badges-empty">No badges earned yet.</div>';
    return;
  }

  container.innerHTML=earned.map(([key,b])=>
    '<div class="profile-badge-card" title="'+esc(b.description)+'">'+
      '<div class="profile-badge-icon-wrap">'+
        '<img class="profile-badge-icon" src="'+esc(b.icon)+'" alt="'+esc(b.name)+'" loading="lazy" onerror="this.style.display=\'none\';this.parentElement.textContent=\'BADGE\'">'+
      '</div>'+
      '<div class="profile-badge-name">'+esc(b.name)+'</div>'+
      '<div class="profile-badge-desc">'+esc(b.description)+'</div>'+
    '</div>'
  ).join('');
}

async function loadProfileBadges(profileId){
  if(!profileId)return{};
  try{
    const {data,error}=await sb.rpc('get_profile_badges',{p_profile_id:profileId});
    if(error){
      console.warn('Badge RPC failed:',error.message);
      return{};
    }
    return data || {};
  }catch(e){
    console.warn('Badge loading failed:',e);
    return{};
  }
}

async function renderProfilePage(){
  if(!state.profile)return;
  const p=state.profile;
  $('profile-username-wrap').innerHTML='<span>'+esc(p.username)+'</span>'+(p.is_adm?admBadge('lg'):'');
  $('profile-id').textContent='#'+(p.display_id||'0');
  $('profile-birthdate').textContent=state.privateBirthdateLoaded ? fmtDate(state.privateBirthdate) : 'Unavailable';
  $('profile-joined').textContent=fmtDate(p.created_at);
  await mountAvatar3D($('profile-avatar-3d'),p.avatar_colors,{autoRotate:true,interactive:true,equipped:state.equipped});
  $('profile-blox').textContent = state.blox;
  $('profile-streak').textContent = p.daily_streak || 0;

  const badges=await loadProfileBadges(p.id);
  renderProfileBadges('profile-badges-list','profile-badges-count',badges);
}

let _editorViewer=null,_editorRot=0;
async function renderAvatarEditor(){
  if(!state.profile)return;
  const c=state.profile.avatar_colors;
  ['head','torso','leftArm','rightArm','leftLeg','rightLeg'].forEach(k=>{$('edit-'+k).value=c[k];$('hex-'+k).textContent=c[k]});
  _editorRot=0;
  _editorViewer=await mountAvatar3D($('edit-avatar-3d'),c,{interactive:true,autoRotate:false,initialRotation:0,equipped:state.equipped});
  renderEquippedList();
  renderOwnedItems();
  loadOutfits();
}
function getEditorColors(){return{head:$('edit-head').value,torso:$('edit-torso').value,leftArm:$('edit-leftArm').value,rightArm:$('edit-rightArm').value,leftLeg:$('edit-leftLeg').value,rightLeg:$('edit-rightLeg').value}}
async function updateEditorPreview(){
  const c=getEditorColors();
  renderOutfits();
  ['head','torso','leftArm','rightArm','leftLeg','rightLeg'].forEach(k=>$('hex-'+k).textContent=c[k]);
  _editorViewer=await mountAvatar3D($('edit-avatar-3d'),c,{interactive:true,autoRotate:false,initialRotation:_editorRot,equipped:state.equipped});
}
['edit-head','edit-torso','edit-leftArm','edit-rightArm','edit-leftLeg','edit-rightLeg'].forEach(id=>$(id).addEventListener('input',updateEditorPreview));
$('reset-avatar-btn').addEventListener('click',()=>{['head','torso','leftArm','rightArm','leftLeg','rightLeg'].forEach(k=>$('edit-'+k).value=DEFAULT_AVATAR[k]);updateEditorPreview()});
$('save-avatar-btn').addEventListener('click',async()=>{
  if(!state.user)return;
  const colors=getEditorColors(),btn=$('save-avatar-btn');
  btn.disabled=true;btn.textContent='Saving...';
  const{error}=await sb.from('profiles').update({avatar_colors:colors}).eq('id',state.user.id);
  btn.disabled=false;btn.textContent='Save Avatar';
  if(error)return showToast('Error: '+error.message,'error');
  state.profile.avatar_colors=colors;
  await updateHeaderUI();
  showToast('Saved!','success');
});

const OUTFIT_MAX = 20;
const COLOR_KEYS = ['head', 'torso', 'leftArm', 'rightArm', 'leftLeg', 'rightLeg'];

function cloneEquipped(eq){ return JSON.parse(JSON.stringify(migrateEquipped(eq))); }
function colorsSig(c){ const n = normalizeAvatarColors(c); return COLOR_KEYS.map(k => String(n[k]).toLowerCase()).join('|'); }
function equippedSig(eq){
  const m = migrateEquipped(eq), o = {};
  for (const k of Object.keys(m).sort()) o[k] = Array.isArray(m[k]) ? [...m[k]].sort() : m[k];
  return JSON.stringify(o);
}
function outfitItemCount(eq){
  const m = migrateEquipped(eq);
  let n = 0;
  for (const s of ATTACH_SLOTS) n += m[s].length;
  for (const s of ['shirt', 'tshirt', 'pants']) if (m[s]) n++;
  if (m.face && m.face !== 'default_face') n++;
  return n;
}
function currentLook(){ return { colors: getEditorColors(), equipped: cloneEquipped(state.equipped) }; }

async function loadOutfits(){
  if (!state.user) return;
  const { data, error } = await sb.from('outfits').select('*').eq('user_id', state.user.id).order('updated_at', { ascending: false });
  if (error) {
    state.outfits = [];
    state.outfitsError = /relation|does not exist|schema cache|PGRST205|42P01/i.test((error.code || '') + ' ' + (error.message || '')) ? 'setup' : (error.message || 'unknown error');
  } else {
    state.outfits = data || [];
    state.outfitsError = null;
  }
  renderOutfits();
}

function renderOutfits(){
  const list = $('outfit-list');
  if (!list) return;
  const cnt = $('outfit-count');
  if (cnt) cnt.textContent = state.outfits.length + '/' + OUTFIT_MAX;
  const blocked = !!state.outfitsError;
  if ($('outfit-name')) $('outfit-name').disabled = blocked;
  if ($('outfit-save-btn')) $('outfit-save-btn').disabled = blocked;

  if (state.outfitsError === 'setup') {
    list.innerHTML = '<div class="outfit-empty">Outfits need a one-time database setup. Run <b>outfits.sql</b> in the Supabase SQL editor, then reload this page.</div>';
    return;
  }
  if (state.outfitsError) {
    list.innerHTML = '<div class="outfit-empty">Could not load outfits: ' + esc(state.outfitsError) + '</div>';
    return;
  }
  if (!state.outfits.length) {
    list.innerHTML = '<div class="outfit-empty">No outfits yet. Dress your avatar, name the look above and press &ldquo;Save as new&rdquo;.</div>';
    return;
  }
  const curC = colorsSig(getEditorColors()), curE = equippedSig(state.equipped);
  list.innerHTML = '';
  for (const o of state.outfits) {
    const c = normalizeAvatarColors(o.avatar_colors);
    const worn = colorsSig(c) === curC && equippedSig(o.equipped_items) === curE;
    const n = outfitItemCount(o.equipped_items);
    const card = document.createElement('div');
    card.className = 'outfit-card' + (worn ? ' worn' : '');
    card.innerHTML =
      '<div class="outfit-sw">' + COLOR_KEYS.map(k => '<i style="background:' + safeColor(c[k]) + '"></i>').join('') + '</div>' +
      '<div class="outfit-info">' +
        '<div class="outfit-name">' + esc(o.name) + (worn ? '<em>WORN</em>' : '') + '</div>' +
        '<div class="outfit-meta">' + n + (n === 1 ? ' item' : ' items') + ' &middot; ' + esc(fmtDate(o.updated_at || o.created_at)) + '</div>' +
      '</div>' +
      '<div class="outfit-actions">' +
        '<button class="wear" data-a="wear"' + (worn ? ' disabled' : '') + '>Wear</button>' +
        '<button data-a="update" title="Overwrite this outfit with what you are wearing now">Update</button>' +
        '<button data-a="rename" title="Rename">Rename</button>' +
        '<button class="del" data-a="del" title="Delete">&times;</button>' +
      '</div>';
    card.querySelector('[data-a="wear"]').addEventListener('click', () => wearOutfit(o));
    card.querySelector('[data-a="update"]').addEventListener('click', () => updateOutfit(o));
    card.querySelector('[data-a="rename"]').addEventListener('click', () => renameOutfit(o));
    card.querySelector('[data-a="del"]').addEventListener('click', () => deleteOutfit(o));
    list.appendChild(card);
  }
}

async function saveOutfitNew(){
  if (!state.user) return;
  const input = $('outfit-name'), btn = $('outfit-save-btn');
  const name = input.value.trim();
  if (!name) return showToast('Give your outfit a name', 'error');
  if (state.outfits.length >= OUTFIT_MAX) return showToast('Outfit limit reached (' + OUTFIT_MAX + ')', 'error');
  if (state.outfits.some(o => o.name.toLowerCase() === name.toLowerCase())) return showToast('You already have an outfit with that name. Use Update on it.', 'error');
  const look = currentLook();
  btn.disabled = true; btn.textContent = 'Saving...';
  const { data, error } = await sb.from('outfits')
    .insert({ user_id: state.user.id, name, avatar_colors: look.colors, equipped_items: look.equipped })
    .select().single();
  btn.disabled = false; btn.textContent = 'Save as new';
  if (error) return showToast('Could not save outfit: ' + error.message, 'error');
  state.outfits.unshift(data);
  input.value = '';
  renderOutfits();
  showToast('Outfit saved: ' + name, 'success');
}

async function updateOutfit(o){
  if (!confirm('Overwrite "' + o.name + '" with what you are wearing now?')) return;
  const look = currentLook();
  const patch = { avatar_colors: look.colors, equipped_items: look.equipped, updated_at: new Date().toISOString() };
  const { data, error } = await sb.from('outfits').update(patch).eq('id', o.id).eq('user_id', state.user.id).select().single();
  if (error) return showToast('Could not update outfit: ' + error.message, 'error');
  const i = state.outfits.findIndex(x => x.id === o.id);
  if (i >= 0) state.outfits[i] = data;
  state.outfits.sort((a, b) => new Date(b.updated_at || b.created_at) - new Date(a.updated_at || a.created_at));
  renderOutfits();
  showToast('Outfit updated: ' + o.name, 'success');
}

async function renameOutfit(o){
  const name = (prompt('Rename outfit', o.name) || '').trim().slice(0, 30);
  if (!name || name === o.name) return;
  if (state.outfits.some(x => x.id !== o.id && x.name.toLowerCase() === name.toLowerCase())) return showToast('You already have an outfit with that name', 'error');
  const { data, error } = await sb.from('outfits').update({ name, updated_at: new Date().toISOString() }).eq('id', o.id).eq('user_id', state.user.id).select().single();
  if (error) return showToast('Could not rename: ' + error.message, 'error');
  const i = state.outfits.findIndex(x => x.id === o.id);
  if (i >= 0) state.outfits[i] = data;
  renderOutfits();
}

async function deleteOutfit(o){
  if (!confirm('Delete outfit "' + o.name + '"?')) return;
  const { error } = await sb.from('outfits').delete().eq('id', o.id).eq('user_id', state.user.id);
  if (error) return showToast('Could not delete: ' + error.message, 'error');
  state.outfits = state.outfits.filter(x => x.id !== o.id);
  renderOutfits();
  showToast('Outfit deleted');
}

async function wearOutfit(o){
  if (!state.user || !state.profile) return;
  const colors = normalizeAvatarColors(o.avatar_colors);
  const saved = migrateEquipped(o.equipped_items);
  const next = migrateEquipped(null);
  let missing = 0;
  const usable = (id) => !!(id && getStoreItem(id) && isOwned(id));
  for (const slot of ATTACH_SLOTS) for (const id of saved[slot]) { if (usable(id)) next[slot].push(id); else missing++; }
  for (const slot of ['shirt', 'tshirt', 'pants']) { const id = saved[slot]; if (!id) continue; if (usable(id)) next[slot] = id; else missing++; }
  if (saved.face && saved.face !== 'default_face') { if (usable(saved.face)) next.face = saved.face; else missing++; }

  state.equipped = next;
  state.profile.avatar_colors = colors;
  for (const k of COLOR_KEYS) { $('edit-' + k).value = colors[k]; $('hex-' + k).textContent = colors[k]; }

  await persistItems();
  const { error } = await sb.from('profiles').update({ avatar_colors: colors }).eq('id', state.user.id);
  if (error) showToast('Worn, but colors were not saved: ' + error.message, 'error');

  refreshAllAvatars();
  renderEquippedList();
  renderOwnedItems();
  updateHeaderUI();
  if (!error) showToast(missing ? ('Wearing "' + o.name + '" (' + missing + (missing === 1 ? ' item' : ' items') + ' no longer available)') : ('Wearing "' + o.name + '"'), missing ? '' : 'success');
}

$('outfit-save-btn').addEventListener('click', saveOutfitNew);
$('outfit-name').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); saveOutfitNew(); } });

async function refreshFriendsData(){
  if(!state.user)return;
  const myId=state.user.id;
  const{data:rows,error}=await sb.from('friend_requests').select('*').or('sender_id.eq.'+myId+',receiver_id.eq.'+myId);
  if(error){console.warn(error);return}
  const incoming=rows.filter(r=>r.receiver_id===myId&&r.status==='pending');
  const outgoing=rows.filter(r=>r.sender_id===myId&&r.status==='pending');
  const friends=rows.filter(r=>r.status==='accepted');
  const ids=new Set();
  incoming.forEach(r=>ids.add(r.sender_id));
  outgoing.forEach(r=>ids.add(r.receiver_id));
  friends.forEach(r=>{ids.add(r.sender_id);ids.add(r.receiver_id)});
  let profs=[];
  if(ids.size){const{data}=await sb.from('profiles').select('*').in('id',Array.from(ids));profs=data||[]}
  const profMap={};profs.forEach(p=>{p.avatar_colors=normalizeAvatarColors(p.avatar_colors);profMap[p.id]=p});
  state.incomingCache=incoming.map(r=>({...r,profile:profMap[r.sender_id]})).filter(r=>r.profile);
  state.outgoingCache=outgoing.map(r=>({...r,profile:profMap[r.receiver_id]})).filter(r=>r.profile);
  state.friendsCache=friends.map(r=>{
    const otherId=r.sender_id===myId?r.receiver_id:r.sender_id;
    return{...r,profile:profMap[otherId],otherId};
  }).filter(r=>r.profile);
  for (const f of state.friendsCache) { if (f.profile) state.dmFriendCache[f.profile.id] = f.profile; }
  updateRequestBadge();
}

function updateRequestBadge(){
  const n=state.incomingCache.length;
  const badge=$('nav-req-badge');
  if(badge){badge.textContent=n;badge.style.display=n?'inline-block':'none'}
}

async function renderFriendsPage(){
  await refreshFriendsData();
  const incEl=$('incoming-requests');
  $('requests-count').textContent=state.incomingCache.length;
  if(!state.incomingCache.length){incEl.innerHTML='<div class="empty-note">No pending requests.</div>';}
  else {
    incEl.innerHTML='';
    for(const r of state.incomingCache){
      const f=r.profile;
      const card=document.createElement('div');card.className='request-card';
      card.innerHTML='<div class="request-avatar-3d" style="cursor:pointer"></div><div class="request-info"><div class="request-name">'+esc(f.username)+(f.is_adm?admBadge():'')+'</div><div class="request-id">#'+(f.display_id||'0')+'</div></div><div class="request-actions"><button class="req-accept" data-id="'+r.id+'">Accept</button><button class="req-reject" data-id="'+r.id+'">Decline</button></div>';
      incEl.appendChild(card);
      mountAvatar3D(card.querySelector('.request-avatar-3d'),f.avatar_colors,{autoRotate:true,equipped:f.equipped_items||{}});
      card.querySelector('.request-avatar-3d').addEventListener('click',()=>showPlayerProfile(f.id));
      card.querySelector('.req-accept').addEventListener('click',()=>respondRequest(r.id,true));
      card.querySelector('.req-reject').addEventListener('click',()=>respondRequest(r.id,false));
    }
  }
  const outEl=$('outgoing-requests');
  $('outgoing-count').textContent=state.outgoingCache.length;
  if(!state.outgoingCache.length){outEl.innerHTML='<div class="empty-note">No sent requests.</div>';}
  else {
    outEl.innerHTML='';
    for(const r of state.outgoingCache){
      const f=r.profile;
      const card=document.createElement('div');card.className='request-card';
      card.innerHTML='<div class="request-avatar-3d"></div><div class="request-info"><div class="request-name">'+esc(f.username)+'</div><div class="request-id">#'+(f.display_id||'0')+'</div></div><div class="request-actions"><button class="req-cancel" data-id="'+r.id+'">Cancel</button></div>';
      outEl.appendChild(card);
      mountAvatar3D(card.querySelector('.request-avatar-3d'),f.avatar_colors,{autoRotate:true,equipped:f.equipped_items||{}});
      card.querySelector('.req-cancel').addEventListener('click',()=>cancelRequest(r.id));
    }
  }
  const fEl=$('friends-grid');
  $('friends-count').textContent=state.friendsCache.length;
  if(!state.friendsCache.length){fEl.innerHTML='<div class="empty-note">No friends yet.</div>';}
  else {
    fEl.innerHTML='';
    for(const r of state.friendsCache){
      const f=r.profile;
      const card=document.createElement('div');card.className='friend-card';
      card.innerHTML='<button class="friend-remove" data-id="'+f.id+'">&times;</button><div class="friend-avatar-3d" style="cursor:pointer"></div><div class="friend-info"><div class="friend-name">'+esc(f.username)+'</div><div class="friend-id">#'+(f.display_id||'0')+'</div></div>';
      fEl.appendChild(card);
      mountAvatar3D(card.querySelector('.friend-avatar-3d'),f.avatar_colors,{autoRotate:true,equipped:f.equipped_items||{}});
      card.querySelector('.friend-avatar-3d').addEventListener('click',()=>showPlayerProfile(f.id));
      card.querySelector('.friend-remove').addEventListener('click',async()=>{
        if(!confirm('Remove '+f.username+'?'))return;
        await sb.rpc('remove_friend',{other_id:f.id});
        renderFriendsPage();
      });
    }
  }
}

async function respondRequest(id,accept){
  const{error}=await sb.rpc('respond_friend_request',{req_id:id,accept});
  if(error)return showToast('Error: '+error.message,'error');
  renderFriendsPage();
}
async function cancelRequest(id){
  const{error}=await sb.rpc('cancel_friend_request',{req_id:id});
  if(error)return showToast('Error: '+error.message,'error');
  renderFriendsPage();
}

$('friend-add-btn').addEventListener('click',async()=>{
  const input=$('friend-username'),username=input.value.trim(),btn=$('friend-add-btn');
  if(!username){showToast('Enter a username','error');return}
  btn.disabled=true;btn.textContent='Sending...';
  const{data,error}=await sb.rpc('send_friend_request',{target_username:username});
  btn.disabled=false;btn.textContent='Send Request';
  if(error){showToast('Error: '+error.message,'error');return}
  if(data&&data.error){
    const map={user_not_found:'User not found',cannot_add_self:"You can't add yourself",already_friends:'Already friends',already_pending:'Already pending',not_authenticated:'Not logged in'};
    showToast(map[data.error]||data.error,'error');return;
  }
  input.value='';
  showToast('Sent!','success');
  renderFriendsPage();
});
$('friend-username').addEventListener('keydown',(e)=>{if(e.key==='Enter'){e.preventDefault();$('friend-add-btn').click()}});

function updateHomeOnlineStat() {
  const el = $('home-online-stat');
  if (el) el.textContent = String(state.playerCount || 0);
}

async function renderHome() {
  if (!state.profile) return;
  const avEl = $('home-welcome-avatar');
  if (avEl) {
    state.avatarViewers.get(avEl)?.dispose?.();
    state.avatarViewers.delete(avEl);
    await mountAvatar3D(avEl, state.profile.avatar_colors, { autoRotate: true, interactive: true, equipped: state.equipped });
  }
  const nameEl = $('home-welcome-name');
  if (nameEl) nameEl.innerHTML = esc(state.profile.username) + (state.profile.is_adm ? ' ' + admBadge('lg') : '');
  $('home-friends-stat').textContent = String(state.friendsCache.length);
  $('home-games-stat').textContent = String(state.gamesCache.filter(g => g.author_id === state.user?.id).length);
  updateHomeOnlineStat();
  const row = $('home-friends-row');
  if (!row) return;
  row.innerHTML = '';
  $('home-friends-count').textContent = state.friendsCache.length + ' friends';
  const addBtn = document.createElement('button');
  addBtn.className = 'home-friend home-friend-add';
  addBtn.type = 'button';
  addBtn.innerHTML = '<div class="home-friend-avatar-wrap"></div><div class="home-friend-name">Add Friend</div>';
  addBtn.addEventListener('click', () => { navigate('friends'); setTimeout(() => $('friend-username').focus(), 80); });
  row.appendChild(addBtn);
  for (const f of state.friendsCache) {
    const prof = f.profile;
    if (!prof) continue;
    const btn = document.createElement('button');
    btn.className = 'home-friend';
    btn.type = 'button';
    const wrap = document.createElement('div');
    wrap.className = 'home-friend-avatar-wrap';
    if (state.presenceByUser[prof.id]) { const dot = document.createElement('div'); dot.className = 'home-friend-online'; wrap.appendChild(dot); }
    const nameEl = document.createElement('div');
    nameEl.className = 'home-friend-name';
    nameEl.textContent = prof.username;
    btn.appendChild(wrap); btn.appendChild(nameEl);
    row.appendChild(btn);
    mountAvatar3D(wrap, prof.avatar_colors, { autoRotate: true, equipped: prof.equipped_items || {} });
    btn.addEventListener('click', () => showPlayerProfile(prof.id));
  }
}

async function showPlayerProfile(userId) {
  openUserProfilePage(userId);
}

function closePlayerModal() {
  state.avatarViewers.get($('player-modal-avatar'))?.dispose?.();
  state.avatarViewers.delete($('player-modal-avatar'));
  $('player-modal').classList.remove('open');
}
$('player-modal-close').addEventListener('click', closePlayerModal);
$('player-modal').addEventListener('click', (e) => { if (e.target.id === 'player-modal') closePlayerModal(); });

function initDMChannel(){
  if (state.dmChannel) return;
  state.dmChannel = sb.channel('dm-global').on('postgres_changes',
    { event: 'INSERT', schema: 'public', table: 'direct_messages' },
    (payload) => {
      const m = payload.new;
      const me = state.user?.id;
      if (!me) return;
      if (m.sender_id !== me && m.receiver_id !== me) return;
      const otherId = m.sender_id === me ? m.receiver_id : m.sender_id;
      if (!state.dmConversations[otherId]) state.dmConversations[otherId] = [];
      const arr = state.dmConversations[otherId];

      if (arr.some(x => x.id === m.id)) return;

      if (m.sender_id === me) {
        const tempIdx = arr.findIndex(x =>
          x._optimistic && x.text === m.text && x.receiver_id === m.receiver_id
        );
        if (tempIdx >= 0) {
          arr[tempIdx] = m;
          state._sentMsgIds.add(m.id);
          state.dmLastMessage[otherId] = m;
          if (state.dmActiveFriend === otherId) renderDMConversation(otherId);
          renderDMFriendList();
          return;
        }
        if (state._sentMsgIds.has(m.id)) return;
      }

      arr.push(m);
      state.dmLastMessage[otherId] = m;
      if (m.receiver_id === me && state.dmActiveFriend !== otherId) {
        state.dmUnread[otherId] = (state.dmUnread[otherId] || 0) + 1;
      }
      if (m.receiver_id === me && state.dmActiveFriend === otherId) markDMRead(otherId);
      renderDMFriendList();
      if (state.dmActiveFriend === otherId) renderDMConversation(otherId, true);
      updateDMBadge();
    }
  ).subscribe();
}

function initFriendRealtime() {
  if (state.friendChannel || !state.user) return;
  const me = state.user.id;

  state.friendChannel = sb.channel('friend-realtime-' + me)
    .on('postgres_changes',
      { event: '*', schema: 'public', table: 'friend_requests' },
      (payload) => {
        const row = payload.new || payload.old;
        if (!row) return;
        if (row.sender_id !== me && row.receiver_id !== me) return;

        clearTimeout(state._friendRefreshTimer);
        state._friendRefreshTimer = setTimeout(async () => {
          try {
            await refreshFriendsData();
            updateRequestBadge();

            if (state.currentPage === 'friends') renderFriendsPage();
            if (state.currentPage === 'home') renderHome();
            if (state.currentPage === 'messages') renderDMFriendList();

            if (state.currentPage === 'userprofile' && state.currentUserProfileId) {
              renderUserProfilePage(state.currentUserProfileId, false);
            }

            if (payload.eventType === 'UPDATE' && payload.new?.status === 'accepted') {
              const otherId = payload.new.sender_id === me ? payload.new.receiver_id : payload.new.sender_id;
              const other = state.friendsCache.find(f => f.profile?.id === otherId);
              if (other?.profile) showToast(other.profile.username + ' accepted your friend request!', 'success');
            }
          } catch (e) {
            console.warn('friend realtime refresh', e);
          }
        }, 250);
      }
    ).subscribe();
}

async function loadAllDMs(){
  if (!state.user) return;
  const me = state.user.id;
  const { data, error } = await sb.from('direct_messages').select('*').or('sender_id.eq.' + me + ',receiver_id.eq.' + me).order('created_at', { ascending: false }).limit(500);
  if (error) { console.warn(error); return; }
  if (data) data.reverse();
  state.dmConversations = {}; state.dmLastMessage = {}; state.dmUnread = {};
  for (const m of (data || [])) {
    const otherId = m.sender_id === me ? m.receiver_id : m.sender_id;
    if (!state.dmConversations[otherId]) state.dmConversations[otherId] = [];
    state.dmConversations[otherId].push(m);
    state.dmLastMessage[otherId] = m;
    if (m.receiver_id === me && !m.read_at) state.dmUnread[otherId] = (state.dmUnread[otherId] || 0) + 1;
  }
  const friendIds = state.friendsCache.map(f => f.profile?.id).filter(Boolean);
  const convIds = Object.keys(state.dmConversations);
  const allIds = Array.from(new Set([...friendIds, ...convIds]));
  if (allIds.length) {
    const { data: profs } = await sb.from('profiles').select('*').in('id', allIds);
    for (const p of (profs || [])) { p.avatar_colors = normalizeAvatarColors(p.avatar_colors); state.dmFriendCache[p.id] = p; }
  }
}
async function markDMRead(friendId){
  if (!state.user || !state.dmUnread[friendId]) return;
  state.dmUnread[friendId] = 0;
  try { await sb.from('direct_messages').update({ read_at: new Date().toISOString() }).eq('sender_id', friendId).eq('receiver_id', state.user.id).is('read_at', null); } catch (e) {}
  updateDMBadge(); renderDMFriendList();
}
function updateDMBadge(){
  let total = 0;
  for (const id in state.dmUnread) total += state.dmUnread[id];
  const badge = $('nav-dm-badge');
  if (badge) { badge.textContent = total; badge.style.display = total > 0 ? 'inline-block' : 'none'; }
}
function renderDMFriendList(){
  const listEl = $('dm-friend-list');
  if (!listEl) return;
  listEl.innerHTML = '';
  const friends = state.friendsCache.map(f => f.profile).filter(Boolean);
  friends.unshift({ id: 'system', username: 'System', is_system: true });
  $('dm-friends-count').textContent = String(friends.length);
  $('dm-total-count').textContent = friends.filter(f => state.dmLastMessage[f.id] || f.id === 'system').length + ' conversations';
  
  for (const f of friends) {
    const btn = document.createElement('button');
    btn.className = 'dm-friend-item' + (state.dmActiveFriend === f.id ? ' active' : '');
    btn.type = 'button';
    
    let avatarHtml, lastText, lastTime;
    if (f.id === 'system') {
       avatarHtml = '<div class="dm-friend-avatar" style="background:#1f4d8f;color:#ffdd00;display:flex;align-items:center;justify-content:center;font-weight:900;font-size:18px">M</div>';
       lastText = 'Notifications & Updates';
       lastTime = '';
    } else {
       avatarHtml = '<div class="dm-friend-avatar"></div>';
       const last = state.dmLastMessage[f.id];
       lastText = last ? (last.sender_id === state.user.id ? 'You: ' : '') + last.text : 'No messages yet';
       lastTime = last ? fmtAgo(last.created_at) : '';
    }
    
    const unread = state.dmUnread[f.id] || 0;
    
    btn.innerHTML = avatarHtml +
      '<div class="dm-friend-meta">' +
        '<div class="row1"><div class="dm-friend-name">' + esc(f.username) + '</div><div class="dm-friend-time">' + esc(lastTime) + '</div></div>' +
        '<div class="dm-friend-preview' + (unread ? ' unread' : '') + '">' + esc(lastText) + (unread ? '<span class="dm-unread-badge">' + unread + '</span>' : '') + '</div>' +
      '</div>';
      
    listEl.appendChild(btn);
    
    if (f.id !== 'system') {
      const av = btn.querySelector('.dm-friend-avatar');
      const cc = document.createElement('div'); cc.style.cssText = 'position:absolute;inset:0'; av.insertBefore(cc, av.firstChild);
      mountAvatar3D(cc, f.avatar_colors, { autoRotate: false, equipped: f.equipped_items || {} });
    }
    
    btn.addEventListener('click', () => openDMWith(f.id));
  }
}
async function openDMWith(friendId){
  if (state.dmDay && state.dmDay.friendId !== friendId) state.dmDay = null;
  state.dmCal.open = false;
  state.dmActiveFriend = friendId;

  if (friendId === 'system') {
    try {
      await sb.from('system_notifications').update({ read_at: new Date().toISOString() }).eq('user_id', state.user.id).is('read_at', null);
    } catch(e) {}
    renderDMFriendList();
    renderDMConversation(friendId);
    return;
  }

  await markDMRead(friendId);
  renderDMFriendList();
  renderDMConversation(friendId);
}
function pad2(n){ return String(n).padStart(2, '0'); }
function dayKey(d){ const x = new Date(d); return x.getFullYear() + '-' + pad2(x.getMonth() + 1) + '-' + pad2(x.getDate()); }
function dayStart(d){ const x = new Date(d); x.setHours(0, 0, 0, 0); return x; }
function fmtDayDivider(d){
  const k = dayKey(d), now = new Date(), y = new Date(); y.setDate(y.getDate() - 1);
  if (k === dayKey(now)) return 'Today';
  if (k === dayKey(y)) return 'Yesterday';
  return new Date(d).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
}
function fmtDayLong(d){ return new Date(d).toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' }); }
const DM_CAL_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>';

function dmPairFilter(friendId){
  const me = state.user.id;
  return 'and(sender_id.eq.' + me + ',receiver_id.eq.' + friendId + '),and(sender_id.eq.' + friendId + ',receiver_id.eq.' + me + ')';
}

function dmDayMessages(friendId){
  const day = state.dmDay;
  if (!day || day.friendId !== friendId) return [];
  const k = dayKey(day.date);
  const byId = new Map();
  for (const m of day.messages) byId.set(m.id, m);
  for (const m of (state.dmConversations[friendId] || [])) if (dayKey(m.created_at) === k && !byId.has(m.id)) byId.set(m.id, m);
  return Array.from(byId.values()).sort((a, b) => new Date(a.created_at) - new Date(b.created_at));
}

function appendDMBubble(container, m){
  const div = document.createElement('div');
  const self = m.sender_id === state.user.id;
  div.className = 'dm-msg ' + (self ? 'self' : 'other');
  div.innerHTML = esc(m.text) + '<div class="dm-msg-time">' + esc(fmtTime(m.created_at)) + '</div>';
  container.appendChild(div);
}

function renderDMMessagesArea(friendId){
  const msgEl = $('dm-messages');
  if (!msgEl) return;
  const day = (state.dmDay && state.dmDay.friendId === friendId) ? state.dmDay : null;
  const banner = $('dm-day-banner'), inputRow = $('dm-input-row');
  msgEl.innerHTML = '';

  if (day) {
    const list = dmDayMessages(friendId);
    banner.style.display = 'block';
    banner.innerHTML = '<div class="dm-day-banner"><span>Messages from <b>' + esc(fmtDayLong(day.date)) + '</b>' + (day.loading ? ' &middot; loading...' : ' &middot; ' + list.length + (list.length === 1 ? ' message' : ' messages')) + '</span><button type="button" id="dm-day-back">Back to conversation</button></div>';
    $('dm-day-back').addEventListener('click', () => closeDMDay(friendId));
    if (inputRow) inputRow.style.display = 'none';
    if (!list.length) msgEl.innerHTML = '<div class="dm-empty" style="flex:0">' + (day.loading ? 'Loading...' : 'No messages on this day.') + '</div>';
    for (const m of list) appendDMBubble(msgEl, m);
    msgEl.scrollTop = 0;
  } else {
    banner.style.display = 'none';
    banner.innerHTML = '';
    if (inputRow) inputRow.style.display = '';
    const messages = state.dmConversations[friendId] || [];
    if (!messages.length) {
      msgEl.innerHTML = '<div class="dm-empty" style="flex:0">No messages yet.</div>';
    } else {
      let lastKey = null;
      for (const m of messages) {
        const k = dayKey(m.created_at);
        if (k !== lastKey) {
          lastKey = k;
          const sep = document.createElement('div');
          sep.className = 'dm-day-sep';
          sep.title = 'Show only this day';
          sep.textContent = fmtDayDivider(m.created_at);
          sep.addEventListener('click', () => openDMDay(friendId, new Date(m.created_at)));
          msgEl.appendChild(sep);
        }
        appendDMBubble(msgEl, m);
      }
      msgEl.scrollTop = msgEl.scrollHeight;
    }
  }
  const calBtn = $('dm-cal-btn');
  if (calBtn) calBtn.classList.toggle('active', !!day);
}

async function openDMDay(friendId, date){
  const start = dayStart(date), end = new Date(start);
  end.setDate(end.getDate() + 1);
  state.dmCal.open = false;
  const pop = $('dm-cal-pop'); if (pop) pop.style.display = 'none';
  state.dmDay = { friendId, date: start, messages: [], loading: true };
  renderDMMessagesArea(friendId);

  const { data, error } = await sb.from('direct_messages').select('*')
    .or(dmPairFilter(friendId))
    .gte('created_at', start.toISOString()).lt('created_at', end.toISOString())
    .order('created_at', { ascending: true }).limit(1000);

  const cur = state.dmDay;
  if (!cur || cur.friendId !== friendId || cur.date.getTime() !== start.getTime()) return;
  cur.loading = false;
  if (error) { console.warn(error); showToast('Could not load that day', 'error'); }
  else cur.messages = data || [];
  renderDMMessagesArea(friendId);
}

function closeDMDay(friendId){
  state.dmDay = null;
  renderDMMessagesArea(friendId);
}

async function toggleDMCalendar(friendId){
  const cal = state.dmCal;
  const pop = $('dm-cal-pop');
  if (!pop) return;
  if (cal.open && cal.friendId === friendId) { cal.open = false; pop.style.display = 'none'; return; }
  const base = (state.dmDay && state.dmDay.friendId === friendId) ? state.dmDay.date : new Date();
  cal.open = true; cal.friendId = friendId; cal.year = base.getFullYear(); cal.month = base.getMonth();
  await loadDMCalMonth(friendId);
}

async function loadDMCalMonth(friendId){
  const cal = state.dmCal;
  const { year, month } = cal;
  cal.loading = true; cal.marks = new Set();
  renderDMCalendar(friendId);
  const start = new Date(year, month, 1), end = new Date(year, month + 1, 1);
  const { data, error } = await sb.from('direct_messages').select('created_at')
    .or(dmPairFilter(friendId))
    .gte('created_at', start.toISOString()).lt('created_at', end.toISOString()).limit(5000);
  if (!cal.open || cal.friendId !== friendId || cal.year !== year || cal.month !== month) return;
  const marks = new Set();
  if (error) console.warn(error);
  for (const m of (data || [])) marks.add(new Date(m.created_at).getDate());
  for (const m of (state.dmConversations[friendId] || [])) {
    const d = new Date(m.created_at);
    if (d.getFullYear() === year && d.getMonth() === month) marks.add(d.getDate());
  }
  cal.marks = marks; cal.loading = false;
  renderDMCalendar(friendId);
}

function renderDMCalendar(friendId){
  const cal = state.dmCal, pop = $('dm-cal-pop');
  if (!pop) return;
  if (!cal.open || cal.friendId !== friendId) { pop.style.display = 'none'; return; }
  pop.style.display = 'block';
  const now = new Date();
  const first = new Date(cal.year, cal.month, 1);
  const daysInMonth = new Date(cal.year, cal.month + 1, 0).getDate();
  const label = first.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  const atCurrent = cal.year > now.getFullYear() || (cal.year === now.getFullYear() && cal.month >= now.getMonth());
  const sel = (state.dmDay && state.dmDay.friendId === friendId) ? state.dmDay.date : null;

  let html = '<div class="dm-cal-head"><button type="button" id="dm-cal-prev">&lsaquo;</button><span>' + esc(label) + '</span><button type="button" id="dm-cal-next"' + (atCurrent ? ' disabled' : '') + '>&rsaquo;</button></div>';
  html += '<div class="dm-cal-grid">' + ['S', 'M', 'T', 'W', 'T', 'F', 'S'].map(d => '<div class="dm-cal-dow">' + d + '</div>').join('');
  for (let i = 0; i < first.getDay(); i++) html += '<div></div>';
  for (let d = 1; d <= daysInMonth; d++) {
    const has = cal.marks.has(d);
    const isToday = cal.year === now.getFullYear() && cal.month === now.getMonth() && d === now.getDate();
    const isSel = sel && sel.getFullYear() === cal.year && sel.getMonth() === cal.month && sel.getDate() === d;
    html += '<button type="button" class="dm-cal-day' + (has ? ' has' : '') + (isToday ? ' today' : '') + (isSel ? ' sel' : '') + '"' + (has ? ' data-d="' + d + '"' : ' disabled') + '>' + d + '</button>';
  }
  html += '</div><div class="dm-cal-foot"><span>' + (cal.loading ? 'Loading...' : 'Highlighted days have messages') + '</span><button type="button" id="dm-cal-today">This month</button></div>';
  pop.innerHTML = html;

  $('dm-cal-prev').addEventListener('click', () => { cal.month--; if (cal.month < 0) { cal.month = 11; cal.year--; } loadDMCalMonth(friendId); });
  $('dm-cal-next').addEventListener('click', () => { cal.month++; if (cal.month > 11) { cal.month = 0; cal.year++; } loadDMCalMonth(friendId); });
  $('dm-cal-today').addEventListener('click', () => { cal.year = now.getFullYear(); cal.month = now.getMonth(); loadDMCalMonth(friendId); });
  pop.querySelectorAll('.dm-cal-day.has').forEach(b => b.addEventListener('click', () => openDMDay(friendId, new Date(cal.year, cal.month, parseInt(b.dataset.d, 10)))));
}

document.addEventListener('click', (e) => {
  if (!state.dmCal.open) return;
  const pop = $('dm-cal-pop'), btn = $('dm-cal-btn');
  if (pop && pop.contains(e.target)) return;
  if (btn && btn.contains(e.target)) return;
  state.dmCal.open = false;
  if (pop) pop.style.display = 'none';
});

async function renderDMConversation(friendId){
  const convEl = $('dm-conv');
  if (!convEl) return;

  if (friendId === 'system') {
    convEl.innerHTML =
      '<div class="dm-conv-header">' +
        '<div class="dm-friend-avatar" style="background:#1f4d8f;color:#ffdd00;display:flex;align-items:center;justify-content:center;font-weight:900;font-size:22px">M</div>' +
        '<div class="dm-conv-header-info"><div class="dm-conv-header-name">System</div><div class="dm-conv-header-status online">Notification Center</div></div>' +
      '</div>' +
      '<div class="dm-messages" id="dm-messages"><div class="dm-empty">Loading...</div></div>';

    const [annRes, notRes] = await Promise.all([
      sb.from('system_announcements').select('*').order('created_at', { ascending: false }).limit(30),
      sb.from('system_notifications').select('*').eq('user_id', state.user.id).order('created_at', { ascending: false }).limit(50)
    ]);

    const msgs = [
      ...(annRes.data || []).map(m => ({ ...m, is_announcement: true })),
      ...(notRes.data || []).map(m => ({ ...m, is_announcement: false }))
    ].sort((a, b) => new Date(a.created_at) - new Date(b.created_at));

    const msgEl = $('dm-messages');
    msgEl.innerHTML = '';
    if (!msgs.length) {
      msgEl.innerHTML = '<div class="dm-empty">No notifications yet.</div>';
      return;
    }

    for (const m of msgs) {
      const div = document.createElement('div');
      div.className = 'dm-msg other';
      div.style.maxWidth = '85%';
      div.style.background = m.is_announcement ? '#fff8e0' : '#e8f2ff';
      div.style.border = '1px solid ' + (m.is_announcement ? '#ecd9a0' : '#c8d8e8');
      div.innerHTML = 
        '<div style="font-weight:bold;font-size:11px;margin-bottom:4px;color:' + (m.is_announcement ? '#8a6a00' : '#1a4a9c') + '">' + esc(m.title) + '</div>' +
        '<div style="color:#333">' + esc(m.message) + '</div>' +
        '<div class="dm-msg-time">' + esc(fmtTime(m.created_at)) + '</div>';
      msgEl.appendChild(div);
    }
    msgEl.scrollTop = msgEl.scrollHeight;
    return;
  }

  const f = state.dmFriendCache[friendId] || state.friendsCache.find(x => x.profile?.id === friendId)?.profile;
  if (!f) { convEl.innerHTML = '<div class="dm-empty">Friend not found</div>'; return; }
  const online = !!state.presenceByUser[friendId];
  convEl.innerHTML =
    '<div class="dm-conv-header"><div class="dm-friend-avatar">' + (online ? '<div class="online-dot"></div>' : '') + '</div><div class="dm-conv-header-info"><div class="dm-conv-header-name">' + esc(f.username) + '</div><div class="dm-conv-header-status' + (online ? ' online' : '') + '">' + (online ? 'Online' : 'Offline') + '</div></div>' +
      '<button type="button" class="dm-cal-btn" id="dm-cal-btn" title="Browse messages by day">' + DM_CAL_ICON + '</button></div>' +
    '<div id="dm-day-banner" style="display:none"></div>' +
    '<div class="dm-messages" id="dm-messages"></div>' +
    '<div class="dm-input-row" id="dm-input-row"><input type="text" id="dm-input" placeholder="Message..." maxlength="500" autocomplete="off" /><button id="dm-send">Send</button></div>' +
    '<div class="dm-cal-pop" id="dm-cal-pop" style="display:none"></div>';
  const av = convEl.querySelector('.dm-friend-avatar');
  const cc = document.createElement('div'); cc.style.cssText = 'position:absolute;inset:0'; av.insertBefore(cc, av.firstChild);
  mountAvatar3D(cc, f.avatar_colors, { autoRotate: false, equipped: f.equipped_items || {} });

  renderDMMessagesArea(friendId);
  if (state.dmCal.open && state.dmCal.friendId === friendId) renderDMCalendar(friendId);
  $('dm-cal-btn').addEventListener('click', () => toggleDMCalendar(friendId));

  const input = $('dm-input'), send = $('dm-send');
  const doSend = async () => { const text = input.value.trim(); if (!text) return; input.value = ''; await sendDM(friendId, text); };
  send.addEventListener('click', doSend);
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doSend(); } });
  if (!state.dmDay) setTimeout(() => input.focus(), 60);
}

async function sendDM(friendId, text){
  if (!state.user || !state.profile) return;

  const tempId = 'tmp_' + Date.now() + '_' + Math.random().toString(36).slice(2,6);
  const opt = {
    id: tempId,
    sender_id: state.user.id,
    receiver_id: friendId,
    text,
    read_at: null,
    created_at: new Date().toISOString(),
    _optimistic: true
  };

  if (!state.dmConversations[friendId]) state.dmConversations[friendId] = [];
  const arr = state.dmConversations[friendId];
  arr.push(opt);
  state.dmLastMessage[friendId] = opt;
  if (state.dmActiveFriend === friendId) renderDMConversation(friendId);
  renderDMFriendList();

  const { data, error } = await sb.from('direct_messages')
    .insert({ sender_id: state.user.id, receiver_id: friendId, text })
    .select().single();

  if (error) {
    console.warn(error);
    const i = arr.findIndex(m => m.id === tempId);
    if (i >= 0) arr.splice(i, 1);
    if (state.dmActiveFriend === friendId) renderDMConversation(friendId);
    renderDMFriendList();
    showToast('Failed to send message', 'error');
    return;
  }

  state._sentMsgIds.add(data.id);

  const i = arr.findIndex(m => m.id === tempId || (m._optimistic && m.text === text));
  if (i >= 0) {
    arr[i] = data;
  } else if (!arr.some(m => m.id === data.id)) {
    arr.push(data);
  }
  state.dmLastMessage[friendId] = data;
  if (state.dmActiveFriend === friendId) renderDMConversation(friendId);
  renderDMFriendList();
}

function joinPresence() {
  if (!state.user) return;
  if (state.presenceChannel) {
    try { sb.removeChannel(state.presenceChannel); } catch (e) {}
    state.presenceChannel = null;
  }
  state.presenceChannel = sb.channel('online-players', { config: { presence: { key: state.user.id } } });
  state.presenceChannel.on('presence', { event: 'sync' }, () => {
    const p = state.presenceChannel.presenceState();
    const counts = {}; const byUser = {}; let total = 0;
    for (const key in p) {
      const metas = p[key]; if (!Array.isArray(metas)) continue;
      for (const m of metas) { total++; byUser[key] = m; const g = m && m.game; if (g) counts[g] = (counts[g] || 0) + 1; }
    }
    state.playerCount = total; state.gameCounts = counts; state.presenceByUser = byUser;
    updatePlayerCounts(); updateHomeOnlineStat(); renderDMFriendList();
  }).subscribe(async (status) => {
    if (status === 'SUBSCRIBED') {
      try { await state.presenceChannel.track({ username: state.profile?.username || 'unknown', game: null, online_at: new Date().toISOString() }); } catch (e) {}
    }
  });
}

function setUrl(path, replace) {
  try {
    if (replace) history.replaceState({ path }, '', path);
    else history.pushState({ path }, '', path);
  } catch (e) { }
}

function handleUrlOnLoad() {
  const path = location.pathname;
  if (path.startsWith('/profile/')) {
    const id = path.slice('/profile/'.length).replace(/\/$/, '');
    if (id) { openUserProfilePage(id, false); return true; }
  } else if (path.startsWith('/item/')) {
    const itemId = path.slice('/item/'.length).replace(/\/$/, '');
    if (itemId) { openItemDetail(itemId, false); return true; }
  }
  return false;
}

window.addEventListener('popstate', () => {
  if (!handleUrlOnLoad()) {
    state.currentUserProfileId = null;
    state.currentItemDetail = null;
    navigate('home');
    setUrl('/', true);
  }
});

function openItemDetail(itemId, pushUrl = true) {
  const item = state.allStoreItems.find(i => i.id === itemId) || getStoreItem(itemId);
  if (!item) { showToast('Item not found', 'error'); return; }

  state.currentItemDetail = item;
  state.tryOnActive = false;

  renderItemDetail();
  navigate('itemdetail');

  if (pushUrl) setUrl('/item/' + item.id);
}

function applyItemToEquipped(equipped, item) {
  const slot = slotForItem(item);
  if (isAttachmentSlot(slot)) {
    if (!Array.isArray(equipped[slot])) equipped[slot] = [];
    if (!equipped[slot].includes(item.id)) equipped[slot].push(item.id);
  } else if (slot === FACE_SLOT) {
    equipped.face = item.id;
  } else {
    equipped[slot] = item.id;
  }
}

function renderItemDetail() {
  const item = state.currentItemDetail;
  if (!item) return;

  $('itemdetail-panel-title').textContent = item.name || 'Item Details';
  $('itemdetail-name').textContent = item.name || 'Untitled';
  $('itemdetail-author').textContent = item.author_name || 'unknown';
  $('itemdetail-category').textContent = item.category || 'accessory';
  $('itemdetail-created').textContent = 'Created ' + fmtDate(item.created_at);
  $('itemdetail-updated').textContent = 'Updated ' + fmtAgo(item.updated_at || item.created_at);
  $('itemdetail-price').textContent = (item.price || 0).toLocaleString();
  $('itemdetail-cat').textContent = item.category || 'accessory';
  $('itemdetail-pub').textContent = item.is_published ? 'Yes' : 'No';
  $('itemdetail-balance').textContent = state.blox.toLocaleString() + ' Blox';
  $('itemdetail-desc').textContent = item.description || '';

  $('itemdetail-sales').textContent = '...';
  sb.from('profiles')
    .select('*', { count: 'exact', head: true })
    .contains('owned_items', [item.id])
    .then(({ count, error }) => {
      if (error) { $('itemdetail-sales').textContent = '—'; return; }
      $('itemdetail-sales').textContent = (count || 0).toLocaleString();
    })
    .catch(() => { $('itemdetail-sales').textContent = '—'; });

  const tryBtn = $('itemdetail-tryon');
  const buyBtn = $('itemdetail-buy');
  const isMine = item.user_id === state.user?.id;
  const owned = isOwned(item.id);
  const equipped = isEquipped(item.id);

  tryBtn.textContent = state.tryOnActive ? 'Remove Try On' : 'Try On';
  tryBtn.classList.toggle('active', state.tryOnActive);

  buyBtn.className = 'btn-buy-detail';
  buyBtn.disabled = false;

  if (isMine) {
    buyBtn.textContent = 'Your Item';
    buyBtn.className = 'btn-own-detail';
    buyBtn.disabled = true;
  } else if (owned) {
    buyBtn.textContent = equipped ? 'Unequip' : 'Equip';
    buyBtn.className = equipped ? 'btn-own-detail' : 'btn-buy-detail';
  } else {
    buyBtn.textContent = state.blox >= (item.price || 0) ? ('Buy for ' + (item.price || 0)) : 'Not enough Blox';
    buyBtn.disabled = state.blox < (item.price || 0);
  }

  renderItemDetailHero();
}

function renderItemDetailHero() {
  const item = state.currentItemDetail;
  const hero = $('itemdetail-hero');
  if (!hero || !item) return;

  state.avatarViewers.get(hero)?.dispose?.();
  state.avatarViewers.delete(hero);
  hero.innerHTML = '';

  if (state.tryOnActive) {
    const equippedCopy = JSON.parse(JSON.stringify(state.equipped || {}));
    applyItemToEquipped(equippedCopy, item);
    mountAvatar3D(hero, state.profile.avatar_colors, {
      autoRotate: true,
      interactive: true,
      equipped: equippedCopy
    });
  } else {
    mountItemThumb(hero, item);
  }
}

async function openUserProfilePage(userIdOrDisplayId, pushUrl = true) {
  navigate('userprofile');
  await renderUserProfilePage(userIdOrDisplayId, pushUrl);
}

async function renderUserProfilePage(userIdOrDisplayId, pushUrl = true) {
  const avEl = $('userprofile-avatar');
  avEl.innerHTML = '<div class="loading">Loading...</div>';

  const idStr = String(userIdOrDisplayId);
  let query = sb.from('profiles').select('*');
  if (idStr.length === 36 && idStr.includes('-')) {
    query = query.eq('id', idStr);
  } else {
    const num = parseInt(idStr, 10);
    if (!isFinite(num)) {
      $('userprofile-name').textContent = 'Invalid ID';
      avEl.innerHTML = '<div class="loading">Invalid profile ID</div>';
      return;
    }
    query = query.eq('display_id', num);
  }

  const { data: prof, error } = await query.maybeSingle();
  if (error || !prof) {
    $('userprofile-name').textContent = 'User not found';
    avEl.innerHTML = '<div class="loading">Not found</div>';
    $('userprofile-actions').innerHTML = '';
    $('userprofile-equipped').innerHTML = '<div class="empty-note">—</div>';
    $('userprofile-games').innerHTML = '<div class="empty-note">—</div>';
    return;
  }

  prof.avatar_colors = normalizeAvatarColors(prof.avatar_colors);
  state.currentUserProfileId = prof.id;

  if (pushUrl) setUrl('/profile/' + (prof.display_id || prof.id));

  $('userprofile-panel-title').textContent = '@' + prof.username;
  $('userprofile-name').innerHTML = esc(prof.username) + (prof.is_adm ? ' ' + admBadge('lg') : '');
  $('userprofile-id').textContent = '#' + (prof.display_id || '0');
  $('userprofile-joined').textContent = fmtDate(prof.created_at);
  $('userprofile-blox').textContent = prof.blox == null ? '—' : Number(prof.blox).toLocaleString('pt-BR');

  const publicBadges=await loadProfileBadges(prof.id);
  if (prof.is_adm === true) publicBadges.administrator = true;
  if (prof.is_official === true) publicBadges.official = true;
  renderProfileBadges('userprofile-badges-list','userprofile-badges-count',publicBadges);

  state.avatarViewers.get(avEl)?.dispose?.();
  state.avatarViewers.delete(avEl);
  avEl.innerHTML = '';
  await mountAvatar3D(avEl, prof.avatar_colors, {
    autoRotate: true,
    interactive: true,
    equipped: prof.equipped_items || {}
  });

  const actionsEl = $('userprofile-actions');
  actionsEl.innerHTML = '';

  const isMe = prof.id === state.user?.id;

  if (isMe) {
    const editBtn = document.createElement('button');
    editBtn.textContent = 'Edit My Avatar';
    editBtn.style.background = 'linear-gradient(180deg,#4a7ab8,#356198)';
    editBtn.style.color = '#fff';
    editBtn.style.borderColor = '#6b9cd8';
    editBtn.addEventListener('click', () => navigate('avatar'));
    actionsEl.appendChild(editBtn);
  } else {
    const isFriend = state.friendsCache.some(f => f.profile?.id === prof.id);
    const isIncoming = state.incomingCache.some(r => r.sender_id === prof.id);
    const isOutgoing = state.outgoingCache.some(r => r.receiver_id === prof.id);

    if (isFriend) {
      const msgBtn = document.createElement('button');
      msgBtn.textContent = 'Send Message';
      msgBtn.style.background = 'linear-gradient(180deg,#6dd36d,#4a9948)';
      msgBtn.style.color = '#fff';
      msgBtn.style.borderColor = '#7cdd7c';
      msgBtn.addEventListener('click', () => {
        navigate('messages');
        setTimeout(() => openDMWith(prof.id), 80);
      });
      actionsEl.appendChild(msgBtn);

      const rmBtn = document.createElement('button');
      rmBtn.textContent = 'Remove Friend';
      rmBtn.style.background = 'linear-gradient(180deg,#e8e8e8,#d0d0d0)';
      rmBtn.style.color = '#333';
      rmBtn.style.borderColor = '#f0f0f0';
      rmBtn.addEventListener('click', async () => {
        if (!confirm('Remove ' + prof.username + ' from friends?')) return;
        const { error } = await sb.rpc('remove_friend', { other_id: prof.id });
        if (error) { showToast('Error: ' + error.message, 'error'); return; }
        showToast('Removed', 'success');
        await refreshFriendsData();
        renderUserProfilePage(prof.display_id || prof.id, false);
      });
      actionsEl.appendChild(rmBtn);
    } else if (isIncoming) {
      const acceptBtn = document.createElement('button');
      acceptBtn.textContent = 'Accept Request';
      acceptBtn.style.background = 'linear-gradient(180deg,#6dd36d,#4a9948)';
      acceptBtn.style.color = '#fff';
      acceptBtn.style.borderColor = '#7cdd7c';
      acceptBtn.addEventListener('click', async () => {
        const req = state.incomingCache.find(r => r.sender_id === prof.id);
        if (!req) return;
        const { error } = await sb.rpc('respond_friend_request', { req_id: req.id, accept: true });
        if (error) { showToast('Error: ' + error.message, 'error'); return; }
        showToast('Friend added', 'success');
        await refreshFriendsData();
        renderUserProfilePage(prof.display_id || prof.id, false);
      });
      actionsEl.appendChild(acceptBtn);
    } else if (isOutgoing) {
      const pendBtn = document.createElement('button');
      pendBtn.textContent = 'Request Pending';
      pendBtn.disabled = true;
      pendBtn.style.background = 'linear-gradient(180deg,#ffe0a0,#f0b800)';
      pendBtn.style.color = '#663300';
      pendBtn.style.borderColor = '#ffe680';
      pendBtn.style.opacity = '.7';
      actionsEl.appendChild(pendBtn);
    } else {
      const addBtn = document.createElement('button');
      addBtn.textContent = 'Add Friend';
      addBtn.style.background = 'linear-gradient(180deg,#6dd36d,#4a9948)';
      addBtn.style.color = '#fff';
      addBtn.style.borderColor = '#7cdd7c';
      addBtn.addEventListener('click', async () => {
        addBtn.disabled = true;
        addBtn.textContent = 'Sending...';
        const { data, error } = await sb.rpc('send_friend_request', { target_username: prof.username });
        if (error || (data && data.error)) {
          const msg = (data && data.error) || (error && error.message) || 'Error';
          showToast(typeof msg === 'string' ? msg : 'Error', 'error');
          addBtn.disabled = false;
          addBtn.textContent = 'Add Friend';
          return;
        }
        showToast('Friend request sent', 'success');
        await refreshFriendsData();
        renderUserProfilePage(prof.display_id || prof.id, false);
      });
      actionsEl.appendChild(addBtn);
    }
  }

  const eqEl = $('userprofile-equipped');
  const equipped = migrateEquipped(prof.equipped_items);
  const rows = [];

  const faceId = equipped.face || 'default_face';
  const faceItem = getStoreItem(faceId);
  if (faceItem) rows.push({ slot: 'Face', name: faceItem.name });

  for (const slot of ATTACH_SLOTS) {
    const arr = Array.isArray(equipped[slot]) ? equipped[slot] : [];
    for (const id of arr) {
      const it = getStoreItem(id);
      if (it) rows.push({ slot, name: it.name });
    }
  }
  for (const slot of ['shirt', 'tshirt', 'pants']) {
    const id = equipped[slot];
    if (!id) continue;
    const it = getStoreItem(id);
    if (it) rows.push({ slot, name: it.name });
  }

  $('userprofile-equipped-count').textContent = rows.length + (rows.length === 1 ? ' item' : ' items');
  if (!rows.length) {
    eqEl.innerHTML = '<div class="empty-note">Nothing equipped.</div>';
  } else {
    eqEl.innerHTML = rows.map(r =>
      '<div class="row"><b>' + esc(r.slot) + '</b><span>' + esc(r.name) + '</span></div>'
    ).join('');
  }

  const gamesEl = $('userprofile-games');
  const userGames = (state.gamesCache || []).filter(g => g.author_id === prof.id);
  $('userprofile-games-count').textContent = userGames.length + (userGames.length === 1 ? ' game' : ' games');
  if (!userGames.length) {
    gamesEl.innerHTML = '<div class="empty-note">No games yet.</div>';
  } else {
    gamesEl.innerHTML = userGames.map(g =>
      '<div class="row" data-gid="' + esc(g.id) + '">' +
        '<b>' + esc(g.name) + '</b>' +
        '<span>' + (g.featured ? 'FEATURED' : '') + '</span>' +
      '</div>'
    ).join('');
    gamesEl.querySelectorAll('.row').forEach(row => {
      row.addEventListener('click', () => {
        const g = state.gamesCache.find(x => x.id === row.dataset.gid);
        if (g) openGameDetail(g);
      });
    });
  }
}

$('itemdetail-back').addEventListener('click', () => {
  state.tryOnActive = false;
  state.currentItemDetail = null;
  navigate('catalog');
  setUrl('/', true);
});

$('itemdetail-tryon').addEventListener('click', () => {
  state.tryOnActive = !state.tryOnActive;
  renderItemDetail();
});

$('itemdetail-buy').addEventListener('click', () => {
  const item = state.currentItemDetail;
  if (!item) return;
  const isMine = item.user_id === state.user?.id;
  if (isMine) return;
  if (isOwned(item.id)) {
    equipItem(item.id).then(() => {
      renderItemDetail();
    });
  } else {
    openPurchaseModal(item.id);
  }
});

$('userprofile-back').addEventListener('click', () => {
  state.currentUserProfileId = null;
  navigate('home');
  setUrl('/', true);
});

(async function init(){
  try { await checkSession(); }
  catch (e) { console.error('[Markupia] Erro na inicializacao:', e); }
  finally { setTimeout(() => { $('loading-screen')?.classList.add('hidden'); }, 500); }
})();
